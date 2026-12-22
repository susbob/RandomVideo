using CommunityToolkit.Mvvm.ComponentModel;
using VideoCompressor.Core;

namespace VideoCompressor.App;

public sealed partial class JobViewModel : ObservableObject
{
    public JobViewModel(CompressionJob job)
    {
        Job = job;
        Refresh();
    }

    public CompressionJob Job { get; }
    public string Filename => Path.GetFileName(Job.InputPath);
    public string UploadTarget => Job.UploadTarget.ToString();

    [ObservableProperty] private string resolution = "—";
    [ObservableProperty] private string duration = "—";
    [ObservableProperty] private string originalSize = "—";
    [ObservableProperty] private string status = "Pending";
    [ObservableProperty] private string progress = "0%";
    [ObservableProperty] private string outputSize = "—";
    [ObservableProperty] private string resultMessage = "Waiting";
    [ObservableProperty] private string category = "Awaiting analysis";
    [ObservableProperty] private string plannedResolution = "—";
    [ObservableProperty] private string plannedFrameRate = "—";
    [ObservableProperty] private string plannedVideoBitRate = "—";
    [ObservableProperty] private string plannedAudioBitRate = "—";
    [ObservableProperty] private string estimatedOutputSize = "—";
    [ObservableProperty] private string selectedLimit = "—";
    [ObservableProperty] private string effectiveTarget = "—";
    [ObservableProperty] private string explanation = "Select a video to create a Discord sizing plan.";

    public void Refresh()
    {
        Resolution = Job.SourceMedia is null ? "—" : $"{Job.SourceMedia.Width}×{Job.SourceMedia.Height}";
        Duration = Job.SourceMedia is null ? "—" : FormatDuration(Job.SourceMedia.Duration);
        OriginalSize = FormatBytes(Job.OriginalSize);
        Status = Job.State.ToString();
        Progress = $"{Job.Progress?.Percentage ?? 0:0.0}%";
        OutputSize = Job.OutputSize is { } bytes ? FormatBytes(bytes) : "—";
        ResultMessage = Job.ResultMessage;
        if (Job.Plan is not { } plan)
        {
            return;
        }

        Category = plan.CategoryDisplay;
        PlannedResolution = $"{plan.OutputWidth}×{plan.OutputHeight}";
        PlannedFrameRate = $"{plan.OutputFrameRate:0.##} fps";
        PlannedVideoBitRate = FormatBitRate(plan.VideoBitRate);
        PlannedAudioBitRate = plan.AudioBitRate == 0 ? "No audio" : FormatBitRate(plan.AudioBitRate);
        EstimatedOutputSize = FormatDecimalBytes(plan.EstimatedOutputBytes);
        SelectedLimit = $"{plan.UploadTarget.LimitMb:0.##} MB ({FormatDecimalBytes(plan.HardLimitBytes)})";
        EffectiveTarget = FormatDecimalBytes(plan.EffectiveTargetBytes);
        Explanation = plan.Explanation;
    }

    public static string FormatBytes(long bytes)
    {
        string[] units = ["B", "KiB", "MiB", "GiB", "TiB"];
        var value = (double)Math.Max(0, bytes);
        var unit = 0;
        while (value >= 1024 && unit < units.Length - 1)
        {
            value /= 1024;
            unit++;
        }

        return $"{value:0.##} {units[unit]}";
    }

    public static string FormatDecimalBytes(long bytes) => $"{bytes / 1_000_000d:0.###} MB";
    public static string FormatBitRate(long bitsPerSecond) => $"{bitsPerSecond / 1000d:0} kbps";
    public static string FormatDuration(TimeSpan duration) => duration.ToString(duration.TotalHours >= 1 ? @"h\:mm\:ss" : @"m\:ss");
}
