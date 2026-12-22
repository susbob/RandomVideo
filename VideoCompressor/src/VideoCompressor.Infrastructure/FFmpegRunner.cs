using System.Diagnostics;
using Microsoft.Extensions.Logging;
using VideoCompressor.Core;

namespace VideoCompressor.Infrastructure;

public sealed class FFmpegRunner : IDiscordVideoEncoder
{
    private const int DiagnosticLineLimit = 160;
    private readonly IFFmpegLocator _locator;
    private readonly FFmpegRuntimeOptions _options;
    private readonly FFmpegCommandBuilder _commandBuilder;
    private readonly IOutputValidator _validator;
    private readonly ILogger<FFmpegRunner> _logger;
    private readonly TemporaryArtifactCleaner _artifacts;

    public FFmpegRunner(
        IFFmpegLocator locator,
        FFmpegRuntimeOptions options,
        FFmpegCommandBuilder commandBuilder,
        IOutputValidator validator,
        ILogger<FFmpegRunner> logger,
        TemporaryArtifactCleaner? artifacts = null)
    {
        _locator = locator;
        _options = options;
        _commandBuilder = commandBuilder;
        _validator = validator;
        _logger = logger;
        _artifacts = artifacts ?? new TemporaryArtifactCleaner();
    }

    public async Task<DiscordEncodeResult> EncodeAsync(
        string inputPath,
        string temporaryOutputPath,
        MediaInfo source,
        DiscordEncodingPlan plan,
        Action<JobState, string> stageChanged,
        IProgress<EncodingProgress>? progress,
        CancellationToken cancellationToken = default)
    {
        var location = _locator.Locate(_options.CustomDirectory) ?? throw new FileNotFoundException(
            "FFmpeg and FFprobe were not found together. Place both in tools\\ffmpeg, install them on PATH, or select their folder in application settings.");
        var passLogPrefix = Path.Combine(
            Path.GetDirectoryName(temporaryOutputPath)!,
            $".ffmpeg2pass-{Guid.NewGuid():N}");
        var diagnostics = new List<string>();
        diagnostics.Add($"Selected video stream: absolute index {plan.SelectedVideoStreamIndex}, type index {plan.SelectedVideoTypeIndex} ({plan.VideoMapSpecifier}).");
        diagnostics.Add(plan.SourceHasAudio
            ? $"Selected audio stream: absolute index {plan.SelectedAudioStreamIndex}, type index {plan.SelectedAudioTypeIndex} ({plan.AudioMapSpecifier})."
            : "Selected audio stream: none.");
        var videoBitRate = plan.VideoBitRate;
        var validation = ValidationResult.Failure("Encoding did not reach validation.", ValidationFailureKind.ProbeFailed);
        try
        {
            for (var attempt = 0; attempt < 2; attempt++)
            {
                var attemptLabel = attempt == 0 ? string.Empty : " (size-correction retry)";
                stageChanged(JobState.PassOne, $"Pass 1 of 2: Analyzing video{attemptLabel}");
                var firstPassArguments = _commandBuilder.BuildFirstPassArguments(inputPath, plan, videoBitRate, passLogPrefix);
                AppendCommand(diagnostics, "Pass 1 arguments", firstPassArguments);
                var firstPass = await RunProcessAsync(
                    location.FFmpegPath,
                    firstPassArguments,
                    source.Duration,
                    0,
                    35,
                    "Pass 1 of 2: Analyzing video",
                    progress,
                    cancellationToken).ConfigureAwait(false);
                diagnostics.AddRange(firstPass.Diagnostics);
                if (firstPass.ExitCode != 0)
                {
                    return Failed(videoBitRate, validation, diagnostics, $"FFmpeg pass one exited with code {firstPass.ExitCode}.");
                }

                stageChanged(JobState.PassTwo, $"Pass 2 of 2: Encoding video{attemptLabel}");
                var secondPassArguments = _commandBuilder.BuildSecondPassArguments(
                    inputPath, temporaryOutputPath, plan, videoBitRate, passLogPrefix);
                AppendCommand(diagnostics, "Pass 2 arguments", secondPassArguments);
                var secondPass = await RunProcessAsync(
                    location.FFmpegPath,
                    secondPassArguments,
                    source.Duration,
                    35,
                    60,
                    "Pass 2 of 2: Encoding video",
                    progress,
                    cancellationToken).ConfigureAwait(false);
                diagnostics.AddRange(secondPass.Diagnostics);
                if (secondPass.ExitCode != 0)
                {
                    return Failed(videoBitRate, validation, diagnostics, $"FFmpeg pass two exited with code {secondPass.ExitCode}.");
                }

                stageChanged(JobState.Validating, "Validating output");
                progress?.Report(new EncodingProgress(
                    source.Duration, 97, null, TimeSpan.Zero, TimeSpan.Zero,
                    File.Exists(temporaryOutputPath) ? new FileInfo(temporaryOutputPath).Length : null,
                    "Validating output"));
                validation = await _validator.ValidateAsync(temporaryOutputPath, source, plan, cancellationToken).ConfigureAwait(false);
                diagnostics.Add($"Validation: {validation.Message}");
                if (!string.IsNullOrWhiteSpace(validation.TechnicalDetails))
                {
                    diagnostics.Add(validation.TechnicalDetails);
                }

                var actualBytes = File.Exists(temporaryOutputPath) ? new FileInfo(temporaryOutputPath).Length : 0;
                var eligibleForSizeRetry = validation.IsValid || validation.FailureKind == ValidationFailureKind.SizeExceeded;
                if (eligibleForSizeRetry && actualBytes > plan.EffectiveTargetBytes && attempt == 0)
                {
                    var corrected = DiscordEncodingPlanner.CalculateCorrectedVideoBitRate(
                        videoBitRate, plan.EffectiveTargetBytes, actualBytes);
                    diagnostics.Add(
                        $"Size correction: {actualBytes} bytes exceeded effective target {plan.EffectiveTargetBytes}; video bitrate {videoBitRate} -> {corrected} bps.");
                    if (corrected >= videoBitRate)
                    {
                        return Failed(videoBitRate, validation, diagnostics, "The size-correction bitrate was not lower than the original bitrate.");
                    }

                    videoBitRate = corrected;
                    _artifacts.DeleteTemporaryOutput(temporaryOutputPath);
                    continue;
                }

                if (!validation.IsValid)
                {
                    return new DiscordEncodeResult(false, actualBytes > 0 ? actualBytes : null, videoBitRate, validation, diagnostics);
                }

                if (actualBytes >= plan.HardLimitBytes)
                {
                    validation = ValidationResult.Failure(
                        "The corrected output still exceeds the selected Discord upload limit.",
                        ValidationFailureKind.SizeExceeded,
                        validation.OutputMedia,
                        validation.TechnicalDetails);
                    return new DiscordEncodeResult(false, actualBytes, videoBitRate, validation, diagnostics);
                }

                progress?.Report(new EncodingProgress(
                    source.Duration, 100, null, TimeSpan.Zero, TimeSpan.Zero, actualBytes, "Validation complete"));
                return new DiscordEncodeResult(true, actualBytes, videoBitRate, validation, diagnostics);
            }

            return Failed(videoBitRate, validation, diagnostics, "The one permitted size-correction retry did not produce a valid output.");
        }
        catch (OperationCanceledException)
        {
            _artifacts.DeleteTemporaryOutput(temporaryOutputPath);
            throw;
        }
        finally
        {
            _artifacts.DeletePassLogs(passLogPrefix);
        }
    }

    private async Task<ProcessResult> RunProcessAsync(
        string ffmpegPath,
        IReadOnlyList<string> arguments,
        TimeSpan sourceDuration,
        double progressBase,
        double progressWeight,
        string status,
        IProgress<EncodingProgress>? progress,
        CancellationToken cancellationToken)
    {
        var startInfo = new ProcessStartInfo
        {
            FileName = ffmpegPath,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        foreach (var argument in arguments)
        {
            startInfo.ArgumentList.Add(argument);
        }

        _logger.LogInformation("FFmpeg arguments: {Arguments}", string.Join(' ', arguments));
        using var process = new Process { StartInfo = startInfo };
        if (!process.Start())
        {
            throw new InvalidOperationException("FFmpeg could not be started.");
        }

        var stopwatch = Stopwatch.StartNew();
        var parser = new FFmpegProgressParser(sourceDuration, () => stopwatch.Elapsed);
        var recent = new Queue<string>();
        var lastActivityUtc = DateTime.UtcNow;
        void RecordActivity() => lastActivityUtc = DateTime.UtcNow;
        using var registration = cancellationToken.Register(() => ProcessUtilities.KillTree(process));
        var stdoutTask = ReadProgressAsync(
            process.StandardOutput, parser, progress, progressBase, progressWeight, status, RecordActivity, cancellationToken);
        var stderrTask = ReadDiagnosticsAsync(process.StandardError, recent, RecordActivity, cancellationToken);
        try
        {
            var exitTask = process.WaitForExitAsync(cancellationToken);
            while (!exitTask.IsCompleted)
            {
                await Task.WhenAny(exitTask, Task.Delay(_options.WatchdogPollInterval, cancellationToken)).ConfigureAwait(false);
                if (!exitTask.IsCompleted && DateTime.UtcNow - lastActivityUtc > _options.InactivityTimeout)
                {
                    ProcessUtilities.KillTree(process);
                    await process.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
                    throw new TimeoutException(
                        $"FFmpeg produced no progress or diagnostic output for {_options.InactivityTimeout.TotalMinutes:0.#} minutes and was stopped as unresponsive.");
                }
            }

            await Task.WhenAll(stdoutTask, stderrTask).ConfigureAwait(false);
            return new ProcessResult(process.ExitCode, recent.ToArray());
        }
        catch (OperationCanceledException)
        {
            ProcessUtilities.KillTree(process);
            await process.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
            throw;
        }
    }

    private static async Task ReadProgressAsync(
        StreamReader reader,
        FFmpegProgressParser parser,
        IProgress<EncodingProgress>? progress,
        double progressBase,
        double progressWeight,
        string status,
        Action recordActivity,
        CancellationToken cancellationToken)
    {
        while (await reader.ReadLineAsync(cancellationToken).ConfigureAwait(false) is { } line)
        {
            recordActivity();
            if (parser.ParseLine(line) is not { } update)
            {
                continue;
            }

            progress?.Report(update with
            {
                Percentage = progressBase + update.Percentage / 100d * progressWeight,
                Status = status
            });
        }
    }

    private async Task ReadDiagnosticsAsync(
        StreamReader reader,
        Queue<string> diagnostics,
        Action recordActivity,
        CancellationToken cancellationToken)
    {
        while (await reader.ReadLineAsync(cancellationToken).ConfigureAwait(false) is { } line)
        {
            recordActivity();
            _logger.LogDebug("FFmpeg: {Diagnostic}", line);
            diagnostics.Enqueue(line);
            while (diagnostics.Count > DiagnosticLineLimit)
            {
                diagnostics.Dequeue();
            }
        }
    }

    private static DiscordEncodeResult Failed(
        int videoBitRate,
        ValidationResult validation,
        List<string> diagnostics,
        string message)
    {
        diagnostics.Add(message);
        var failure = validation.IsValid || validation.Message == "Encoding did not reach validation."
            ? ValidationResult.Failure(message, ValidationFailureKind.ProbeFailed)
            : validation;
        return new DiscordEncodeResult(false, null, videoBitRate, failure, diagnostics);
    }

    private static void AppendCommand(List<string> diagnostics, string label, IReadOnlyList<string> arguments) =>
        diagnostics.Add($"{label}:{Environment.NewLine}{string.Join(Environment.NewLine, arguments.Select((argument, index) => $"  [{index}] {argument}"))}");

    private sealed record ProcessResult(int ExitCode, IReadOnlyList<string> Diagnostics);
}
