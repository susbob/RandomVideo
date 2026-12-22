using VideoCompressor.Core;

namespace VideoCompressor.Core.Tests;

public sealed class ValidationTests
{
    private readonly DiscordEncodingPlanner _planner = new();

    [Fact]
    public void AcceptsPlannedH264Mp4WithAudioAndFrames()
    {
        var source = TestMedia.Create(duration: TimeSpan.FromSeconds(100), fileSize: 20_000_000);
        var plan = _planner.CreatePlan(source, DiscordUploadTargetCatalog.NitroBasic);
        var output = TestMedia.Create(
            duration: TimeSpan.FromSeconds(101.9),
            width: plan.OutputWidth,
            height: plan.OutputHeight,
            fileSize: plan.EffectiveTargetBytes - 1);

        Assert.True(ValidationRules.ValidateDiscordMedia(source, output, plan).IsValid);
    }

    [Fact]
    public void RejectsAudioOnlyOutputWithRequiredUserMessage()
    {
        var source = TestMedia.Create(fileSize: 20_000_000);
        var plan = _planner.CreatePlan(source, DiscordUploadTargetCatalog.Free);
        var audioOnly = TestMedia.Create() with { VideoStreams = [] };

        var result = ValidationRules.ValidateDiscordMedia(source, audioOnly, plan);

        Assert.False(result.IsValid);
        Assert.Equal(ValidationFailureKind.MissingVideo, result.FailureKind);
        Assert.Contains("did not contain a playable video stream", result.Message);
        Assert.Contains("incomplete output was deleted", result.Message);
    }

    [Fact]
    public void EnforcesDurationAudioCodecContainerFramesAndHardLimit()
    {
        var source = TestMedia.Create(duration: TimeSpan.FromSeconds(100), fileSize: 20_000_000);
        var plan = _planner.CreatePlan(source, DiscordUploadTargetCatalog.Free);
        MediaInfo Output() => TestMedia.Create(
            duration: source.Duration,
            width: plan.OutputWidth,
            height: plan.OutputHeight,
            fileSize: plan.EffectiveTargetBytes);

        Assert.Equal(ValidationFailureKind.DurationMismatch,
            ValidationRules.ValidateDiscordMedia(source, Output() with { Duration = TimeSpan.FromSeconds(80) }, plan).FailureKind);
        Assert.Equal(ValidationFailureKind.MissingAudio,
            ValidationRules.ValidateDiscordMedia(source, Output() with { AudioStreams = [] }, plan).FailureKind);
        Assert.Equal(ValidationFailureKind.WrongVideoCodec,
            ValidationRules.ValidateDiscordMedia(source, WithVideo(Output(), codec: "hevc"), plan).FailureKind);
        Assert.Equal(ValidationFailureKind.WrongContainer,
            ValidationRules.ValidateDiscordMedia(source, Output() with { ContainerFormat = "matroska" }, plan).FailureKind);
        Assert.Equal(ValidationFailureKind.MissingFrames,
            ValidationRules.ValidateDiscordMedia(source, WithVideo(Output(), packetCount: 0, frameCount: 0), plan).FailureKind);
        Assert.Equal(ValidationFailureKind.SizeExceeded,
            ValidationRules.ValidateDiscordMedia(source, Output() with { FileSize = plan.HardLimitBytes }, plan).FailureKind);
    }

    [Fact]
    public void FileSizeComparisonRequiresStrictlySmallerOutput()
    {
        Assert.True(ValidationRules.IsSmaller(100, 99));
        Assert.False(ValidationRules.IsSmaller(100, 100));
        Assert.False(ValidationRules.IsSmaller(100, 101));
    }

    private static MediaInfo WithVideo(MediaInfo media, string? codec = null, long? packetCount = null, long? frameCount = null)
    {
        var video = media.PrimaryVideo!;
        return media with
        {
            VideoStreams = [video with
            {
                Codec = codec ?? video.Codec,
                PacketCount = packetCount ?? video.PacketCount,
                FrameCount = frameCount ?? video.FrameCount
            }]
        };
    }
}
