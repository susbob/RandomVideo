using System.Globalization;
using VideoCompressor.Core;

namespace VideoCompressor.Cli;

internal sealed record CliOptions(string Input, decimal LimitMb, string OutputDirectory, string? FFmpegDirectory)
{
    public const string Usage = "Usage: VideoCompressor.Cli.exe --input <file> --limit-mb <decimal MB> --output-dir <dir> [--ffmpeg <dir>]";

    public static CliOptions Parse(string[] args)
    {
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        for (var index = 0; index < args.Length; index += 2)
        {
            var name = args[index];
            if (name is not ("--input" or "--limit-mb" or "--output-dir" or "--ffmpeg") ||
                index + 1 >= args.Length || string.IsNullOrWhiteSpace(args[index + 1]) ||
                args[index + 1].StartsWith("--", StringComparison.Ordinal) ||
                !values.TryAdd(name, args[index + 1]))
            {
                throw new ArgumentException("Unknown, duplicate, or incomplete argument.");
            }
        }

        if (!values.TryGetValue("--input", out var input) ||
            !values.TryGetValue("--output-dir", out var output) ||
            !values.TryGetValue("--limit-mb", out var limitText) ||
            !decimal.TryParse(limitText, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var limit) ||
            limit < 0.000001m || limit > DiscordEncodingDefaults.MaximumUploadLimitMb)
        {
            throw new ArgumentException("Supply input, output directory, and a decimal limit from 0.000001 to 10000 MB (use a dot).");
        }

        return new CliOptions(Path.GetFullPath(input), limit, Path.GetFullPath(output),
            values.TryGetValue("--ffmpeg", out var ffmpeg) ? Path.GetFullPath(ffmpeg) : null);
    }
}
