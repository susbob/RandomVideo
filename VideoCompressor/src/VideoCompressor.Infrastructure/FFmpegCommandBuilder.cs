using System.Globalization;
using VideoCompressor.Core;

namespace VideoCompressor.Infrastructure;

public sealed class FFmpegCommandBuilder
{
    public IReadOnlyList<string> BuildFirstPassArguments(
        string inputPath,
        DiscordEncodingPlan plan,
        int videoBitRate,
        string passLogPrefix)
    {
        var arguments = CreateCommonPrefix(inputPath);
        arguments.AddRange(["-map", plan.VideoMapSpecifier]);
        AddVideoFilters(arguments, plan);
        arguments.AddRange([
            "-c:v", "libx264",
            "-preset", DiscordEncodingDefaults.X264Preset,
            "-b:v", videoBitRate.ToString(CultureInfo.InvariantCulture),
            "-pix_fmt", "yuv420p",
            "-pass", "1",
            "-passlogfile", passLogPrefix,
            "-an",
            "-f", "null",
            NullDevice
        ]);
        ValidateDiscordArguments(arguments, expectAudioMap: false);
        return arguments;
    }

    public IReadOnlyList<string> BuildSecondPassArguments(
        string inputPath,
        string outputPath,
        DiscordEncodingPlan plan,
        int videoBitRate,
        string passLogPrefix)
    {
        var arguments = CreateCommonPrefix(inputPath);
        arguments.AddRange(["-map", plan.VideoMapSpecifier, "-map", plan.AudioMapSpecifier]);
        AddVideoFilters(arguments, plan);
        arguments.AddRange([
            "-c:v", "libx264",
            "-preset", DiscordEncodingDefaults.X264Preset,
            "-b:v", videoBitRate.ToString(CultureInfo.InvariantCulture),
            "-pass", "2",
            "-passlogfile", passLogPrefix
        ]);
        if (plan.SourceHasAudio)
        {
            arguments.AddRange([
                "-c:a", "aac",
                "-b:a", plan.AudioBitRate.ToString(CultureInfo.InvariantCulture),
                "-ac", plan.SourceAudioChannels == 1 ? "1" : "2"
            ]);
        }

        arguments.AddRange([
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-map_metadata", "-1",
            "-map_chapters", "-1",
            outputPath
        ]);
        ValidateDiscordArguments(arguments, expectAudioMap: true);
        return arguments;
    }

    public static void ValidateDiscordArguments(IReadOnlyList<string> arguments, bool expectAudioMap)
    {
        if (arguments.Any(argument => argument.Equals("-vn", StringComparison.OrdinalIgnoreCase)))
        {
            throw new InvalidOperationException("Discord video commands must never contain -vn.");
        }

        var mapIndexes = Enumerable.Range(0, arguments.Count)
            .Where(index => arguments[index] == "-map" && index + 1 < arguments.Count)
            .ToArray();
        if (mapIndexes.Length == 0 || !arguments[mapIndexes[0] + 1].StartsWith("0:v:", StringComparison.Ordinal))
        {
            throw new InvalidOperationException("The mandatory video stream must be mapped first.");
        }

        if (expectAudioMap && !mapIndexes.Any(index => arguments[index + 1].StartsWith("0:a:", StringComparison.Ordinal)
            && arguments[index + 1].EndsWith("?", StringComparison.Ordinal)))
        {
            throw new InvalidOperationException("The optional first audio stream mapping is missing.");
        }

        if (arguments.Contains("-c:v") && !HasPair(arguments, "-c:v", "libx264"))
        {
            throw new InvalidOperationException("Discord video must be encoded with libx264.");
        }
    }

    public static string NullDevice => OperatingSystem.IsWindows() ? "NUL" : "/dev/null";

    private static List<string> CreateCommonPrefix(string inputPath) =>
    [
        "-y", "-hide_banner", "-nostdin",
        "-progress", "pipe:1", "-nostats",
        "-i", inputPath
    ];

    private static void AddVideoFilters(List<string> arguments, DiscordEncodingPlan plan)
    {
        var filters = new List<string>();
        if (plan.OutputWidth != DiscordEncodingPlanner.MakeEven(plan.SourceWidth)
            || plan.OutputHeight != DiscordEncodingPlanner.MakeEven(plan.SourceHeight))
        {
            filters.Add($"scale={plan.OutputWidth}:{plan.OutputHeight}");
        }

        if (Math.Abs(plan.OutputFrameRate - plan.SourceFrameRate) > 0.01)
        {
            filters.Add($"fps={plan.OutputFrameRate.ToString("0.###", CultureInfo.InvariantCulture)}");
        }

        if (filters.Count > 0)
        {
            arguments.AddRange(["-vf", string.Join(',', filters)]);
        }
    }

    private static bool HasPair(IReadOnlyList<string> arguments, string option, string value)
    {
        for (var index = 0; index < arguments.Count - 1; index++)
        {
            if (arguments[index] == option && arguments[index + 1] == value)
            {
                return true;
            }
        }

        return false;
    }
}
