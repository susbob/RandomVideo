namespace VideoCompressor.Core;

public sealed class CompressionQueue
{
    private readonly IMediaProbe _probe;
    private readonly IDiscordEncodingPlanner _planner;
    private readonly IDiscordVideoEncoder _encoder;
    private readonly TemporaryArtifactCleaner _artifacts;
    private readonly List<CompressionJob> _jobs = [];
    private CancellationTokenSource? _activeCancellation;
    private bool _isRunning;

    public CompressionQueue(
        IMediaProbe probe,
        IDiscordEncodingPlanner planner,
        IDiscordVideoEncoder encoder,
        TemporaryArtifactCleaner? artifacts = null)
    {
        _probe = probe;
        _planner = planner;
        _encoder = encoder;
        _artifacts = artifacts ?? new TemporaryArtifactCleaner();
    }

    public IReadOnlyList<CompressionJob> Jobs => _jobs;
    public CompressionJob? ActiveJob { get; private set; }
    public bool IsRunning => _isRunning;
    public event EventHandler<CompressionJob>? JobChanged;
    public event EventHandler? QueueChanged;

    public IReadOnlyList<CompressionJob> AddFiles(
        IEnumerable<string> paths,
        string outputDirectory,
        DiscordUploadTarget target,
        bool recompressAlreadyCompatible = false)
    {
        string normalizedOutputDirectory;
        try
        {
            normalizedOutputDirectory = Path.GetFullPath(outputDirectory);
        }
        catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException)
        {
            return [];
        }

        var existing = _jobs.Select(job => job.InputPath).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var added = new List<CompressionJob>();
        foreach (var path in paths)
        {
            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(path);
            }
            catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException)
            {
                continue;
            }

            if (!File.Exists(fullPath))
            {
                continue;
            }

            if (!existing.Add(fullPath))
            {
                continue;
            }

            var job = new CompressionJob(fullPath, normalizedOutputDirectory, target, recompressAlreadyCompatible);
            _jobs.Add(job);
            added.Add(job);
            Notify(job);
        }

        QueueChanged?.Invoke(this, EventArgs.Empty);

        return added;
    }

    public async Task AnalyzeAsync(CompressionJob job, CancellationToken cancellationToken = default)
    {
        if (job.State != JobState.Pending)
        {
            return;
        }

        try
        {
            job.TransitionTo(JobState.Analyzing, "Inspecting source with FFprobe");
            Notify(job);
            EnsureReadableSource(job.InputPath);
            var source = await _probe.ProbeAsync(job.InputPath, cancellationToken).ConfigureAwait(false);
            if (!source.HasVideo)
            {
                throw new InvalidDataException("This file does not contain a playable video stream.");
            }

            job.SourceMedia = source;
            job.OriginalSize = source.FileSize;
            job.Plan = _planner.CreatePlan(source, job.UploadTarget);
            job.TransitionTo(JobState.Planning, job.Plan.Explanation);
            Notify(job);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            job.TransitionTo(JobState.Canceled, "Canceled");
            Notify(job);
        }
        catch (Exception exception)
        {
            job.TechnicalDetails = exception.ToString();
            job.TransitionTo(JobState.Failed, ToFriendlyMessage(exception));
            Notify(job);
        }
    }

    public bool Remove(CompressionJob job)
    {
        if (!CanRemove(job))
        {
            return false;
        }

        var removed = _jobs.Remove(job);
        if (removed)
        {
            QueueChanged?.Invoke(this, EventArgs.Empty);
        }

        return removed;
    }

    public bool CanRemove(CompressionJob job) =>
        _jobs.Contains(job) && JobStateRules.IsRemovable(job.State) && !ReferenceEquals(job, ActiveJob);

    public QueueRemovalResult Remove(IEnumerable<CompressionJob> jobs)
    {
        var requested = jobs.DistinctBy(job => job.Id).ToArray();
        var removed = new List<CompressionJob>();
        var retainedActive = new List<CompressionJob>();
        var retainedIneligible = new List<CompressionJob>();
        foreach (var job in requested)
        {
            if (ReferenceEquals(job, ActiveJob))
            {
                retainedActive.Add(job);
            }
            else if (Remove(job))
            {
                removed.Add(job);
            }
            else
            {
                retainedIneligible.Add(job);
            }
        }

        return new QueueRemovalResult(removed, retainedActive, retainedIneligible);
    }

    public IReadOnlyList<CompressionJob> ClearFinished() => RemoveWhere(job => JobStateRules.IsTerminal(job.State));

    public IReadOnlyList<CompressionJob> ClearQueue() => RemoveWhere(
        job => job.State is not (JobState.Analyzing or JobState.PassOne or JobState.PassTwo or JobState.Validating),
        requireRemovableState: false);

    public bool Retry(CompressionJob job)
    {
        if (job.State is not (JobState.Failed or JobState.Canceled or JobState.Skipped))
        {
            return false;
        }

        job.Retry();
        Notify(job);
        QueueChanged?.Invoke(this, EventArgs.Empty);
        return true;
    }

    public void CancelCurrent() => _activeCancellation?.Cancel();

    public async Task RunAsync(CancellationToken cancellationToken = default)
    {
        if (_isRunning)
        {
            throw new InvalidOperationException("The queue is already running.");
        }

        _isRunning = true;
        try
        {
            foreach (var job in _jobs.Where(job => job.State is JobState.Pending or JobState.Planning).ToArray())
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!_jobs.Contains(job))
                {
                    continue;
                }

                SetActiveJob(job);
                using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                _activeCancellation = linked;
                try
                {
                    if (job.State == JobState.Pending)
                    {
                        await AnalyzeAsync(job, linked.Token).ConfigureAwait(false);
                    }

                    if (job.State == JobState.Planning)
                    {
                        await ProcessPlannedJobAsync(job, linked.Token).ConfigureAwait(false);
                    }
                }
                finally
                {
                    _activeCancellation = null;
                    SetActiveJob(null);
                }
            }
        }
        finally
        {
            SetActiveJob(null);
            _activeCancellation = null;
            _isRunning = false;
        }
    }

    private async Task ProcessPlannedJobAsync(CompressionJob job, CancellationToken cancellationToken)
    {
        try
        {
            var source = job.SourceMedia ?? throw new InvalidOperationException("The source has not been analyzed.");
            var plan = job.Plan ?? throw new InvalidOperationException("The Discord encoding plan is missing.");
            if (plan.IsAlreadyCompatible && !job.RecompressAlreadyCompatible)
            {
                job.TransitionTo(JobState.AlreadyFits, "Already fits Discord; the compatible source was left unchanged.");
                Notify(job);
                return;
            }

            if (plan.SplittingRecommended)
            {
                job.TransitionTo(JobState.Failed, plan.Explanation);
                Notify(job);
                return;
            }

            EnsureReadableSource(job.InputPath);
            EnsureOutputDirectory(job.OutputDirectory, plan);
            job.FinalOutputPath = OutputNamingPolicy.GetAvailableOutputPath(job.InputPath, job.OutputDirectory, ".mp4");
            job.TemporaryOutputPath = OutputNamingPolicy.GetTemporaryPath(job.InputPath, job.OutputDirectory, ".mp4");
            OutputNamingPolicy.EnsureSourceAndOutputDiffer(job.InputPath, job.FinalOutputPath);

            var attemptId = job.BeginExecutionAttempt();
            var progress = new Progress<EncodingProgress>(value =>
            {
                if (job.TrySetProgress(attemptId, value))
                {
                    Notify(job);
                }
            });
            var result = await _encoder.EncodeAsync(
                job.InputPath,
                job.TemporaryOutputPath,
                source,
                plan,
                (state, message) =>
                {
                    if (job.ExecutionAttemptId != attemptId || !_jobs.Contains(job))
                    {
                        return;
                    }

                    job.TransitionTo(state, message);
                    Notify(job);
                },
                progress,
                cancellationToken).ConfigureAwait(false);
            job.TechnicalDetails = string.Join(Environment.NewLine, result.Diagnostics);
            job.ValidationResult = result.Validation;
            if (!result.IsSuccessful)
            {
                _artifacts.DeleteTemporaryOutput(job.TemporaryOutputPath);
                job.TransitionTo(JobState.Failed, result.Validation.Message);
                Notify(job);
                return;
            }

            job.OutputSize = result.OutputSize ?? new FileInfo(job.TemporaryOutputPath).Length;
            job.FinalOutputPath = MoveToCollisionSafeFinalPath(job);
            job.TransitionTo(JobState.Completed, $"Saved {FormatDecimalMegabytes(job.OutputSize.Value)} MB to {job.FinalOutputPath}");
            Notify(job);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            _artifacts.DeleteTemporaryOutput(job.TemporaryOutputPath);
            job.TransitionTo(JobState.Canceled, "Canceled");
            Notify(job);
        }
        catch (Exception exception)
        {
            _artifacts.DeleteTemporaryOutput(job.TemporaryOutputPath);
            job.TechnicalDetails ??= exception.ToString();
            job.TransitionTo(JobState.Failed, ToFriendlyMessage(exception));
            Notify(job);
        }
    }

    private void Notify(CompressionJob job) => JobChanged?.Invoke(this, job);

    private void SetActiveJob(CompressionJob? job)
    {
        if (ReferenceEquals(ActiveJob, job))
        {
            return;
        }

        ActiveJob = job;
        QueueChanged?.Invoke(this, EventArgs.Empty);
    }

    private IReadOnlyList<CompressionJob> RemoveWhere(Func<CompressionJob, bool> predicate, bool requireRemovableState = true)
    {
        var removed = _jobs
            .Where(job => !ReferenceEquals(job, ActiveJob)
                && predicate(job)
                && (!requireRemovableState || JobStateRules.IsRemovable(job.State)))
            .ToArray();
        foreach (var job in removed)
        {
            _jobs.Remove(job);
        }

        if (removed.Length > 0)
        {
            QueueChanged?.Invoke(this, EventArgs.Empty);
        }

        return removed;
    }

    private static void EnsureReadableSource(string path)
    {
        if (!File.Exists(path))
        {
            throw new FileNotFoundException("The source video was moved, renamed, or deleted before it could be processed.", path);
        }

        var attributes = File.GetAttributes(path);
        if ((attributes & FileAttributes.Directory) != 0)
        {
            throw new InvalidDataException("The queued source path is not a file.");
        }

        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (!stream.CanRead)
        {
            throw new IOException("The source video cannot be opened for reading.");
        }
    }

    private static void EnsureOutputDirectory(string outputDirectory, DiscordEncodingPlan plan)
    {
        Directory.CreateDirectory(outputDirectory);
        var writeTestPath = Path.Combine(outputDirectory, $".videocompressor-write-test-{Guid.NewGuid():N}.tmp");
        try
        {
            using (new FileStream(writeTestPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose))
            {
            }
        }
        finally
        {
            if (File.Exists(writeTestPath))
            {
                File.Delete(writeTestPath);
            }
        }

        try
        {
            var root = Path.GetPathRoot(Path.GetFullPath(outputDirectory));
            if (!string.IsNullOrWhiteSpace(root))
            {
                var drive = new DriveInfo(root);
                if (drive.IsReady)
                {
                    var safetyMargin = Math.Max(64_000_000L, plan.EffectiveTargetBytes / 5);
                    var required = checked(plan.EffectiveTargetBytes + safetyMargin);
                    if (drive.AvailableFreeSpace < required)
                    {
                        throw new IOException(
                            $"The output drive does not have enough free space. At least {required / 1_000_000d:0.#} MB is required for the temporary video, pass logs, and safety margin.");
                    }
                }
            }
        }
        catch (Exception exception) when (exception is ArgumentException or NotSupportedException or UnauthorizedAccessException)
        {
            // Free-space discovery is not reliable for every network provider; actual writes remain authoritative.
        }
    }

    private static string MoveToCollisionSafeFinalPath(CompressionJob job)
    {
        while (true)
        {
            var finalPath = OutputNamingPolicy.GetAvailableOutputPath(job.InputPath, job.OutputDirectory, ".mp4");
            OutputNamingPolicy.EnsureSourceAndOutputDiffer(job.InputPath, finalPath);
            try
            {
                File.Move(job.TemporaryOutputPath!, finalPath);
                return finalPath;
            }
            catch (IOException) when (File.Exists(finalPath) && File.Exists(job.TemporaryOutputPath))
            {
                // A different process won the name race. Recompute without overwriting either file.
            }
        }
    }

    private static string FormatDecimalMegabytes(long bytes) => (bytes / 1_000_000d).ToString("0.###");

    private static string ToFriendlyMessage(Exception exception) => exception switch
    {
        FileNotFoundException when exception.Message.Contains("source video", StringComparison.OrdinalIgnoreCase) => exception.Message,
        FileNotFoundException => "A required file or FFmpeg executable could not be found.",
        UnauthorizedAccessException => "Access to the input or output location was denied.",
        InvalidDataException => exception.Message,
        _ when exception.Message.Contains("FFmpeg", StringComparison.OrdinalIgnoreCase) => exception.Message,
        _ => "Compression failed. Open Details for technical information."
    };
}

public sealed record QueueRemovalResult(
    IReadOnlyList<CompressionJob> Removed,
    IReadOnlyList<CompressionJob> RetainedActive,
    IReadOnlyList<CompressionJob> RetainedIneligible);
