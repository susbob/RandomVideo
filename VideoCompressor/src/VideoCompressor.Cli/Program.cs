using System.Text;
using Microsoft.Extensions.Logging;
using VideoCompressor.Core;
using VideoCompressor.Infrastructure;

namespace VideoCompressor.Cli;

internal static class Program
{
    public static async Task<int> Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        CliOptions options;
        try
        {
            options = CliOptions.Parse(args);
        }
        catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException)
        {
            Console.Error.WriteLine(exception.Message);
            Console.Error.WriteLine(CliOptions.Usage);
            return 64;
        }

        var events = new JsonLineEvents(Console.Out);
        using var cancellation = new CancellationTokenSource();
        ConsoleCancelEventHandler cancelHandler = (_, e) => { e.Cancel = true; cancellation.Cancel(); };
        Console.CancelKeyPress += cancelHandler;
        // Run the reader on a background thread: console/pipe reads can block synchronously on Windows.
        // The CLI exits without waiting for input when compression finishes normally.
        _ = Task.Run(async () =>
        {
            try
            {
                var buffer = new char[256];
                while (await Console.In.ReadAsync(buffer.AsMemory(), cancellation.Token).ConfigureAwait(false) > 0) { }
                cancellation.Cancel();
            }
            catch (OperationCanceledException) { }
            catch (ObjectDisposedException) { }
            catch (IOException) { try { cancellation.Cancel(); } catch (ObjectDisposedException) { } }
        });

        try
        {
            var localData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrWhiteSpace(localData))
                localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            using var provider = new FileLoggerProvider(Path.Combine(localData, "VideoCompressor", "logs"));
            using var logging = LoggerFactory.Create(builder => builder.AddProvider(provider).SetMinimumLevel(LogLevel.Debug));
            var logger = logging.CreateLogger("VideoCompressor.Cli");
            try
            {
                cancellation.Token.ThrowIfCancellationRequested();
                var locator = new FFmpegLocator();
                var runtime = new FFmpegRuntimeOptions { CustomDirectory = options.FFmpegDirectory };
                var probe = new FFprobeService(locator, runtime, logging.CreateLogger<FFprobeService>());
                var validator = new OutputValidator(probe, locator, runtime, logging.CreateLogger<OutputValidator>());
                var runner = new FFmpegRunner(locator, runtime, new FFmpegCommandBuilder(), validator, logging.CreateLogger<FFmpegRunner>());
                var queue = new CompressionQueue(probe, new DiscordEncodingPlanner(), runner);
                queue.JobChanged += (_, job) => events.Update(job);
                var job = queue.AddFiles([options.Input], options.OutputDirectory,
                    DiscordUploadTargetCatalog.CreateCustom(options.LimitMb)).SingleOrDefault();
                if (job is null)
                    return events.Finish("Failed", message: "The input video could not be found or opened.");

                await queue.RunAsync(cancellation.Token).ConfigureAwait(false);
                if (job.TechnicalDetails is { } details) logger.LogInformation("Compression details: {Details}", details);
                return job.State switch
                {
                    JobState.Completed => events.Finish("Completed", job.FinalOutputPath, job.OutputSize!.Value),
                    JobState.AlreadyFits => events.Finish("AlreadyFits", bytes: job.OriginalSize),
                    JobState.Canceled => events.Finish("Canceled", message: "Compression was canceled."),
                    JobState.Failed when job.Plan?.SplittingRecommended == true => events.Finish("SplitRecommended", message: job.ResultMessage),
                    _ => events.Finish("Failed", message: job.ResultMessage.Replace("Open Details for technical information.", "See the Video Compressor log for details.", StringComparison.Ordinal))
                };
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
            {
                return events.Finish("Canceled", message: "Compression was canceled.");
            }
            catch (Exception exception)
            {
                logger.LogError(exception, "CLI compression failed");
                return events.Finish("Failed", message: "Compression failed. See the Video Compressor log for details.");
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            Console.Error.WriteLine("Could not write the Video Compressor log: " + exception.Message);
            return events.Finish("Failed", message: "The Video Compressor log folder could not be opened.");
        }
        finally
        {
            Console.CancelKeyPress -= cancelHandler;
        }
    }
}
