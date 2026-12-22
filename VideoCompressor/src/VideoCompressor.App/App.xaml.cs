using System.Windows;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using VideoCompressor.Core;
using VideoCompressor.Infrastructure;

namespace VideoCompressor.App;

public partial class App : Application
{
    private ServiceProvider? _services;
    private FileLoggerProvider? _fileLogger;

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        var localDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "VideoCompressor");
        _fileLogger = new FileLoggerProvider(Path.Combine(localDirectory, "logs"));

        var services = new ServiceCollection();
        services.AddLogging(builder => builder.AddProvider(_fileLogger));
        services.AddSingleton<FFmpegRuntimeOptions>();
        services.AddSingleton<IFFmpegLocator, FFmpegLocator>();
        services.AddSingleton<FFmpegCommandBuilder>();
        services.AddSingleton<TemporaryArtifactCleaner>();
        services.AddSingleton<FFmpegVersionReader>();
        services.AddSingleton<IDiscordEncodingPlanner, DiscordEncodingPlanner>();
        services.AddSingleton<IMediaProbe, FFprobeService>();
        services.AddSingleton<IOutputValidator, OutputValidator>();
        services.AddSingleton<IDiscordVideoEncoder, FFmpegRunner>();
        services.AddSingleton<ISettingsStore, JsonSettingsStore>();
        services.AddSingleton<CompressionQueue>();
        services.AddSingleton<MainWindowViewModel>();
        services.AddSingleton<MainWindow>();
        _services = services.BuildServiceProvider();

        var logger = _services.GetRequiredService<ILogger<App>>();
        logger.LogInformation("Video Compressor {Version} starting; log file {LogPath}",
            typeof(App).Assembly.GetName().Version, _fileLogger.CurrentLogPath);
        DispatcherUnhandledException += (_, args) =>
        {
            logger.LogCritical(args.Exception, "Unhandled WPF dispatcher exception");
            MessageBox.Show(
                "Video Compressor encountered a fatal error and must close. Technical details were written to the log.",
                "Video Compressor", MessageBoxButton.OK, MessageBoxImage.Error);
        };
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
            logger.LogCritical(args.ExceptionObject as Exception, "Unhandled application-domain exception");
        TaskScheduler.UnobservedTaskException += (_, args) =>
            logger.LogError(args.Exception, "Unobserved task exception");

        try
        {
            var viewModel = _services.GetRequiredService<MainWindowViewModel>();
            await viewModel.InitializeAsync();
            var window = _services.GetRequiredService<MainWindow>();
            MainWindow = window;
            window.Show();
        }
        catch (Exception ex)
        {
            logger.LogCritical(ex, "Application startup failed");
            MessageBox.Show("Video Compressor could not start. See the log for technical details.",
                "Startup failed", MessageBoxButton.OK, MessageBoxImage.Error);
            Shutdown(1);
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _services?.Dispose();
        _fileLogger?.Dispose();
        base.OnExit(e);
    }
}
