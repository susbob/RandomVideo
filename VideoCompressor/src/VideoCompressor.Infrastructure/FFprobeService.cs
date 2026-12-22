using System.Diagnostics;
using Microsoft.Extensions.Logging;
using VideoCompressor.Core;

namespace VideoCompressor.Infrastructure;

public sealed class FFprobeService : IMediaProbe
{
    private readonly IFFmpegLocator _locator;
    private readonly FFmpegRuntimeOptions _options;
    private readonly ILogger<FFprobeService> _logger;

    public FFprobeService(IFFmpegLocator locator, FFmpegRuntimeOptions options, ILogger<FFprobeService> logger)
    {
        _locator = locator;
        _options = options;
        _logger = logger;
    }

    public async Task<MediaInfo> ProbeAsync(string filePath, CancellationToken cancellationToken = default)
    {
        var location = _locator.Locate(_options.CustomDirectory) ?? throw CreateNotFoundException();
        var startInfo = new ProcessStartInfo
        {
            FileName = location.FFprobePath,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        foreach (var argument in new[]
        {
            "-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", "-count_packets", filePath
        })
        {
            startInfo.ArgumentList.Add(argument);
        }

        _logger.LogInformation("Probing input {InputFile} with {FFprobePath}", Path.GetFileName(filePath), location.FFprobePath);
        using var process = new Process { StartInfo = startInfo };
        if (!process.Start())
        {
            throw new InvalidOperationException("FFprobe could not be started.");
        }

        using var registration = cancellationToken.Register(() => ProcessUtilities.KillTree(process));
        var outputTask = process.StandardOutput.ReadToEndAsync(cancellationToken);
        var errorTask = process.StandardError.ReadToEndAsync(cancellationToken);
        try
        {
            await process.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
            var output = await outputTask.ConfigureAwait(false);
            var error = await errorTask.ConfigureAwait(false);
            if (process.ExitCode != 0)
            {
                throw new InvalidDataException($"FFprobe could not open '{Path.GetFileName(filePath)}': {error.Trim()}");
            }

            return FFprobeJsonParser.Parse(output, filePath);
        }
        catch (OperationCanceledException)
        {
            ProcessUtilities.KillTree(process);
            await process.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
            throw;
        }
    }

    private static FileNotFoundException CreateNotFoundException() => new(
        "FFmpeg and FFprobe were not found together. Place both .exe files in tools\\ffmpeg, install them on PATH, or select their folder in application settings.");
}
