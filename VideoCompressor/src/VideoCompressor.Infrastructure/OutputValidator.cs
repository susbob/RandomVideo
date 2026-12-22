using System.Diagnostics;
using Microsoft.Extensions.Logging;
using VideoCompressor.Core;

namespace VideoCompressor.Infrastructure;

public sealed class OutputValidator : IOutputValidator
{
    private readonly IMediaProbe _probe;
    private readonly IFFmpegLocator _locator;
    private readonly FFmpegRuntimeOptions _options;
    private readonly ILogger<OutputValidator> _logger;

    public OutputValidator(
        IMediaProbe probe,
        IFFmpegLocator locator,
        FFmpegRuntimeOptions options,
        ILogger<OutputValidator> logger)
    {
        _probe = probe;
        _locator = locator;
        _options = options;
        _logger = logger;
    }

    public async Task<ValidationResult> ValidateAsync(
        string temporaryOutputPath,
        MediaInfo source,
        DiscordEncodingPlan plan,
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(temporaryOutputPath))
        {
            return ValidationResult.Failure("FFmpeg did not create an output file.", ValidationFailureKind.MissingFile);
        }

        if (new FileInfo(temporaryOutputPath).Length <= 0)
        {
            return ValidationResult.Failure("The output file is empty.", ValidationFailureKind.EmptyFile);
        }

        MediaInfo output;
        try
        {
            output = await _probe.ProbeAsync(temporaryOutputPath, cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "FFprobe could not validate {OutputFile}", Path.GetFileName(temporaryOutputPath));
            return ValidationResult.Failure(
                "The output could not be opened by FFprobe.",
                ValidationFailureKind.ProbeFailed,
                details: exception.ToString());
        }

        var mediaValidation = ValidationRules.ValidateDiscordMedia(source, output, plan);
        if (!mediaValidation.IsValid)
        {
            return mediaValidation with { TechnicalDetails = output.ProbeJson };
        }

        var smokeTest = await DecodeOneVideoFrameAsync(temporaryOutputPath, cancellationToken).ConfigureAwait(false);
        if (!smokeTest.Success)
        {
            return ValidationResult.Failure(
                "Compression failed because no playable video frame could be decoded.\nThe incomplete output was deleted.",
                ValidationFailureKind.DecodeFailed,
                output,
                $"FFprobe result:{Environment.NewLine}{output.ProbeJson}{Environment.NewLine}Decode diagnostics:{Environment.NewLine}{smokeTest.Diagnostics}");
        }

        _logger.LogInformation(
            "Validated {OutputFile}: H.264 {Width}x{Height}, {Size} bytes, audio expected {AudioExpected}",
            Path.GetFileName(temporaryOutputPath), output.Width, output.Height, output.FileSize, plan.SourceHasAudio);
        return mediaValidation with
        {
            TechnicalDetails = $"FFprobe result:{Environment.NewLine}{output.ProbeJson}{Environment.NewLine}Decode smoke test: succeeded"
        };
    }

    private async Task<(bool Success, string Diagnostics)> DecodeOneVideoFrameAsync(
        string outputPath,
        CancellationToken cancellationToken)
    {
        var location = _locator.Locate(_options.CustomDirectory) ?? throw new FileNotFoundException("FFmpeg was not found for output validation.");
        var arguments = new[]
        {
            "-v", "error", "-nostdin", "-i", outputPath,
            "-map", "0:v:0", "-frames:v", "1", "-f", "null", FFmpegCommandBuilder.NullDevice
        };
        var startInfo = new ProcessStartInfo
        {
            FileName = location.FFmpegPath,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        foreach (var argument in arguments)
        {
            startInfo.ArgumentList.Add(argument);
        }

        using var process = new Process { StartInfo = startInfo };
        if (!process.Start())
        {
            return (false, "FFmpeg could not be started for the decode smoke test.");
        }

        using var registration = cancellationToken.Register(() => ProcessUtilities.KillTree(process));
        var standardError = process.StandardError.ReadToEndAsync(cancellationToken);
        await process.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
        var diagnostics = await standardError.ConfigureAwait(false);
        return (process.ExitCode == 0, diagnostics);
    }
}
