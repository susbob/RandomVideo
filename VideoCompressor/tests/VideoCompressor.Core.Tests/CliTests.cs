using System.Globalization;
using System.Text.Json;
using VideoCompressor.Cli;

namespace VideoCompressor.Core.Tests;

public sealed class CliTests
{
    [Fact]
    public void ArgumentsPreservePathsAndParseDecimalMegabytesRegardlessOfCulture()
    {
        var original = CultureInfo.CurrentCulture;
        try
        {
            CultureInfo.CurrentCulture = CultureInfo.GetCultureInfo("de-DE");
            var options = CliOptions.Parse(["--input", "a video.mp4", "--output-dir", "output folder", "--limit-mb", "9.75", "--ffmpeg", "tools/ffmpeg"]);
            Assert.Equal(Path.GetFullPath("a video.mp4"), options.Input);
            Assert.Equal(Path.GetFullPath("output folder"), options.OutputDirectory);
            Assert.Equal(9.75m, options.LimitMb);
            Assert.Equal(Path.GetFullPath("tools/ffmpeg"), options.FFmpegDirectory);
        }
        finally { CultureInfo.CurrentCulture = original; }
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("NaN")]
    [InlineData("1,5")]
    [InlineData("10001")]
    [InlineData("0.0000001")]
    public void InvalidLimitsAreRejected(string limit) => Assert.Throws<ArgumentException>(() =>
        CliOptions.Parse(["--input", "a.mp4", "--output-dir", "out", "--limit-mb", limit]));

    [Fact]
    public void MissingUnknownAndDuplicateOptionsAreRejected()
    {
        Assert.Throws<ArgumentException>(() => CliOptions.Parse([]));
        Assert.Throws<ArgumentException>(() => CliOptions.Parse(["--input"]));
        Assert.Throws<ArgumentException>(() => CliOptions.Parse(["--wat", "value"]));
        Assert.Throws<ArgumentException>(() => CliOptions.Parse(["--input", "a", "--input", "b"]));
        Assert.Throws<ArgumentException>(() => CliOptions.Parse(["--input", "--limit-mb"]));
    }

    [Fact]
    public void JsonLinesEscapePathsThrottleProgressFlushAndEndWithExactlyOneFinalEvent()
    {
        using var output = new FlushCountingWriter();
        var events = new JsonLineEvents(output);
        var job = new Core.CompressionJob("a.mp4", ".", Core.DiscordUploadTargetCatalog.Free, false);
        job.TransitionTo(Core.JobState.Analyzing);
        events.Update(job);
        events.Update(job);
        events.Progress(42.5);
        events.Progress(50);
        var path = "C:\\vidéos\\a \"quoted\"\nvideo.mp4";
        Assert.Equal(0, events.Finish("Completed", path, 123));
        events.Progress(100);
        events.Update(job);

        var lines = output.ToString().Split(Environment.NewLine, StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(3, lines.Length);
        Assert.Equal(lines.Length, output.FlushCount);
        using var stage = JsonDocument.Parse(lines[0]);
        Assert.Equal("stage", stage.RootElement.GetProperty("event").GetString());
        Assert.Equal("Analyzing", stage.RootElement.GetProperty("stage").GetString());
        using var progress = JsonDocument.Parse(lines[1]);
        Assert.Equal(42.5, progress.RootElement.GetProperty("percent").GetDouble());
        using var done = JsonDocument.Parse(lines[2]);
        Assert.Equal("done", done.RootElement.GetProperty("event").GetString());
        Assert.Equal("Completed", done.RootElement.GetProperty("status").GetString());
        Assert.Equal(path, done.RootElement.GetProperty("output").GetString());
        Assert.Equal(123, done.RootElement.GetProperty("bytes").GetInt64());
        Assert.False(done.RootElement.TryGetProperty("message", out _));
        Assert.Throws<InvalidOperationException>(() => events.Finish("Failed"));
    }

    [Theory]
    [InlineData("AlreadyFits", 0)]
    [InlineData("SplitRecommended", 2)]
    [InlineData("Failed", 1)]
    [InlineData("Canceled", 3)]
    public void FinalJsonShapeAndExitCodesMatchContract(string status, int expectedCode)
    {
        using var output = new StringWriter();
        Assert.Equal(expectedCode, new JsonLineEvents(output).Finish(status, bytes: 456, message: "A plain sentence."));
        using var json = JsonDocument.Parse(output.ToString());
        Assert.Equal(status, json.RootElement.GetProperty("status").GetString());
        if (status == "AlreadyFits")
        {
            Assert.Equal(JsonValueKind.Null, json.RootElement.GetProperty("output").ValueKind);
            Assert.Equal(456, json.RootElement.GetProperty("bytes").GetInt64());
        }
        else
        {
            Assert.Equal("A plain sentence.", json.RootElement.GetProperty("message").GetString());
            Assert.False(json.RootElement.TryGetProperty("output", out _));
        }
    }

    private sealed class FlushCountingWriter : StringWriter
    {
        public int FlushCount { get; private set; }
        public override void Flush() => FlushCount++;
    }
}
