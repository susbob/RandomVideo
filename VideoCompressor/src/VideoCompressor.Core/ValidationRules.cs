namespace VideoCompressor.Core;

public enum ValidationFailureKind
{
    None,
    MissingFile,
    EmptyFile,
    ProbeFailed,
    MissingVideo,
    AttachedPicture,
    InvalidDimensions,
    DurationMismatch,
    MissingFrames,
    MissingAudio,
    WrongVideoCodec,
    WrongContainer,
    SizeExceeded,
    DecodeFailed
}

public sealed record ValidationResult(
    bool IsValid,
    string Message,
    ValidationFailureKind FailureKind = ValidationFailureKind.None,
    MediaInfo? OutputMedia = null,
    string? TechnicalDetails = null)
{
    public static ValidationResult Success(string message = "Output passed validation") => new(true, message);
    public static ValidationResult Failure(string message, ValidationFailureKind kind, MediaInfo? output = null, string? details = null) =>
        new(false, message, kind, output, details);
}

public static class ValidationRules
{
    public static ValidationResult ValidateDiscordMedia(MediaInfo source, MediaInfo output, DiscordEncodingPlan plan)
    {
        if (!output.HasVideo)
        {
            if (output.VideoStreams.Any(stream => stream.IsAttachedPicture))
            {
                return ValidationResult.Failure(
                    "The output contained only attached artwork, not a playable moving video stream.",
                    ValidationFailureKind.AttachedPicture,
                    output);
            }

            return ValidationResult.Failure(
                "Compression failed because the output did not contain a playable video stream.\nThe incomplete output was deleted.",
                ValidationFailureKind.MissingVideo,
                output);
        }

        var video = output.PrimaryVideo!;
        if (video.IsAttachedPicture)
        {
            return ValidationResult.Failure("The output video stream was an attached picture, not moving video.", ValidationFailureKind.AttachedPicture, output);
        }

        if (video.Width <= 0 || video.Height <= 0)
        {
            return ValidationResult.Failure("The output video dimensions were invalid.", ValidationFailureKind.InvalidDimensions, output);
        }

        var toleranceSeconds = Math.Max(2, source.Duration.TotalSeconds * 0.02);
        if (source.Duration > TimeSpan.Zero && Math.Abs((source.Duration - output.Duration).TotalSeconds) > toleranceSeconds)
        {
            return ValidationResult.Failure("The output duration differs too much from the source.", ValidationFailureKind.DurationMismatch, output);
        }

        if (video.Width != plan.OutputWidth || video.Height != plan.OutputHeight)
        {
            return ValidationResult.Failure("The output resolution does not match the encoding plan.", ValidationFailureKind.InvalidDimensions, output);
        }

        if (plan.SourceHasAudio && output.AudioStreams.Count == 0)
        {
            return ValidationResult.Failure("The selected source audio stream is missing from the output.", ValidationFailureKind.MissingAudio, output);
        }

        if (!video.Codec.Equals("h264", StringComparison.OrdinalIgnoreCase))
        {
            return ValidationResult.Failure("The output video codec is not H.264.", ValidationFailureKind.WrongVideoCodec, output);
        }

        if (!IsMp4Container(output.ContainerFormat))
        {
            return ValidationResult.Failure("The output container is not MP4-compatible.", ValidationFailureKind.WrongContainer, output);
        }

        var reportedCounts = new[] { video.PacketCount, video.FrameCount }.Where(count => count.HasValue).ToArray();
        if (reportedCounts.Length > 0 && reportedCounts.All(count => count <= 0))
        {
            return ValidationResult.Failure("FFprobe did not report an actual video frame or packet.", ValidationFailureKind.MissingFrames, output);
        }

        if (output.FileSize >= plan.HardLimitBytes)
        {
            return ValidationResult.Failure("The output exceeds the selected Discord upload limit.", ValidationFailureKind.SizeExceeded, output);
        }

        return ValidationResult.Success() with { OutputMedia = output };
    }

    public static bool IsSmaller(long originalBytes, long outputBytes) => outputBytes < originalBytes;

    public static bool IsMp4Container(string formatName) => formatName
        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
        .Any(name => name.Equals("mp4", StringComparison.OrdinalIgnoreCase) || name.Equals("mov", StringComparison.OrdinalIgnoreCase));
}
