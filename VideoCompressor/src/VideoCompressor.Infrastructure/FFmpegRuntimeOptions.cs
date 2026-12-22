namespace VideoCompressor.Infrastructure;

public sealed class FFmpegRuntimeOptions
{
    public string? CustomDirectory { get; set; }

    /// <summary>Maximum silence from both FFmpeg progress and diagnostics before treating the process as hung.</summary>
    public TimeSpan InactivityTimeout { get; set; } = TimeSpan.FromMinutes(10);

    public TimeSpan WatchdogPollInterval { get; set; } = TimeSpan.FromSeconds(15);
}
