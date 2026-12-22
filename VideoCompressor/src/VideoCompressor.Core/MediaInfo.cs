namespace VideoCompressor.Core;

public sealed record VideoStreamInfo(
    int Index,
    int TypeIndex,
    string Codec,
    int Width,
    int Height,
    double? FrameRate,
    string PixelFormat,
    long? BitRate,
    bool IsAttachedPicture,
    bool IsDefault,
    long? FrameCount,
    long? PacketCount,
    TimeSpan? Duration,
    int RotationDegrees = 0)
{
    public bool SwapsDisplayDimensions => Math.Abs(RotationDegrees) % 180 == 90;
    public int DisplayWidth => SwapsDisplayDimensions ? Height : Width;
    public int DisplayHeight => SwapsDisplayDimensions ? Width : Height;
    public bool HasMotionEvidence => FrameCount is > 1 || PacketCount is > 1;
}

public sealed record AudioStreamInfo(
    int Index,
    int TypeIndex,
    string Codec,
    int? Channels,
    int? SampleRate,
    long? BitRate,
    string? Language);

public sealed record SubtitleStreamInfo(int Index, string Codec, string? Language, string? Title);

public sealed record MediaInfo(
    string FilePath,
    string ContainerFormat,
    TimeSpan Duration,
    long? TotalBitRate,
    long FileSize,
    IReadOnlyList<VideoStreamInfo> VideoStreams,
    IReadOnlyList<AudioStreamInfo> AudioStreams,
    IReadOnlyList<SubtitleStreamInfo> SubtitleStreams,
    int StreamCount,
    int ChapterCount,
    string ProbeJson)
{
    public VideoStreamInfo? PrimaryVideo => VideoStreams
        .Where(stream => !stream.IsAttachedPicture && stream.Width > 0 && stream.Height > 0 && !string.IsNullOrWhiteSpace(stream.Codec))
        .OrderByDescending(stream => stream.HasMotionEvidence)
        .ThenByDescending(stream => stream.IsDefault)
        .ThenBy(stream => stream.TypeIndex)
        .FirstOrDefault();

    public AudioStreamInfo? PrimaryAudio => AudioStreams.OrderBy(stream => stream.TypeIndex).FirstOrDefault();
    public bool HasVideo => PrimaryVideo is not null;
    public string VideoCodec => PrimaryVideo?.Codec ?? string.Empty;
    public int Width => PrimaryVideo?.DisplayWidth ?? 0;
    public int Height => PrimaryVideo?.DisplayHeight ?? 0;
    public double? FrameRate => PrimaryVideo?.FrameRate;
    public string PixelFormat => PrimaryVideo?.PixelFormat ?? string.Empty;
    public long? VideoBitRate => PrimaryVideo?.BitRate;
}
