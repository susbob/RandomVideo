using VideoCompressor.Core;

namespace VideoCompressor.Core.Tests;

internal static class TestMedia
{
    public static MediaInfo Create(
        TimeSpan? duration = null,
        int width = 1920,
        int height = 1080,
        double frameRate = 30,
        bool withAudio = true,
        long fileSize = 20_000_000,
        string container = "mov,mp4,m4a,3gp,3g2,mj2",
        string videoCodec = "h264",
        string pixelFormat = "yuv420p",
        int audioChannels = 2) =>
        new(
            "file.mp4",
            container,
            duration ?? TimeSpan.FromMinutes(2),
            null,
            fileSize,
            [new VideoStreamInfo(0, 0, videoCodec, width, height, frameRate, pixelFormat, 5_000_000, false, true, 3600, 3600, duration ?? TimeSpan.FromMinutes(2))],
            withAudio ? [new AudioStreamInfo(1, 0, "aac", audioChannels, 48_000, 128_000, null)] : [],
            [],
            withAudio ? 2 : 1,
            0,
            "{}");
}
