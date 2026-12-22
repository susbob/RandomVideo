using VideoCompressor.Core;

namespace VideoCompressor.Core.Tests;

public sealed class TemporaryArtifactCleanerTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "VideoCompressorCleanupTests", Guid.NewGuid().ToString("N"));

    public TemporaryArtifactCleanerTests() => Directory.CreateDirectory(_directory);

    [Fact]
    public void CleansOnlyApplicationOwnedArtifactsAndPreservesMedia()
    {
        var cleaner = new TemporaryArtifactCleaner();
        var temporary = Path.Combine(_directory, "clip.compression-in-progress.mp4");
        var passLog = Path.Combine(_directory, ".ffmpeg2pass-job.log.mbtree");
        var source = Path.Combine(_directory, "source.mp4");
        var output = Path.Combine(_directory, "source-discord.mp4");
        foreach (var path in new[] { temporary, passLog, source, output })
        {
            File.WriteAllBytes(path, [1]);
            File.SetLastWriteTimeUtc(path, DateTime.UtcNow.AddDays(-2));
        }

        var deleted = cleaner.CleanupStaleArtifacts(_directory, DateTime.UtcNow.AddDays(-1));

        Assert.Equal(2, deleted);
        Assert.False(File.Exists(temporary));
        Assert.False(File.Exists(passLog));
        Assert.True(File.Exists(source));
        Assert.True(File.Exists(output));
    }

    public void Dispose() => Directory.Delete(_directory, recursive: true);
}
