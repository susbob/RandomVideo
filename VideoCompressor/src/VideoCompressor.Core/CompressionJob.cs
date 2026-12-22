namespace VideoCompressor.Core;

public enum JobState
{
    Pending,
    Analyzing,
    Planning,
    PassOne,
    PassTwo,
    Validating,
    Completed,
    AlreadyFits,
    Failed,
    Canceled,
    Skipped
}

public sealed class CompressionJob
{
    private static readonly IReadOnlyDictionary<JobState, JobState[]> AllowedTransitions =
        new Dictionary<JobState, JobState[]>
        {
            [JobState.Pending] = [JobState.Analyzing, JobState.Canceled],
            [JobState.Analyzing] = [JobState.Planning, JobState.Failed, JobState.Canceled],
            [JobState.Planning] = [JobState.PassOne, JobState.Failed, JobState.Canceled, JobState.Skipped, JobState.AlreadyFits],
            [JobState.PassOne] = [JobState.PassTwo, JobState.Failed, JobState.Canceled],
            [JobState.PassTwo] = [JobState.Validating, JobState.Failed, JobState.Canceled],
            [JobState.Validating] = [JobState.PassOne, JobState.Completed, JobState.Failed, JobState.Canceled],
            [JobState.Failed] = [JobState.Pending],
            [JobState.Canceled] = [JobState.Pending],
            [JobState.Completed] = [],
            [JobState.AlreadyFits] = [],
            [JobState.Skipped] = [JobState.Pending]
        };

    public CompressionJob(
        string inputPath,
        string outputDirectory,
        DiscordUploadTarget uploadTarget,
        bool recompressAlreadyCompatible)
    {
        Id = Guid.NewGuid();
        InputPath = Path.GetFullPath(inputPath);
        OutputDirectory = Path.GetFullPath(outputDirectory);
        UploadTarget = uploadTarget;
        RecompressAlreadyCompatible = recompressAlreadyCompatible;
        OriginalSize = File.Exists(InputPath) ? new FileInfo(InputPath).Length : 0;
    }

    public Guid Id { get; }
    public string InputPath { get; }
    public string OutputDirectory { get; }
    public DiscordUploadTarget UploadTarget { get; }
    public bool RecompressAlreadyCompatible { get; }
    public JobState State { get; private set; } = JobState.Pending;
    public MediaInfo? SourceMedia { get; internal set; }
    public DiscordEncodingPlan? Plan { get; internal set; }
    public EncodingProgress? Progress { get; internal set; }
    public long OriginalSize { get; internal set; }
    public long? OutputSize { get; internal set; }
    public string? FinalOutputPath { get; internal set; }
    public string? TemporaryOutputPath { get; internal set; }
    public string ResultMessage { get; internal set; } = "Waiting";
    public string? TechnicalDetails { get; internal set; }
    public ValidationResult? ValidationResult { get; internal set; }
    public Guid ExecutionAttemptId { get; private set; }
    public int ExecutionAttemptNumber { get; private set; }

    public void TransitionTo(JobState next, string? message = null)
    {
        if (!AllowedTransitions[State].Contains(next))
        {
            throw new InvalidOperationException($"Cannot transition a job from {State} to {next}.");
        }

        State = next;
        if (!string.IsNullOrWhiteSpace(message))
        {
            ResultMessage = message;
        }
    }

    public void Retry()
    {
        TransitionTo(JobState.Pending, "Waiting to retry");
        Plan = null;
        SourceMedia = null;
        Progress = null;
        OutputSize = null;
        TechnicalDetails = null;
        FinalOutputPath = null;
        TemporaryOutputPath = null;
        ValidationResult = null;
        ExecutionAttemptId = Guid.Empty;
    }

    internal Guid BeginExecutionAttempt()
    {
        ExecutionAttemptId = Guid.NewGuid();
        ExecutionAttemptNumber++;
        return ExecutionAttemptId;
    }

    internal bool TrySetProgress(Guid attemptId, EncodingProgress progress)
    {
        if (attemptId != ExecutionAttemptId || State is not (JobState.PassOne or JobState.PassTwo or JobState.Validating))
        {
            return false;
        }

        Progress = progress with { Percentage = ProgressCalculator.ClampPercentage(progress.Percentage) };
        return true;
    }
}

public static class JobStateRules
{
    public static bool IsTerminal(JobState state) => state is
        JobState.Completed or JobState.AlreadyFits or JobState.Failed or JobState.Canceled or JobState.Skipped;

    public static bool IsRemovable(JobState state) => state is
        JobState.Pending or JobState.Completed or JobState.AlreadyFits or JobState.Failed or JobState.Canceled or JobState.Skipped;

    public static bool IsActive(JobState state) => state is
        JobState.Analyzing or JobState.Planning or JobState.PassOne or JobState.PassTwo or JobState.Validating;
}
