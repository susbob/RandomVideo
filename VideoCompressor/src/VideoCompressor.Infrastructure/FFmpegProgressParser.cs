using System.Globalization;
using VideoCompressor.Core;

namespace VideoCompressor.Infrastructure;

public sealed class FFmpegProgressParser
{
    private readonly TimeSpan _duration;
    private readonly Func<TimeSpan> _elapsed;
    private readonly Dictionary<string, string> _values = new(StringComparer.OrdinalIgnoreCase);

    public FFmpegProgressParser(TimeSpan duration, Func<TimeSpan>? elapsed = null)
    {
        _duration = duration;
        _elapsed = elapsed ?? (() => TimeSpan.Zero);
    }

    public EncodingProgress? ParseLine(string line)
    {
        var separator = line.IndexOf('=');
        if (separator <= 0)
        {
            return null;
        }

        var key = line[..separator].Trim();
        var value = line[(separator + 1)..].Trim();
        _values[key] = value;
        if (!key.Equals("progress", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var encoded = ParseEncodedTime();
        var speed = ParseSpeed(_values.GetValueOrDefault("speed"));
        long? bytes = long.TryParse(_values.GetValueOrDefault("total_size"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var size)
            ? size
            : null;
        var status = value.Equals("end", StringComparison.OrdinalIgnoreCase) ? "Finishing" : "Encoding";
        var result = new EncodingProgress(
            encoded,
            ProgressCalculator.CalculatePercentage(encoded, _duration),
            speed,
            ProgressCalculator.CalculateEta(encoded, _duration, speed),
            _elapsed(),
            bytes,
            status);
        _values.Clear();
        return result;
    }

    private TimeSpan ParseEncodedTime()
    {
        var microsecondsText = _values.GetValueOrDefault("out_time_us") ?? _values.GetValueOrDefault("out_time_ms");
        if (long.TryParse(microsecondsText, NumberStyles.Integer, CultureInfo.InvariantCulture, out var microseconds))
        {
            return TimeSpan.FromTicks(Math.Max(0, microseconds) * 10);
        }

        return TimeSpan.TryParse(_values.GetValueOrDefault("out_time"), CultureInfo.InvariantCulture, out var time)
            ? time
            : TimeSpan.Zero;
    }

    private static double? ParseSpeed(string? text)
    {
        text = text?.Trim().TrimEnd('x');
        return double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var speed) && speed > 0
            ? speed
            : null;
    }
}
