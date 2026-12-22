using VideoCompressor.Core;

namespace VideoCompressor.Infrastructure;

public sealed class FFmpegLocator : IFFmpegLocator
{
    private readonly string _applicationDirectory;

    public FFmpegLocator(string? applicationDirectory = null)
    {
        _applicationDirectory = Path.GetFullPath(applicationDirectory ?? AppContext.BaseDirectory);
    }

    public FFmpegLocation? Locate(string? customDirectory = null)
    {
        foreach (var directory in BuildSearchDirectories(customDirectory))
        {
            var ffmpeg = Path.Combine(directory, "ffmpeg.exe");
            var ffprobe = Path.Combine(directory, "ffprobe.exe");
            if (File.Exists(ffmpeg) && File.Exists(ffprobe))
            {
                return new FFmpegLocation(ffmpeg, ffprobe, directory);
            }
        }

        return null;
    }

    private IEnumerable<string> BuildSearchDirectories(string? customDirectory)
    {
        var yielded = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var current = new DirectoryInfo(_applicationDirectory);
        while (current is not null)
        {
            var tools = Path.Combine(current.FullName, "tools", "ffmpeg");
            if (yielded.Add(tools))
            {
                yield return tools;
            }

            current = current.Parent;
        }

        if (yielded.Add(_applicationDirectory))
        {
            yield return _applicationDirectory;
        }

        var pathEntries = (Environment.GetEnvironmentVariable("PATH") ?? string.Empty)
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        foreach (var entry in pathEntries)
        {
            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(entry.Trim('"'));
            }
            catch
            {
                continue;
            }

            if (yielded.Add(fullPath))
            {
                yield return fullPath;
            }
        }

        if (!string.IsNullOrWhiteSpace(customDirectory))
        {
            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(customDirectory);
            }
            catch
            {
                yield break;
            }

            if (yielded.Add(fullPath))
            {
                yield return fullPath;
            }
        }
    }
}
