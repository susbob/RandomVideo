using VideoCompressor.Core;

namespace VideoCompressor.Core.Tests;

public sealed class OutputNamingTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "VideoCompressorTests", Guid.NewGuid().ToString("N"));

    public OutputNamingTests() => Directory.CreateDirectory(_directory);

    [Fact]
    public void GeneratesDiscordNameWithRequestedExtension()
    {
        var result = OutputNamingPolicy.GetAvailableOutputPath(Path.Combine(_directory, "Film d'été's cut.mp4"), _directory, ".mkv");
        Assert.Equal(Path.Combine(_directory, "Film d'été's cut-discord.mkv"), result);
    }

    [Fact]
    public void AddsNumericSuffixWhenNamesCollide()
    {
        File.WriteAllText(Path.Combine(_directory, "Movie-discord.mkv"), "occupied");
        File.WriteAllText(Path.Combine(_directory, "Movie-discord-2.mkv"), "occupied");

        var result = OutputNamingPolicy.GetAvailableOutputPath(Path.Combine(_directory, "Movie.mp4"), _directory, "mkv");

        Assert.Equal(Path.Combine(_directory, "Movie-discord-3.mkv"), result);
    }

    [Fact]
    public void RejectsSourceAndOutputEquality()
    {
        var source = Path.Combine(_directory, "same.mp4");
        Assert.Throws<InvalidOperationException>(() => OutputNamingPolicy.EnsureSourceAndOutputDiffer(source, source.ToUpperInvariant()));
    }

    public void Dispose() => Directory.Delete(_directory, recursive: true);
}
