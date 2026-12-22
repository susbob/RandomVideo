using System.Globalization;
using System.Text.Json;
using VideoCompressor.Core;

namespace VideoCompressor.Infrastructure;

public static class FFprobeJsonParser
{
    public static MediaInfo Parse(string json, string filePath)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        var streams = root.TryGetProperty("streams", out var streamsElement) && streamsElement.ValueKind == JsonValueKind.Array
            ? streamsElement.EnumerateArray().ToArray()
            : [];
        var videoTypeIndex = 0;
        var audioTypeIndex = 0;
        var videos = new List<VideoStreamInfo>();
        var audio = new List<AudioStreamInfo>();
        var subtitles = new List<SubtitleStreamInfo>();
        foreach (var stream in streams)
        {
            switch (GetString(stream, "codec_type"))
            {
                case "video":
                    var streamDuration = ParseDuration(stream);
                    videos.Add(new VideoStreamInfo(
                        GetInt(stream, "index") ?? 0,
                        videoTypeIndex++,
                        GetString(stream, "codec_name") ?? "unknown",
                        GetInt(stream, "width") ?? 0,
                        GetInt(stream, "height") ?? 0,
                        ParseEffectiveFrameRate(stream, streamDuration),
                        GetString(stream, "pix_fmt") ?? string.Empty,
                        GetLong(stream, "bit_rate"),
                        GetDisposition(stream, "attached_pic"),
                        GetDisposition(stream, "default"),
                        GetLong(stream, "nb_frames"),
                        GetLong(stream, "nb_read_packets"),
                        streamDuration,
                        GetRotation(stream)));
                    break;
                case "audio":
                    audio.Add(new AudioStreamInfo(
                        GetInt(stream, "index") ?? 0,
                        audioTypeIndex++,
                        GetString(stream, "codec_name") ?? "unknown",
                        GetInt(stream, "channels"),
                        GetInt(stream, "sample_rate"),
                        GetLong(stream, "bit_rate"),
                        GetTag(stream, "language")));
                    break;
                case "subtitle":
                    subtitles.Add(new SubtitleStreamInfo(
                        GetInt(stream, "index") ?? 0,
                        GetString(stream, "codec_name") ?? "unknown",
                        GetTag(stream, "language"),
                        GetTag(stream, "title")));
                    break;
            }
        }

        var format = root.TryGetProperty("format", out var formatElement) ? formatElement : default;
        var primaryVideo = videos
            .Where(stream => !stream.IsAttachedPicture && stream.Width > 0 && stream.Height > 0)
            .OrderByDescending(stream => stream.IsDefault)
            .ThenBy(stream => stream.TypeIndex)
            .FirstOrDefault();
        var fallbackStreamDuration = streams.Select(ParseDuration)
            .FirstOrDefault(value => value.HasValue && value.Value > TimeSpan.Zero);
        var duration = ParseDouble(GetString(format, "duration"))
            ?? primaryVideo?.Duration?.TotalSeconds
            ?? fallbackStreamDuration?.TotalSeconds
            ?? 0;
        var size = GetLong(format, "size") ?? (File.Exists(filePath) ? new FileInfo(filePath).Length : 0);
        var chapterCount = root.TryGetProperty("chapters", out var chapters) && chapters.ValueKind == JsonValueKind.Array
            ? chapters.GetArrayLength()
            : 0;

        return new MediaInfo(
            Path.GetFullPath(filePath),
            GetString(format, "format_name") ?? "unknown",
            TimeSpan.FromSeconds(Math.Max(0, duration)),
            GetLong(format, "bit_rate"),
            size,
            videos,
            audio,
            subtitles,
            streams.Length,
            chapterCount,
            json);
    }

    private static TimeSpan? ParseDuration(JsonElement stream) => ParseDouble(GetString(stream, "duration")) is { } seconds
        ? TimeSpan.FromSeconds(Math.Max(0, seconds))
        : null;

    private static double? ParseEffectiveFrameRate(JsonElement stream, TimeSpan? duration)
    {
        var parsed = ParseFrameRate(GetString(stream, "avg_frame_rate"))
            ?? ParseFrameRate(GetString(stream, "r_frame_rate"));
        if (parsed is > 0)
        {
            return parsed;
        }

        var frames = GetLong(stream, "nb_frames");
        return frames is > 0 && duration.HasValue && duration.Value > TimeSpan.Zero
            ? frames.Value / duration.Value.TotalSeconds
            : null;
    }

    private static int GetRotation(JsonElement stream)
    {
        var rotation = stream.ValueKind == JsonValueKind.Object
            && stream.TryGetProperty("side_data_list", out var sideData)
            && sideData.ValueKind == JsonValueKind.Array
            ? sideData.EnumerateArray().Select(item => GetInt(item, "rotation")).FirstOrDefault(value => value is not null)
            : null;
        rotation ??= int.TryParse(GetTag(stream, "rotate"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var tagRotation)
            ? tagRotation
            : null;
        if (rotation is null)
        {
            return 0;
        }

        var normalized = rotation.Value % 360;
        return normalized < 0 ? normalized + 360 : normalized;
    }

    private static bool GetDisposition(JsonElement stream, string name) =>
        stream.ValueKind == JsonValueKind.Object
        && stream.TryGetProperty("disposition", out var disposition)
        && GetInt(disposition, name) is > 0;

    private static string? GetString(JsonElement element, string property)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(property, out var value))
        {
            return null;
        }

        return value.ValueKind switch
        {
            JsonValueKind.String => value.GetString(),
            JsonValueKind.Number => value.GetRawText(),
            _ => null
        };
    }

    private static int? GetInt(JsonElement element, string property) =>
        int.TryParse(GetString(element, property), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) ? value : null;

    private static long? GetLong(JsonElement element, string property) =>
        long.TryParse(GetString(element, property), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) ? value : null;

    private static string? GetTag(JsonElement stream, string name) =>
        stream.ValueKind == JsonValueKind.Object && stream.TryGetProperty("tags", out var tags) ? GetString(tags, name) : null;

    private static double? ParseDouble(string? value) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var result) && double.IsFinite(result)
            ? result
            : null;

    private static double? ParseFrameRate(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var parts = value.Split('/');
        if (parts.Length == 2 && ParseDouble(parts[0]) is { } numerator && ParseDouble(parts[1]) is > 0 and { } denominator)
        {
            return numerator / denominator;
        }

        return ParseDouble(value);
    }
}
