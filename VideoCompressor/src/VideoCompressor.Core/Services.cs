namespace VideoCompressor.Core;

public sealed record FFmpegLocation(string FFmpegPath, string FFprobePath, string DirectoryPath);

public sealed record DiscordEncodeResult(
    bool IsSuccessful,
    long? OutputSize,
    int FinalVideoBitRate,
    ValidationResult Validation,
    IReadOnlyList<string> Diagnostics);

public interface IFFmpegLocator
{
    FFmpegLocation? Locate(string? customDirectory = null);
}

public interface IMediaProbe
{
    Task<MediaInfo> ProbeAsync(string filePath, CancellationToken cancellationToken = default);
}

public interface IDiscordVideoEncoder
{
    Task<DiscordEncodeResult> EncodeAsync(
        string inputPath,
        string temporaryOutputPath,
        MediaInfo source,
        DiscordEncodingPlan plan,
        Action<JobState, string> stageChanged,
        IProgress<EncodingProgress>? progress,
        CancellationToken cancellationToken = default);
}

public interface IOutputValidator
{
    Task<ValidationResult> ValidateAsync(
        string temporaryOutputPath,
        MediaInfo source,
        DiscordEncodingPlan plan,
        CancellationToken cancellationToken = default);
}

public interface IDiscordEncodingPlanner
{
    DiscordEncodingPlan CreatePlan(MediaInfo source, DiscordUploadTarget target);
}

public interface ISettingsStore
{
    Task<AppSettings> LoadAsync(CancellationToken cancellationToken = default);
    Task SaveAsync(AppSettings settings, CancellationToken cancellationToken = default);
}
