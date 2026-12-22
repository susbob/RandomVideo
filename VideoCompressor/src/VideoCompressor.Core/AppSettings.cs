namespace VideoCompressor.Core;

public sealed class AppSettings
{
    public string LastOutputDirectory { get; set; } = Environment.GetFolderPath(Environment.SpecialFolder.MyVideos);
    public string LastUploadTargetId { get; set; } = DiscordUploadTargetCatalog.Free.Id;
    public decimal CustomUploadLimitMb { get; set; } = 10;
    public bool RecompressAlreadyCompatible { get; set; }
    public string? CustomFFmpegDirectory { get; set; }
    public double WindowWidth { get; set; } = 1180;
    public double WindowHeight { get; set; } = 760;
    public double? WindowLeft { get; set; }
    public double? WindowTop { get; set; }
}
