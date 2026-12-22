using Microsoft.Extensions.Logging.Abstractions;
using VideoCompressor.App;
using VideoCompressor.Core;
using VideoCompressor.Infrastructure;

namespace VideoCompressor.Core.Tests;

public sealed class MainWindowViewModelTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "VideoCompressorViewModelTests", Guid.NewGuid().ToString("N"));
    private readonly string _input;

    public MainWindowViewModelTests()
    {
        Directory.CreateDirectory(_directory);
        _input = Path.Combine(_directory, "selected.mp4");
        File.WriteAllBytes(_input, [1]);
    }

    [Fact]
    public void CompletedRowRemainsSelectedAndCanBeRemoved()
    {
        var queue = CreateQueue();
        var job = Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free, true));
        var viewModel = CreateViewModel(queue);
        viewModel.SynchronizeJobs();
        var view = Assert.Single(viewModel.Jobs);
        viewModel.SetSelectedJobs([view]);
        MoveToCompleted(job);
        view.Refresh();

        Assert.Same(view, viewModel.SelectedJob);
        Assert.True(viewModel.RemoveSelectedCommand.CanExecute(null));
        viewModel.RemoveSelectedCommand.Execute(null);

        Assert.Empty(viewModel.Jobs);
        Assert.Empty(queue.Jobs);
        Assert.Null(viewModel.SelectedJob);
    }

    [Fact]
    public void RemoveWithNoSelectionIsSafeAndRemovingLastSelectsNothing()
    {
        var queue = CreateQueue();
        Assert.Single(queue.AddFiles([_input], _directory, DiscordUploadTargetCatalog.Free, true));
        var viewModel = CreateViewModel(queue);
        viewModel.SynchronizeJobs();

        viewModel.RemoveSelectedCommand.Execute(null);
        Assert.Single(viewModel.Jobs);
        viewModel.SetSelectedJobs([Assert.Single(viewModel.Jobs)]);
        viewModel.RemoveSelectedCommand.Execute(null);

        Assert.Empty(queue.Jobs);
        Assert.Null(viewModel.SelectedJob);
    }

    [Fact]
    public void InvalidCustomLimitsDisableStartAndShowValidation()
    {
        var viewModel = CreateViewModel(CreateQueue());
        viewModel.SelectedUploadTarget = DiscordUploadTargetCatalog.Custom;
        foreach (var invalid in new[] { "NaN", "Infinity", "0", "-1", "10001", "999999999999999999999999999999999999" })
        {
            viewModel.CustomUploadLimitText = invalid;
            Assert.False(viewModel.IsCustomLimitValid);
            Assert.NotEmpty(viewModel.CustomLimitValidationMessage);
            Assert.False(viewModel.StartQueueCommand.CanExecute(null));
        }
    }

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    private CompressionQueue CreateQueue() => new(new Probe(), new DiscordEncodingPlanner(), new NeverEncoder());

    private MainWindowViewModel CreateViewModel(CompressionQueue queue) => new(
        queue,
        new MemorySettingsStore(_directory),
        new FFmpegRuntimeOptions(),
        new FFmpegLocator(_directory),
        new FFmpegVersionReader(),
        NullLogger<MainWindowViewModel>.Instance,
        new TemporaryArtifactCleaner());

    private static void MoveToCompleted(CompressionJob job)
    {
        job.TransitionTo(JobState.Analyzing);
        job.TransitionTo(JobState.Planning);
        job.TransitionTo(JobState.PassOne);
        job.TransitionTo(JobState.PassTwo);
        job.TransitionTo(JobState.Validating);
        job.TransitionTo(JobState.Completed);
    }

    private sealed class Probe : IMediaProbe
    {
        public Task<MediaInfo> ProbeAsync(string filePath, CancellationToken cancellationToken = default) =>
            Task.FromResult(TestMedia.Create(fileSize: new FileInfo(filePath).Length) with { FilePath = filePath });
    }

    private sealed class NeverEncoder : IDiscordVideoEncoder
    {
        public Task<DiscordEncodeResult> EncodeAsync(
            string inputPath,
            string temporaryOutputPath,
            MediaInfo source,
            DiscordEncodingPlan plan,
            Action<JobState, string> stageChanged,
            IProgress<EncodingProgress>? progress,
            CancellationToken cancellationToken = default) => throw new InvalidOperationException("Not used.");
    }

    private sealed class MemorySettingsStore(string directory) : ISettingsStore
    {
        public Task<AppSettings> LoadAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(new AppSettings { LastOutputDirectory = directory });

        public Task SaveAsync(AppSettings settings, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }
}
