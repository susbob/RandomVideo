using System.Diagnostics;

namespace VideoCompressor.Infrastructure;

public sealed class FFmpegVersionReader
{
    public async Task<string> ReadAsync(string ffmpegPath, CancellationToken cancellationToken = default)
    {
        var info = new ProcessStartInfo
        {
            FileName = ffmpegPath,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        info.ArgumentList.Add("-version");
        using var process = new Process { StartInfo = info };
        if (!process.Start())
        {
            return "unknown";
        }

        using var registration = cancellationToken.Register(() => ProcessUtilities.KillTree(process));
        var firstLine = await process.StandardOutput.ReadLineAsync(cancellationToken).ConfigureAwait(false);
        await process.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
        return string.IsNullOrWhiteSpace(firstLine) ? "unknown" : firstLine.Trim();
    }
}
