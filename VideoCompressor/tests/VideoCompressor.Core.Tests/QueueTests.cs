using VideoCompressor.Core;

namespace VideoCompressor.Core.Tests;

public sealed class QueueTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "VideoCompressorQueueTests", Guid.NewGuid().ToString("N"));
    private readonly string _input;

    public QueueTests()
    {
        Directory.CreateDirectory(_directory);
        _input = Path.Combine(_directory, "input video.mp4");
        File.WriteAllBytes(_input, new byte[1000]);
    }

    [Fact]
    public async Task ProcessesJobThroughRequiredStateOrderAndRejectsDuplicate()
    {
        var encoder = new WritingEncoder(500);
        var queue = CreateQueue(encoder);
        var states = new List<JobState>();
        queue.JobChanged += (_, job) => states.Add(job.State);
        var added = queue.AddFiles(
            [_input, _input.ToUpperInvariant()], _directory, DiscordUploadTargetCatalog.Free, recompressAlreadyCompatible: true);

        Assert.Single(added);
        await queue.RunAsync();

        var job = Assert.Single(queue.Jobs);
        Assert.Equal(JobState.Completed, job.State);
        Assert.True(File.Exists(job.FinalOutputPath));
        Assert.Equal(500, job.OutputSize);
        AssertOrdered(states, JobState.Analyzing, JobState.Planning, JobState.PassOne, JobState.PassTwo, JobState.Validating, JobState.Completed);
    }

    [Fact]
    public async Task AlreadyCompatibleFileIsPresentedAsAlreadyFitsWithoutEncoding()
    {
        var encoder = new WritingEncoder(500);
        var queue = CreateQueue(encoder);
        var job = Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free));

        await queue.RunAsync();

        Assert.Equal(JobState.AlreadyFits, job.State);
        Assert.Equal(0, encoder.CallCount);
        Assert.Contains("Already fits Discord", job.ResultMessage);
    }

    [Fact]
    public async Task ValidationFailureCanNeverTransitionToCompleted()
    {
        var queue = CreateQueue(new FailingValidationEncoder());
        var job = Assert.Single(queue.AddFiles(
            [_input], _directory, DiscordUploadTargetCatalog.Free, recompressAlreadyCompatible: true));

        await queue.RunAsync();

        Assert.Equal(JobState.Failed, job.State);
        Assert.NotEqual(JobState.Completed, job.State);
        Assert.Contains("playable video stream", job.ResultMessage);
        Assert.False(File.Exists(job.TemporaryOutputPath));
    }

    [Fact]
    public async Task CancelingPassOneMarksJobCanceledAndAllowsRetry()
    {
        var encoder = new CancelableEncoder();
        var queue = CreateQueue(encoder);
        var job = Assert.Single(queue.AddFiles(
            [_input], _directory, DiscordUploadTargetCatalog.Free, recompressAlreadyCompatible: true));

        var running = queue.RunAsync();
        await encoder.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        queue.CancelCurrent();
        await running;

        Assert.Equal(JobState.Canceled, job.State);
        Assert.True(queue.Retry(job));
        Assert.Equal(JobState.Pending, job.State);
    }

    [Theory]
    [InlineData(JobState.Pending)]
    [InlineData(JobState.Completed)]
    [InlineData(JobState.Failed)]
    [InlineData(JobState.Canceled)]
    [InlineData(JobState.Skipped)]
    [InlineData(JobState.AlreadyFits)]
    public void RequiredTerminalAndPendingStatesCanBeRemoved(JobState state)
    {
        var queue = CreateQueue(new WritingEncoder(500));
        var job = Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free, true));
        MoveToState(job, state);

        Assert.True(queue.CanRemove(job));
        Assert.True(queue.Remove(job));
        Assert.Empty(queue.Jobs);
    }

    [Fact]
    public void RemoveWithNoSelectionAndRemovingLastItemAreSafe()
    {
        var queue = CreateQueue(new WritingEncoder(500));
        Assert.Empty(queue.Remove([]).Removed);
        var job = Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free, true));
        Assert.True(queue.Remove(job));
        Assert.Empty(queue.Remove([job]).Removed);
    }

    [Fact]
    public async Task MixedSelectionRemovesFinishedJobButRetainsActiveJob()
    {
        var secondInput = Path.Combine(_directory, "finished.mp4");
        File.WriteAllBytes(secondInput, [1]);
        var encoder = new CancelableEncoder();
        var queue = CreateQueue(encoder);
        var jobs = queue.AddFiles([_input, secondInput], _directory, DiscordUploadTargetCatalog.Free, true);
        var active = jobs[0];
        var finished = jobs[1];
        MoveToState(finished, JobState.Completed);

        var running = queue.RunAsync();
        await encoder.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        var result = queue.Remove([active, finished]);

        Assert.Same(finished, Assert.Single(result.Removed));
        Assert.Same(active, Assert.Single(result.RetainedActive));
        Assert.Contains(active, queue.Jobs);
        queue.CancelCurrent();
        await running;
    }

    [Fact]
    public void ClearFinishedRemovesOnlyTerminalJobs()
    {
        var paths = Enumerable.Range(0, 4).Select(index =>
        {
            var path = Path.Combine(_directory, $"clear-{index}.mp4");
            File.WriteAllBytes(path, [1]);
            return path;
        }).ToArray();
        var queue = CreateQueue(new WritingEncoder(500));
        var jobs = queue.AddFiles(paths, _directory, DiscordUploadTargetCatalog.Free, true);
        MoveToState(jobs[1], JobState.Completed);
        MoveToState(jobs[2], JobState.Failed);
        jobs[3].TransitionTo(JobState.Analyzing);

        var removed = queue.ClearFinished();

        Assert.Equal(2, removed.Count);
        Assert.Equal([jobs[0], jobs[3]], queue.Jobs);
    }

    [Fact]
    public void RemovedInputCanBeAddedAgainAndNormalizationRejectsOnlySameFullPath()
    {
        var otherDirectory = Path.Combine(_directory, "other");
        Directory.CreateDirectory(otherDirectory);
        var sameNameElsewhere = Path.Combine(otherDirectory, Path.GetFileName(_input));
        File.WriteAllBytes(sameNameElsewhere, [1]);
        var queue = CreateQueue(new WritingEncoder(500));

        var first = Assert.Single(queue.AddFiles([Path.Combine(_directory, ".", Path.GetFileName(_input))], _directory, DiscordUploadTargetCatalog.Free));
        Assert.Empty(queue.AddFiles([_input.ToUpperInvariant()], _directory, DiscordUploadTargetCatalog.Free));
        Assert.Single(queue.AddFiles([sameNameElsewhere], _directory, DiscordUploadTargetCatalog.Free));
        Assert.True(queue.Remove(first));
        Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free));
    }

    [Fact]
    public void RemovingQueueEntryDoesNotDeleteSourceOrCompletedOutput()
    {
        var output = Path.Combine(_directory, "keep-output.mp4");
        File.WriteAllBytes(output, [2]);
        var queue = CreateQueue(new WritingEncoder(500));
        var job = Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free, true));
        MoveToState(job, JobState.Completed);
        job.FinalOutputPath = output;

        Assert.True(queue.Remove(job));
        Assert.True(File.Exists(_input));
        Assert.True(File.Exists(output));
    }

    [Fact]
    public async Task RetryClearsStaleExecutionFields()
    {
        var queue = CreateQueue(new FailingValidationEncoder());
        var job = Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free, true));
        await queue.RunAsync();
        Assert.NotNull(job.Plan);
        Assert.NotNull(job.SourceMedia);
        Assert.NotNull(job.TemporaryOutputPath);
        Assert.NotNull(job.ValidationResult);

        Assert.True(queue.Retry(job));

        Assert.Equal(JobState.Pending, job.State);
        Assert.Null(job.Plan);
        Assert.Null(job.SourceMedia);
        Assert.Null(job.Progress);
        Assert.Null(job.OutputSize);
        Assert.Null(job.FinalOutputPath);
        Assert.Null(job.TemporaryOutputPath);
        Assert.Null(job.ValidationResult);
        Assert.Null(job.TechnicalDetails);
    }

    [Fact]
    public void LateProgressFromOldAttemptIsIgnoredAndValuesAreClamped()
    {
        var job = new CompressionJob(_input, _directory, DiscordUploadTargetCatalog.Free, true);
        job.TransitionTo(JobState.Analyzing);
        job.TransitionTo(JobState.Planning);
        job.TransitionTo(JobState.PassOne);
        var attempt = job.BeginExecutionAttempt();
        Assert.True(job.TrySetProgress(attempt, new EncodingProgress(TimeSpan.Zero, 150, null, null, TimeSpan.Zero, null, "pass")));
        Assert.Equal(100, job.Progress!.Percentage);
        Assert.False(job.TrySetProgress(Guid.NewGuid(), new EncodingProgress(TimeSpan.Zero, 25, null, null, TimeSpan.Zero, null, "late")));
        Assert.Equal(100, job.Progress.Percentage);
    }

    [Fact]
    public async Task MissingSourceFailsOnlyThatJobAndQueueContinues()
    {
        var secondInput = Path.Combine(_directory, "still-here.mp4");
        File.WriteAllBytes(secondInput, [1]);
        var queue = CreateQueue(new WritingEncoder(500));
        var jobs = queue.AddFiles([_input, secondInput], _directory, DiscordUploadTargetCatalog.Free, true);
        File.Delete(_input);

        await queue.RunAsync();

        Assert.Equal(JobState.Failed, jobs[0].State);
        Assert.Contains("moved, renamed, or deleted", jobs[0].ResultMessage);
        Assert.Equal(JobState.Completed, jobs[1].State);
    }

    [Fact]
    public async Task ExistingOutputGetsCollisionSafeName()
    {
        var occupied = Path.Combine(_directory, "input video-discord.mp4");
        File.WriteAllBytes(occupied, [9]);
        var queue = CreateQueue(new WritingEncoder(500));
        var job = Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free, true));

        await queue.RunAsync();

        Assert.Equal(Path.Combine(_directory, "input video-discord-2.mp4"), job.FinalOutputPath);
        Assert.Equal([9], File.ReadAllBytes(occupied));
    }

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    private static void MoveToState(CompressionJob job, JobState state)
    {
        if (state == JobState.Pending)
        {
            return;
        }

        if (state == JobState.Canceled)
        {
            job.TransitionTo(JobState.Canceled);
            return;
        }

        job.TransitionTo(JobState.Analyzing);
        if (state == JobState.Failed)
        {
            job.TransitionTo(JobState.Failed);
            return;
        }

        job.TransitionTo(JobState.Planning);
        if (state is JobState.Skipped or JobState.AlreadyFits)
        {
            job.TransitionTo(state);
            return;
        }

        job.TransitionTo(JobState.PassOne);
        job.TransitionTo(JobState.PassTwo);
        job.TransitionTo(JobState.Validating);
        job.TransitionTo(JobState.Completed);
    }

    private CompressionQueue CreateQueue(IDiscordVideoEncoder encoder) =>
        new(new Probe(), new DiscordEncodingPlanner(), encoder);

    private static void AssertOrdered(IReadOnlyList<JobState> states, params JobState[] expected)
    {
        var position = -1;
        foreach (var state in expected)
        {
            position = Enumerable.Range(position + 1, states.Count - position - 1)
                .First(index => states[index] == state);
        }
    }

    private sealed class Probe : IMediaProbe
    {
        public Task<MediaInfo> ProbeAsync(string filePath, CancellationToken cancellationToken = default) =>
            Task.FromResult(TestMedia.Create(duration: TimeSpan.FromSeconds(5), width: 320, height: 240, fileSize: new FileInfo(filePath).Length) with
            {
                FilePath = filePath
            });
    }

    private sealed class WritingEncoder(int size) : IDiscordVideoEncoder
    {
        public int CallCount { get; private set; }

        public async Task<DiscordEncodeResult> EncodeAsync(
            string inputPath,
            string temporaryOutputPath,
            MediaInfo source,
            DiscordEncodingPlan plan,
            Action<JobState, string> stageChanged,
            IProgress<EncodingProgress>? progress,
            CancellationToken cancellationToken = default)
        {
            CallCount++;
            stageChanged(JobState.PassOne, "Pass 1");
            stageChanged(JobState.PassTwo, "Pass 2");
            await File.WriteAllBytesAsync(temporaryOutputPath, new byte[size], cancellationToken);
            stageChanged(JobState.Validating, "Validating");
            return new DiscordEncodeResult(true, size, plan.VideoBitRate, ValidationResult.Success(), []);
        }
    }

    private sealed class FailingValidationEncoder : IDiscordVideoEncoder
    {
        public async Task<DiscordEncodeResult> EncodeAsync(
            string inputPath,
            string temporaryOutputPath,
            MediaInfo source,
            DiscordEncodingPlan plan,
            Action<JobState, string> stageChanged,
            IProgress<EncodingProgress>? progress,
            CancellationToken cancellationToken = default)
        {
            stageChanged(JobState.PassOne, "Pass 1");
            stageChanged(JobState.PassTwo, "Pass 2");
            await File.WriteAllBytesAsync(temporaryOutputPath, new byte[100], cancellationToken);
            stageChanged(JobState.Validating, "Validating");
            var validation = ValidationResult.Failure(
                "Compression failed because the output did not contain a playable video stream.\nThe incomplete output was deleted.",
                ValidationFailureKind.MissingVideo);
            return new DiscordEncodeResult(false, 100, plan.VideoBitRate, validation, ["audio-only probe"]);
        }
    }

    private sealed class CancelableEncoder : IDiscordVideoEncoder
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<DiscordEncodeResult> EncodeAsync(
            string inputPath,
            string temporaryOutputPath,
            MediaInfo source,
            DiscordEncodingPlan plan,
            Action<JobState, string> stageChanged,
            IProgress<EncodingProgress>? progress,
            CancellationToken cancellationToken = default)
        {
            stageChanged(JobState.PassOne, "Pass 1");
            Started.SetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            throw new InvalidOperationException("Unreachable");
        }
    }
}
