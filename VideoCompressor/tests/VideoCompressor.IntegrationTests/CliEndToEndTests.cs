using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using VideoCompressor.Infrastructure;
using Xunit.Sdk;

namespace VideoCompressor.IntegrationTests;

public sealed class CliEndToEndTests
{
    [Fact]
    public async Task CliEncodesValidOutputWithoutOverwritingAndSkipsCompatibleOutput()
    {
        var locator = new FFmpegLocator(FFmpegEndToEndTests.FindRepositoryRoot());
        var location = locator.Locate() ?? throw SkipException.ForSkip("CLI integration test needs FFmpeg and FFprobe together.");
        var directory = Path.Combine(Path.GetTempPath(), "VideoCompressorCliIntegration", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            var input = Path.Combine(directory, "synthetic vidéo.mp4");
            await FFmpegEndToEndTests.GenerateSyntheticVideoAsync(location.FFmpegPath, input);
            var inputBytes = new FileInfo(input).Length;
            const decimal limit = 0.3m;
            Assert.True(inputBytes >= limit * 1_000_000);
            var outputDirectory = Path.Combine(directory, "output with spaces");
            Directory.CreateDirectory(outputDirectory);
            var existing = Path.Combine(outputDirectory, "synthetic vidéo-discord.mp4");
            await File.WriteAllTextAsync(existing, "Keep this existing output.");

            var completed = await RunAsync(input, limit, outputDirectory, location.DirectoryPath);
            Assert.True(completed.Code == 0, completed.Final.ToString());
            Assert.Equal("Completed", completed.Final.GetProperty("status").GetString());
            var output = completed.Final.GetProperty("output").GetString()!;
            Assert.Equal(Path.Combine(outputDirectory, "synthetic vidéo-discord-2.mp4"), output);
            Assert.Equal("Keep this existing output.", await File.ReadAllTextAsync(existing));
            Assert.Equal(inputBytes, new FileInfo(input).Length);
            Assert.Equal(new[] { "Analyzing", "Planning", "PassOne", "PassTwo", "Validating" }, completed.Events
                .Where(e => e.GetProperty("event").GetString() == "stage")
                .Select(e => e.GetProperty("stage").GetString()).Take(5));
            var bytes = new FileInfo(output).Length;
            Assert.Equal(bytes, completed.Final.GetProperty("bytes").GetInt64());
            Assert.True(bytes < limit * 1_000_000);
            var probe = new FFprobeService(locator, new FFmpegRuntimeOptions { CustomDirectory = location.DirectoryPath }, NullLogger<FFprobeService>.Instance);
            var media = await probe.ProbeAsync(output);
            Assert.Equal("h264", media.VideoCodec);
            Assert.NotEmpty(media.AudioStreams);
            Assert.True(await FFmpegEndToEndTests.DecodeOneFrameAsync(location.FFmpegPath, output));

            var filesBefore = Directory.GetFiles(outputDirectory).Order().ToArray();
            var fits = await RunAsync(output, limit, outputDirectory, location.DirectoryPath);
            Assert.Equal(0, fits.Code);
            Assert.Equal("AlreadyFits", fits.Final.GetProperty("status").GetString());
            Assert.Equal(JsonValueKind.Null, fits.Final.GetProperty("output").ValueKind);
            Assert.Equal(bytes, fits.Final.GetProperty("bytes").GetInt64());
            Assert.Equal(filesBefore, Directory.GetFiles(outputDirectory).Order().ToArray());

            var split = await RunAsync(input, 0.001m, outputDirectory, location.DirectoryPath);
            Assert.Equal(2, split.Code);
            Assert.Equal("SplitRecommended", split.Final.GetProperty("status").GetString());

            var cancelDirectory = Path.Combine(directory, "cancel");
            var canceled = await RunAsync(input, limit, cancelDirectory, location.DirectoryPath, cancelAtPassOne: true);
            Assert.Equal(3, canceled.Code);
            Assert.Equal("Canceled", canceled.Final.GetProperty("status").GetString());
            Assert.Empty(Directory.GetFiles(cancelDirectory));
            Assert.Empty(Directory.EnumerateFiles(directory, ".ffmpeg2pass-*", SearchOption.AllDirectories));
            Assert.Empty(Directory.EnumerateFiles(directory, "*.compression-in-progress*.mp4", SearchOption.AllDirectories));
        }
        finally { Directory.Delete(directory, recursive: true); }
    }

    [Fact]
    public async Task CliRejectsBadArgumentsWithUsageOnlyOnStderr()
    {
        using var process = Start([]);
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(30));
        Assert.Equal(64, process.ExitCode);
        Assert.Equal(string.Empty, await output);
        Assert.Contains("Usage:", await error);
    }

    private static async Task<CliResult> RunAsync(string input, decimal limit, string output, string ffmpeg, bool cancelAtPassOne = false)
    {
        using var process = Start(["--input", input, "--limit-mb", limit.ToString(System.Globalization.CultureInfo.InvariantCulture),
            "--output-dir", output, "--ffmpeg", ffmpeg], Path.Combine(Path.GetDirectoryName(output)!, "profile"));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(90));
        using var cleanup = timeout.Token.Register(() => { try { process.Kill(entireProcessTree: true); } catch (InvalidOperationException) { } });
        var errorTask = process.StandardError.ReadToEndAsync();
        var events = new List<JsonElement>();
        while (await process.StandardOutput.ReadLineAsync(timeout.Token) is { } line)
        {
            using var json = JsonDocument.Parse(line);
            var value = json.RootElement.Clone();
            events.Add(value);
            if (cancelAtPassOne && value.TryGetProperty("stage", out var stage) && stage.GetString() == "PassOne")
            {
                process.StandardInput.Close();
            }
        }
        await process.WaitForExitAsync(timeout.Token);
        Assert.True(events.Count > 0, await errorTask);
        Assert.Equal("done", events[^1].GetProperty("event").GetString());
        Assert.Single(events, e => e.GetProperty("event").GetString() == "done");
        foreach (var value in events.Where(e => e.GetProperty("event").GetString() == "progress"))
            Assert.InRange(value.GetProperty("percent").GetDouble(), 0, 100);
        return new CliResult(process.ExitCode, events);
    }

    private static Process Start(string[] args, string? profileDirectory = null)
    {
#if DEBUG
        const string configuration = "Debug";
#else
        const string configuration = "Release";
#endif
        var executable = Path.Combine(FFmpegEndToEndTests.FindRepositoryRoot(), "src", "VideoCompressor.Cli", "bin", configuration,
            "net10.0-windows", "VideoCompressor.Cli.exe");
        var info = new ProcessStartInfo(executable)
        {
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = new UTF8Encoding(false),
            CreateNoWindow = true
        };
        // Support a repository-local SDK without requiring a machine-wide matching runtime.
        var localRuntime = Path.Combine(FFmpegEndToEndTests.FindRepositoryRoot(), ".dotnet");
        if (Directory.Exists(localRuntime)) info.Environment["DOTNET_ROOT"] = localRuntime;
        if (profileDirectory is not null) info.Environment["LOCALAPPDATA"] = profileDirectory;
        foreach (var arg in args) info.ArgumentList.Add(arg);
        return Process.Start(info) ?? throw new InvalidOperationException("Could not start CLI.");
    }

    private sealed record CliResult(int Code, List<JsonElement> Events)
    {
        public JsonElement Final => Events[^1];
    }
}
