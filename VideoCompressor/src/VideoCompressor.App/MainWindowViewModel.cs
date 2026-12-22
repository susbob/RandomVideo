using System.Collections.ObjectModel;
using System.Diagnostics;
using System.Globalization;
using System.Windows;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Microsoft.Extensions.Logging;
using Microsoft.Win32;
using VideoCompressor.Core;
using VideoCompressor.Infrastructure;

namespace VideoCompressor.App;

public sealed partial class MainWindowViewModel : ObservableObject
{
    private static readonly HashSet<string> VideoExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".3g2", ".3gp", ".asf", ".avi", ".divx", ".dv", ".f4v", ".flv", ".m2t", ".m2ts", ".m4v",
        ".mkv", ".mov", ".mp4", ".mpe", ".mpeg", ".mpg", ".mts", ".mxf", ".ogm", ".ogv", ".qt",
        ".rm", ".rmvb", ".ts", ".vob", ".webm", ".wmv", ".wtv"
    };

    private readonly CompressionQueue _queue;
    private readonly ISettingsStore _settingsStore;
    private readonly FFmpegRuntimeOptions _runtimeOptions;
    private readonly IFFmpegLocator _locator;
    private readonly FFmpegVersionReader _versionReader;
    private readonly ILogger<MainWindowViewModel> _logger;
    private readonly TemporaryArtifactCleaner _artifacts;
    private readonly Dictionary<Guid, JobViewModel> _jobViews = [];
    private readonly List<JobViewModel> _selectedJobs = [];
    private AppSettings _settings = new();
    private CancellationTokenSource? _queueRunCancellation;
    private Task? _queueRunTask;

    public MainWindowViewModel(
        CompressionQueue queue,
        ISettingsStore settingsStore,
        FFmpegRuntimeOptions runtimeOptions,
        IFFmpegLocator locator,
        FFmpegVersionReader versionReader,
        ILogger<MainWindowViewModel> logger,
        TemporaryArtifactCleaner artifacts)
    {
        _queue = queue;
        _settingsStore = settingsStore;
        _runtimeOptions = runtimeOptions;
        _locator = locator;
        _versionReader = versionReader;
        _logger = logger;
        _artifacts = artifacts;
        _queue.JobChanged += QueueOnJobChanged;
        _queue.QueueChanged += QueueOnQueueChanged;
    }

    public ObservableCollection<JobViewModel> Jobs { get; } = [];
    public IReadOnlyList<DiscordUploadTarget> UploadTargets { get; } = DiscordUploadTargetCatalog.All;
    public IReadOnlyList<JobViewModel> SelectedJobs => _selectedJobs;

    [ObservableProperty] private JobViewModel? selectedJob;
    [ObservableProperty] private DiscordUploadTarget selectedUploadTarget = DiscordUploadTargetCatalog.Free;
    [ObservableProperty] private string customUploadLimitText = "10";
    [ObservableProperty] private string customLimitValidationMessage = string.Empty;
    [ObservableProperty] private bool recompressAlreadyCompatible;
    [ObservableProperty] private string outputDirectory = string.Empty;
    [ObservableProperty] private string customFFmpegDirectory = string.Empty;
    [ObservableProperty] private bool isRunning;
    [ObservableProperty] private string overallStatus = "Ready";
    [ObservableProperty] private string currentFilename = "—";
    [ObservableProperty] private double currentPercentage;
    [ObservableProperty] private string currentSpeed = "—";
    [ObservableProperty] private string currentEta = "—";
    [ObservableProperty] private string currentElapsed = "—";
    [ObservableProperty] private string currentOriginalSize = "—";
    [ObservableProperty] private string currentOutputSize = "—";
    [ObservableProperty] private string details = "Application initialized.";
    [ObservableProperty] private double windowWidth = 1240;
    [ObservableProperty] private double windowHeight = 820;
    [ObservableProperty] private double? windowLeft;
    [ObservableProperty] private double? windowTop;

    public bool IsCustomTarget => SelectedUploadTarget.IsCustom;
    public bool IsCustomLimitValid => !SelectedUploadTarget.IsCustom || TryParseCustomLimit(out _, out _);

    public async Task InitializeAsync()
    {
        _settings = await _settingsStore.LoadAsync();
        OutputDirectory = string.IsNullOrWhiteSpace(_settings.LastOutputDirectory)
            ? Environment.GetFolderPath(Environment.SpecialFolder.MyVideos)
            : _settings.LastOutputDirectory;
        SelectedUploadTarget = DiscordUploadTargetCatalog.Find(_settings.LastUploadTargetId);
        CustomUploadLimitText = (_settings.CustomUploadLimitMb > 0 ? _settings.CustomUploadLimitMb : 10)
            .ToString("0.##", CultureInfo.CurrentCulture);
        RecompressAlreadyCompatible = _settings.RecompressAlreadyCompatible;
        CustomFFmpegDirectory = _settings.CustomFFmpegDirectory ?? string.Empty;
        WindowWidth = Math.Max(900, _settings.WindowWidth);
        WindowHeight = Math.Max(650, _settings.WindowHeight);
        WindowLeft = _settings.WindowLeft;
        WindowTop = _settings.WindowTop;
        _runtimeOptions.CustomDirectory = EmptyToNull(CustomFFmpegDirectory);
        ValidateCustomLimit();
        SynchronizeJobs();
        var staleCount = _artifacts.CleanupStaleArtifacts(OutputDirectory, DateTime.UtcNow.AddHours(-24));
        if (staleCount > 0)
        {
            AppendDetails($"Removed {staleCount} stale temporary artifact(s) from an interrupted prior run.");
        }

        var location = _locator.Locate(_runtimeOptions.CustomDirectory);
        if (location is null)
        {
            OverallStatus = "FFmpeg not found — configure the FFmpeg folder before encoding.";
            AppendDetails("FFmpeg and FFprobe were not found together.");
            return;
        }

        OverallStatus = $"Ready — FFmpeg found in {location.DirectoryPath}";
        AppendDetails($"FFmpeg resolved to: {location.FFmpegPath}");
        try
        {
            AppendDetails(await _versionReader.ReadAsync(location.FFmpegPath));
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "FFmpeg version could not be read");
        }
    }

    public void SynchronizeJobs()
    {
        foreach (var job in _queue.Jobs)
        {
            if (_jobViews.ContainsKey(job.Id))
            {
                continue;
            }

            var view = new JobViewModel(job);
            _jobViews.Add(job.Id, view);
            Jobs.Add(view);
        }

        RefreshCommandStates();
    }

    public void SetSelectedJobs(IEnumerable<JobViewModel> jobs)
    {
        _selectedJobs.Clear();
        _selectedJobs.AddRange(jobs.Where(Jobs.Contains).DistinctBy(job => job.Job.Id));
        if (SelectedJob is null || !_selectedJobs.Contains(SelectedJob))
        {
            SelectedJob = _selectedJobs.LastOrDefault();
        }

        OnPropertyChanged(nameof(SelectedJobs));
        RefreshCommandStates();
    }

    [RelayCommand]
    private async Task AddFilesAsync()
    {
        var dialog = new OpenFileDialog
        {
            Title = "Add video files",
            Multiselect = true,
            Filter = "Video files|*.3g2;*.3gp;*.asf;*.avi;*.divx;*.dv;*.f4v;*.flv;*.m2t;*.m2ts;*.m4v;*.mkv;*.mov;*.mp4;*.mpe;*.mpeg;*.mpg;*.mts;*.mxf;*.ogm;*.ogv;*.qt;*.rm;*.rmvb;*.ts;*.vob;*.webm;*.wmv;*.wtv|All files|*.*"
        };
        if (dialog.ShowDialog() == true)
        {
            await AddPathsAsync(dialog.FileNames);
        }
    }

    [RelayCommand]
    private async Task AddFolderAsync()
    {
        var dialog = new OpenFolderDialog { Title = "Add videos from folder", Multiselect = false };
        if (dialog.ShowDialog() == true)
        {
            await AddPathsAsync([dialog.FolderName]);
        }
    }

    [RelayCommand]
    private void ChooseOutputDirectory()
    {
        var dialog = new OpenFolderDialog { Title = "Select output directory", InitialDirectory = OutputDirectory };
        if (dialog.ShowDialog() == true)
        {
            OutputDirectory = dialog.FolderName;
        }
    }

    [RelayCommand]
    private void ChooseFFmpegDirectory()
    {
        var dialog = new OpenFolderDialog { Title = "Select folder containing ffmpeg.exe and ffprobe.exe" };
        if (dialog.ShowDialog() != true)
        {
            return;
        }

        CustomFFmpegDirectory = dialog.FolderName;
        _runtimeOptions.CustomDirectory = dialog.FolderName;
        var location = _locator.Locate(dialog.FolderName);
        OverallStatus = location is null
            ? "That folder does not contain both ffmpeg.exe and ffprobe.exe."
            : $"FFmpeg found in {location.DirectoryPath}";
    }

    private bool CanRemoveSelected() => _selectedJobs.Any(view => _queue.CanRemove(view.Job));

    [RelayCommand(CanExecute = nameof(CanRemoveSelected))]
    private void RemoveSelected()
    {
        var selected = _selectedJobs.ToArray();
        if (selected.Length == 0)
        {
            return;
        }

        var firstIndex = selected.Select(Jobs.IndexOf).Where(index => index >= 0).DefaultIfEmpty(0).Min();
        var result = _queue.Remove(selected.Select(view => view.Job));
        RemoveViews(result.Removed);
        if (result.RetainedActive.Count > 0)
        {
            OverallStatus = result.Removed.Count > 0
                ? $"Removed {result.Removed.Count} job(s). The active job was retained; cancel it first to remove it."
                : "The active job cannot be removed. Cancel it first.";
        }
        else if (result.RetainedIneligible.Count > 0)
        {
            OverallStatus = result.Removed.Count > 0
                ? $"Removed {result.Removed.Count} job(s); jobs still being prepared were retained."
                : "Jobs that are currently being prepared cannot be removed.";
        }
        else
        {
            OverallStatus = $"Removed {result.Removed.Count} job(s). Source and output files were left unchanged.";
        }

        SelectNeighbor(firstIndex);
    }

    [RelayCommand]
    private void ClearFinished()
    {
        var removed = _queue.ClearFinished();
        RemoveViews(removed);
        OverallStatus = removed.Count == 0 ? "There are no finished jobs to clear." : $"Cleared {removed.Count} finished job(s).";
        SelectNeighbor(0);
    }

    [RelayCommand]
    private void ClearQueue()
    {
        var active = _queue.ActiveJob;
        var removed = _queue.ClearQueue();
        RemoveViews(removed);
        OverallStatus = active is null
            ? $"Cleared {removed.Count} queue job(s)."
            : $"Cleared {removed.Count} non-active job(s). The active job was retained.";
        SelectNeighbor(0);
    }

    private bool CanRetrySelected() => SelectedJob?.Job.State is JobState.Failed or JobState.Canceled or JobState.Skipped;

    [RelayCommand(CanExecute = nameof(CanRetrySelected))]
    private void RetrySelected()
    {
        if (SelectedJob is { } selected && _queue.Retry(selected.Job))
        {
            selected.Refresh();
            OverallStatus = $"Queued {selected.Filename} for reanalysis.";
        }

        RefreshCommandStates();
    }

    private bool CanOpenOutput() => SelectedJob?.Job is { State: JobState.Completed, FinalOutputPath: not null };

    [RelayCommand(CanExecute = nameof(CanOpenOutput))]
    private void OpenOutput()
    {
        var path = SelectedJob?.Job.FinalOutputPath;
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
        {
            OverallStatus = "The completed output file was moved or deleted and can no longer be opened.";
            return;
        }

        try
        {
            var startInfo = new ProcessStartInfo
            {
                FileName = "explorer.exe",
                UseShellExecute = false
            };
            startInfo.ArgumentList.Add("/select,");
            startInfo.ArgumentList.Add(path);
            Process.Start(startInfo);
        }
        catch (Exception exception) when (exception is InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            _logger.LogError(exception, "Could not open output folder for {OutputPath}", path);
            OverallStatus = "Windows Explorer could not be opened for this output.";
        }
    }

    private bool CanStartQueue() =>
        !IsRunning
        && !string.IsNullOrWhiteSpace(OutputDirectory)
        && IsCustomLimitValid
        && _queue.Jobs.Any(job => job.State is JobState.Pending or JobState.Planning);

    [RelayCommand(CanExecute = nameof(CanStartQueue))]
    private async Task StartQueueAsync()
    {
        if (!TryGetSelectedTarget(out _, out var validationMessage))
        {
            OverallStatus = validationMessage;
            return;
        }

        _runtimeOptions.CustomDirectory = EmptyToNull(CustomFFmpegDirectory);
        await SaveSettingsAsync();
        IsRunning = true;
        _queueRunCancellation = new CancellationTokenSource();
        _queueRunTask = _queue.RunAsync(_queueRunCancellation.Token);
        RefreshCommandStates();
        try
        {
            await _queueRunTask;
            var completed = _queue.Jobs.Count(job => job.State == JobState.Completed);
            var failed = _queue.Jobs.Count(job => job.State == JobState.Failed);
            var fits = _queue.Jobs.Count(job => job.State == JobState.AlreadyFits);
            var canceled = _queue.Jobs.Count(job => job.State == JobState.Canceled);
            OverallStatus = $"Queue finished: {completed} completed, {fits} already fit, {failed} failed, {canceled} canceled.";
        }
        catch (OperationCanceledException)
        {
            OverallStatus = "Queue canceled.";
        }
        finally
        {
            _queueRunCancellation.Dispose();
            _queueRunCancellation = null;
            _queueRunTask = null;
            IsRunning = false;
            CurrentFilename = "—";
            RefreshCommandStates();
        }
    }

    [RelayCommand]
    private void CancelCurrent()
    {
        _queue.CancelCurrent();
        OverallStatus = "Canceling current job…";
    }

    public async Task CancelAndWaitForShutdownAsync()
    {
        _queueRunCancellation?.Cancel();
        _queue.CancelCurrent();
        if (_queueRunTask is { } task)
        {
            try
            {
                await task;
            }
            catch (OperationCanceledException)
            {
            }
        }
    }

    public async void AddDroppedPaths(IEnumerable<string> paths) => await AddPathsAsync(paths);

    public async Task SaveWindowSettingsAsync(double width, double height, double left, double top)
    {
        WindowWidth = width;
        WindowHeight = height;
        WindowLeft = left;
        WindowTop = top;
        await SaveSettingsAsync();
    }

    partial void OnSelectedUploadTargetChanged(DiscordUploadTarget value)
    {
        OnPropertyChanged(nameof(IsCustomTarget));
        ValidateCustomLimit();
    }

    partial void OnCustomUploadLimitTextChanged(string value) => ValidateCustomLimit();
    partial void OnOutputDirectoryChanged(string value) => RefreshCommandStates();
    partial void OnIsRunningChanged(bool value) => RefreshCommandStates();

    partial void OnSelectedJobChanged(JobViewModel? value)
    {
        if (value is not null)
        {
            Details = string.Join(Environment.NewLine,
                value.Job.ResultMessage,
                value.Explanation,
                value.Job.TechnicalDetails ?? "No technical details.",
                value.Job.FinalOutputPath is null ? string.Empty : $"Output: {value.Job.FinalOutputPath}");
        }

        RefreshCommandStates();
    }

    private async Task AddPathsAsync(IEnumerable<string> paths)
    {
        if (IsRunning)
        {
            OverallStatus = "Wait for the queue to finish before adding files.";
            return;
        }

        if (!TryGetSelectedTarget(out var target, out var validationMessage))
        {
            OverallStatus = validationMessage;
            return;
        }

        try
        {
            _ = Path.GetFullPath(OutputDirectory);
        }
        catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException)
        {
            OverallStatus = "The output folder path is invalid. Choose a valid folder before adding files.";
            return;
        }

        var files = new List<string>();
        foreach (var path in paths)
        {
            if (File.Exists(path))
            {
                files.Add(path);
            }
            else if (Directory.Exists(path))
            {
                try
                {
                    files.AddRange(Directory.EnumerateFiles(path, "*", SearchOption.TopDirectoryOnly)
                        .Where(file => VideoExtensions.Contains(Path.GetExtension(file))));
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    AppendDetails($"Could not read folder '{path}': {exception.Message}");
                }
            }
        }

        var added = _queue.AddFiles(files, OutputDirectory, target!, RecompressAlreadyCompatible);
        SynchronizeJobs();
        OverallStatus = added.Count == 0 ? "No new video files were added." : $"Analyzing {added.Count} file(s)…";
        foreach (var job in added)
        {
            await _queue.AnalyzeAsync(job);
        }

        OverallStatus = added.Count == 0
            ? OverallStatus
            : $"Created Discord plans for {added.Count} file(s). Review them, then start compression.";
        RefreshCommandStates();
    }

    private void QueueOnJobChanged(object? sender, CompressionJob job) => RunOnUiThread(() =>
    {
        if (!_jobViews.TryGetValue(job.Id, out var view))
        {
            return;
        }

        view.Refresh();
        if (ReferenceEquals(job, _queue.ActiveJob))
        {
            CurrentFilename = Path.GetFileName(job.InputPath);
            CurrentPercentage = ProgressCalculator.ClampPercentage(job.Progress?.Percentage ?? 0);
            CurrentSpeed = job.Progress?.Speed is > 0 and { } speed && double.IsFinite(speed) ? $"{speed:0.00}×" : "—";
            CurrentEta = job.Progress?.EstimatedRemaining is { } eta ? JobViewModel.FormatDuration(eta) : "—";
            CurrentElapsed = job.Progress is { } progress ? JobViewModel.FormatDuration(progress.Elapsed) : "—";
            CurrentOriginalSize = JobViewModel.FormatBytes(job.OriginalSize);
            CurrentOutputSize = job.OutputSize is { } output
                ? JobViewModel.FormatDecimalBytes(output)
                : job.Progress?.OutputBytes is { } bytes ? JobViewModel.FormatDecimalBytes(bytes) : "—";
            OverallStatus = $"{job.State}: {job.ResultMessage}";
        }

        if (JobStateRules.IsTerminal(job.State))
        {
            AppendDetails($"{Path.GetFileName(job.InputPath)} — {job.State}: {job.ResultMessage}");
        }

        RefreshCommandStates();
    });

    private void QueueOnQueueChanged(object? sender, EventArgs args) => RunOnUiThread(RefreshCommandStates);

    private void RemoveViews(IEnumerable<CompressionJob> jobs)
    {
        var ids = jobs.Select(job => job.Id).ToHashSet();
        foreach (var view in Jobs.Where(view => ids.Contains(view.Job.Id)).ToArray())
        {
            Jobs.Remove(view);
            _jobViews.Remove(view.Job.Id);
            _selectedJobs.Remove(view);
        }

        OnPropertyChanged(nameof(SelectedJobs));
        RefreshCommandStates();
    }

    private void SelectNeighbor(int preferredIndex)
    {
        if (Jobs.Count == 0)
        {
            _selectedJobs.Clear();
            SelectedJob = null;
            OnPropertyChanged(nameof(SelectedJobs));
            return;
        }

        var neighbor = Jobs[Math.Clamp(preferredIndex, 0, Jobs.Count - 1)];
        _selectedJobs.Clear();
        _selectedJobs.Add(neighbor);
        SelectedJob = neighbor;
        OnPropertyChanged(nameof(SelectedJobs));
    }

    private bool TryGetSelectedTarget(out DiscordUploadTarget? target, out string message)
    {
        if (!SelectedUploadTarget.IsCustom)
        {
            target = SelectedUploadTarget;
            message = string.Empty;
            return true;
        }

        if (!TryParseCustomLimit(out var limit, out message))
        {
            target = null;
            return false;
        }

        target = DiscordUploadTargetCatalog.CreateCustom(limit);
        return true;
    }

    private bool TryParseCustomLimit(out decimal limit, out string message)
    {
        var parsed = decimal.TryParse(CustomUploadLimitText, NumberStyles.Number, CultureInfo.CurrentCulture, out limit)
            || decimal.TryParse(CustomUploadLimitText, NumberStyles.Number, CultureInfo.InvariantCulture, out limit);
        if (!parsed || limit <= 0 || limit > DiscordEncodingDefaults.MaximumUploadLimitMb)
        {
            message = $"Enter a numeric upload limit greater than 0 and no more than {DiscordEncodingDefaults.MaximumUploadLimitMb:0} MB.";
            return false;
        }

        message = string.Empty;
        return true;
    }

    private void ValidateCustomLimit()
    {
        _ = TryParseCustomLimit(out _, out var message);
        CustomLimitValidationMessage = SelectedUploadTarget.IsCustom ? message : string.Empty;
        OnPropertyChanged(nameof(IsCustomLimitValid));
        RefreshCommandStates();
    }

    private async Task SaveSettingsAsync()
    {
        _settings.LastOutputDirectory = OutputDirectory;
        _settings.LastUploadTargetId = SelectedUploadTarget.Id;
        if (TryParseCustomLimit(out var customLimit, out _))
        {
            _settings.CustomUploadLimitMb = customLimit;
        }

        _settings.RecompressAlreadyCompatible = RecompressAlreadyCompatible;
        _settings.CustomFFmpegDirectory = EmptyToNull(CustomFFmpegDirectory);
        _settings.WindowWidth = WindowWidth;
        _settings.WindowHeight = WindowHeight;
        _settings.WindowLeft = WindowLeft;
        _settings.WindowTop = WindowTop;
        try
        {
            await _settingsStore.SaveAsync(_settings);
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "Settings could not be saved");
            AppendDetails("Settings could not be saved. See the log for details.");
        }
    }

    private void RefreshCommandStates()
    {
        RemoveSelectedCommand.NotifyCanExecuteChanged();
        RetrySelectedCommand.NotifyCanExecuteChanged();
        OpenOutputCommand.NotifyCanExecuteChanged();
        StartQueueCommand.NotifyCanExecuteChanged();
    }

    private static void RunOnUiThread(Action action)
    {
        var dispatcher = Application.Current?.Dispatcher;
        if (dispatcher is null || dispatcher.CheckAccess())
        {
            action();
        }
        else
        {
            dispatcher.BeginInvoke(action);
        }
    }

    private void AppendDetails(string message) => Details += Environment.NewLine + $"[{DateTime.Now:T}] {message}";
    private static string? EmptyToNull(string value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
