using Microsoft.Extensions.Logging.Abstractions;
using VideoCompressor.Core;
using VideoCompressor.Infrastructure;

namespace VideoCompressor.Core.Tests;

public sealed class SettingsTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "VideoCompressorSettingsTests", Guid.NewGuid().ToString("N"));

    [Fact]
    public async Task InvalidJsonFallsBackToDefaults()
    {
        Directory.CreateDirectory(_directory);
        var path = Path.Combine(_directory, "settings.json");
        await File.WriteAllTextAsync(path, "{ definitely invalid json");
        var store = new JsonSettingsStore(NullLogger<JsonSettingsStore>.Instance, path);

        var settings = await store.LoadAsync();

        Assert.Equal(DiscordUploadTargetCatalog.Free.Id, settings.LastUploadTargetId);
        Assert.False(settings.RecompressAlreadyCompatible);
    }

    [Fact]
    public async Task SettingsRoundTripAsJson()
    {
        var path = Path.Combine(_directory, "nested", "settings.json");
        var store = new JsonSettingsStore(NullLogger<JsonSettingsStore>.Instance, path);
        var expected = new AppSettings
        {
            LastUploadTargetId = "custom",
            CustomUploadLimitMb = 23.5m,
            RecompressAlreadyCompatible = true,
            CustomFFmpegDirectory = @"C:\FFmpeg Tools"
        };

        await store.SaveAsync(expected);
        var actual = await store.LoadAsync();

        Assert.Equal("custom", actual.LastUploadTargetId);
        Assert.Equal(23.5m, actual.CustomUploadLimitMb);
        Assert.True(actual.RecompressAlreadyCompatible);
        Assert.Equal(@"C:\FFmpeg Tools", actual.CustomFFmpegDirectory);
    }

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }
}
