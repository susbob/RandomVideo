using VideoCompressor.Core;
using VideoCompressor.Infrastructure;

namespace VideoCompressor.Core.Tests;

public sealed class DiscordCommandTests
{
    private readonly DiscordEncodingPlanner _planner = new();
    private readonly FFmpegCommandBuilder _builder = new();

    [Fact]
    public void TwoPassCommandsUseMandatoryVideoAndOptionalAudioMappingsInOrder()
    {
        var plan = _planner.CreatePlan(TestMedia.Create(fileSize: 20_000_000), DiscordUploadTargetCatalog.Free);
        var first = _builder.BuildFirstPassArguments("input with spaces.mp4", plan, plan.VideoBitRate, "unique-pass-log");
        var second = _builder.BuildSecondPassArguments("input with spaces.mp4", "temporary output.mp4", plan, plan.VideoBitRate, "unique-pass-log");

        AssertPair(first, "-map", "0:v:0");
        AssertPair(first, "-an", "-f");
        AssertPair(first, "-f", "null");
        AssertPair(first, "-pass", "1");
        Assert.Equal(FFmpegCommandBuilder.NullDevice, first[^1]);
        AssertPair(second, "-map", "0:v:0");
        Assert.Contains("0:a:0?", second);
        Assert.True(second.IndexOf("0:v:0") < second.IndexOf("0:a:0?"));
        AssertPair(second, "-c:v", "libx264");
        AssertPair(second, "-c:a", "aac");
        AssertPair(second, "-pix_fmt", "yuv420p");
        AssertPair(second, "-movflags", "+faststart");
        AssertPair(second, "-pass", "2");
        Assert.DoesNotContain("-vn", first);
        Assert.DoesNotContain("-vn", second);
        Assert.DoesNotContain("-c", second);
    }

    [Fact]
    public void AttachedPictureBeforeMovingVideoMapsTheMovingVideoTypeIndex()
    {
        var source = TestMedia.Create() with
        {
            VideoStreams =
            [
                new VideoStreamInfo(0, 0, "mjpeg", 600, 600, 1, "yuvj420p", null, true, true, 1, 1, null),
                new VideoStreamInfo(2, 1, "h264", 1920, 1080, 30, "yuv420p", null, false, false, 100, 100, TimeSpan.FromMinutes(2))
            ]
        };
        var plan = _planner.CreatePlan(source, DiscordUploadTargetCatalog.Free);
        var command = _builder.BuildSecondPassArguments("input.mp4", "output.mp4", plan, plan.VideoBitRate, "log");

        Assert.Equal(2, plan.SelectedVideoStreamIndex);
        AssertPair(command, "-map", "0:v:1");
    }

    [Fact]
    public void CommandValidationRejectsVideoSuppressionAndAudioFirstMapping()
    {
        Assert.Throws<InvalidOperationException>(() =>
            FFmpegCommandBuilder.ValidateDiscordArguments(["-map", "0:v:0", "-vn"], false));
        Assert.Throws<InvalidOperationException>(() =>
            FFmpegCommandBuilder.ValidateDiscordArguments(["-map", "0:a:0?", "-map", "0:v:0"], true));
    }

    [Fact]
    public void NoAudioVideoKeepsOptionalMapButOmitsAacOptions()
    {
        var plan = _planner.CreatePlan(TestMedia.Create(withAudio: false, fileSize: 20_000_000), DiscordUploadTargetCatalog.Free);
        var command = _builder.BuildSecondPassArguments("special & (video) '😀'.mp4", "output.mp4", plan, plan.VideoBitRate, "log");

        AssertPair(command, "-map", "0:v:0");
        Assert.Contains("0:a:0?", command);
        Assert.DoesNotContain("-c:a", command);
        Assert.DoesNotContain("-b:a", command);
        Assert.DoesNotContain("-ac", command);
        Assert.Equal(0, plan.AudioBitRate);
    }

    private static void AssertPair(IReadOnlyList<string> arguments, string option, string value)
    {
        var index = arguments.IndexOf(option);
        Assert.True(index >= 0, $"Missing {option}");
        Assert.True(index + 1 < arguments.Count, $"Missing value for {option}");
        Assert.Equal(value, arguments[index + 1]);
    }
}

internal static class ListExtensions
{
    public static int IndexOf<T>(this IReadOnlyList<T> values, T value) =>
        Enumerable.Range(0, values.Count).FirstOrDefault(index => EqualityComparer<T>.Default.Equals(values[index], value), -1);
}
