namespace VideoCompressor.Core;

/// <summary>
/// Deletes only artifacts created with Video Compressor's private naming conventions.
/// Completed outputs and source media are intentionally outside this service's scope.
/// </summary>
public sealed class TemporaryArtifactCleaner
{
    private static readonly string[] StalePatterns =
    [
        "*.compression-in-progress*.mp4",
        ".ffmpeg2pass-*",
        ".videocompressor-write-test-*.tmp"
    ];

    public void DeleteTemporaryOutput(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)
            || !Path.GetFileName(path).Contains(".compression-in-progress", StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        TryDelete(path);
    }

    public void DeletePassLogs(string? prefix)
    {
        if (string.IsNullOrWhiteSpace(prefix))
        {
            return;
        }

        var directory = Path.GetDirectoryName(prefix);
        var filePrefix = Path.GetFileName(prefix);
        if (string.IsNullOrWhiteSpace(directory)
            || string.IsNullOrWhiteSpace(filePrefix)
            || !filePrefix.StartsWith(".ffmpeg2pass-", StringComparison.OrdinalIgnoreCase)
            || !Directory.Exists(directory))
        {
            return;
        }

        try
        {
            foreach (var path in Directory.EnumerateFiles(directory, filePrefix + "*", SearchOption.TopDirectoryOnly))
            {
                TryDelete(path);
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
        }
    }

    public int CleanupStaleArtifacts(string? directory, DateTime olderThanUtc)
    {
        if (string.IsNullOrWhiteSpace(directory) || !Directory.Exists(directory))
        {
            return 0;
        }

        var deleted = 0;
        try
        {
            foreach (var pattern in StalePatterns)
            {
                foreach (var path in Directory.EnumerateFiles(directory, pattern, SearchOption.TopDirectoryOnly))
                {
                    try
                    {
                        if (File.GetLastWriteTimeUtc(path) < olderThanUtc && TryDelete(path))
                        {
                            deleted++;
                        }
                    }
                    catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                    {
                    }
                }
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
        }

        return deleted;
    }

    private static bool TryDelete(string path)
    {
        try
        {
            if (!File.Exists(path))
            {
                return false;
            }

            File.Delete(path);
            return true;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
