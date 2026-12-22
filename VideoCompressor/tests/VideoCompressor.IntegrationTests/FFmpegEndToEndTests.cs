using System.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using VideoCompressor.App;
using VideoCompressor.Core;
using VideoCompressor.Infrastructure;
using Xunit.Sdk;

namespace VideoCompressor.IntegrationTests;

public sealed class FFmpegEndToEndTests
{
    [Fact]
    public async Task CompleteDiscordPipelinePreservesRealVideoAndAudioUnderTarget_WhenFFmpegIsAvailable()
    {
        var locator = new FFmpegLocator(FindRepositoryRoot());
        var location = locator.Locate();
        if (location is null)
        {
            throw SkipException.ForSkip("FFmpeg integration test skipped: ffmpeg.exe and ffprobe.exe were not found together.");
        }

        var directory = Path.Combine(Path.GetTempPath(), "VideoCompressorIntegration", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            var input = Path.Combine(directory, "synthetic video plus audio.mp4");
            await GenerateSyntheticVideoAsync(location.FFmpegPath, input);

            var options = new FFmpegRuntimeOptions { CustomDirectory = location.DirectoryPath };
            var probe = new FFprobeService(locator, options, NullLogger<FFprobeService>.Instance);
            var validator = new OutputValidator(probe, locator, options, NullLogger<OutputValidator>.Instance);
            var runner = new FFmpegRunner(
                locator, options, new FFmpegCommandBuilder(), validator, NullLogger<FFmpegRunner>.Instance);
            var planner = new DiscordEncodingPlanner();
            var queue = new CompressionQueue(probe, planner, runner);
            var target = DiscordUploadTargetCatalog.CreateCustom(1);
            var job = Assert.Single(queue.AddFiles([input], directory, target, recompressAlreadyCompatible: true));

            await queue.RunAsync();

            Assert.Equal(JobState.Completed, job.State);
            Assert.NotNull(job.FinalOutputPath);
            Assert.True(File.Exists(job.FinalOutputPath));
            var source = await probe.ProbeAsync(input);
            var output = await probe.ProbeAsync(job.FinalOutputPath!);
            Assert.True(source.HasVideo);
            Assert.Single(source.AudioStreams);
            Assert.True(output.HasVideo);
            Assert.Equal("h264", output.VideoCodec);
            Assert.True(output.Width > 0);
            Assert.True(output.Height > 0);
            Assert.True(output.PrimaryVideo!.PacketCount > 0);
            Assert.NotEmpty(output.AudioStreams);
            Assert.True(await DecodeOneFrameAsync(location.FFmpegPath, job.FinalOutputPath!));
            Assert.InRange(Math.Abs((source.Duration - output.Duration).TotalSeconds), 0, 2);
            Assert.True(output.FileSize < job.Plan!.HardLimitBytes);
            Assert.True(output.FileSize < 1_000_000);
            Assert.Empty(Directory.EnumerateFiles(directory, ".ffmpeg2pass-*", SearchOption.TopDirectoryOnly));

            var viewModel = new MainWindowViewModel(
                queue,
                new MemorySettingsStore(directory),
                options,
                locator,
                new FFmpegVersionReader(),
                NullLogger<MainWindowViewModel>.Instance,
                new TemporaryArtifactCleaner());
            viewModel.SynchronizeJobs();
            viewModel.SetSelectedJobs([Assert.Single(viewModel.Jobs)]);
            Assert.True(viewModel.RemoveSelectedCommand.CanExecute(null));
            viewModel.RemoveSelectedCommand.Execute(null);
            Assert.Empty(queue.Jobs);
            Assert.Empty(viewModel.Jobs);
            Assert.True(File.Exists(input));
            Assert.True(File.Exists(job.FinalOutputPath));

            Console.WriteLine(
                $"SYNTHETIC_METRICS input_bytes={source.FileSize} output_bytes={output.FileSize} codec={output.VideoCodec} resolution={output.Width}x{output.Height} duration={output.Duration.TotalSeconds:0.###} audio={output.AudioStreams[0].Codec}");
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    internal static async Task GenerateSyntheticVideoAsync(string ffmpegPath, string output)
    {
        var info = new ProcessStartInfo
        {
            FileName = ffmpegPath,
            UseShellExecute = false,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        foreach (var argument in new[]
        {
            "-hide_banner", "-nostdin", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=4",
            "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=4",
            "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", output
        })
        {
            info.ArgumentList.Add(argument);
        }

        using var process = Process.Start(info) ?? throw new InvalidOperationException("Could not start FFmpeg.");
        var errorTask = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();
        var error = await errorTask;
        Assert.True(process.ExitCode == 0, error);
    }

    internal static async Task<bool> DecodeOneFrameAsync(string ffmpegPath, string input)
    {
        var info = new ProcessStartInfo
        {
            FileName = ffmpegPath,
            UseShellExecute = false,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        foreach (var argument in new[]
        {
            "-v", "error", "-nostdin", "-i", input, "-map", "0:v:0", "-frames:v", "1", "-f", "null", FFmpegCommandBuilder.NullDevice
        })
        {
            info.ArgumentList.Add(argument);
        }

        using var process = Process.Start(info) ?? throw new InvalidOperationException("Could not start FFmpeg decode test.");
        await process.WaitForExitAsync();
        return process.ExitCode == 0;
    }

    internal static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "VideoCompressor.sln")))
        {
            directory = directory.Parent;
        }

        return directory?.FullName ?? AppContext.BaseDirectory;
    }

    private sealed class MemorySettingsStore(string directory) : ISettingsStore
    {
        public Task<AppSettings> LoadAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(new AppSettings { LastOutputDirectory = directory });

        public Task SaveAsync(AppSettings settings, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }
}
