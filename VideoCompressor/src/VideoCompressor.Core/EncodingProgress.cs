namespace VideoCompressor.Core;

public sealed record EncodingProgress(
    TimeSpan EncodedTime,
    double Percentage,
    double? Speed,
    TimeSpan? EstimatedRemaining,
    TimeSpan Elapsed,
    long? OutputBytes,
    string Status);

public static class ProgressCalculator
{
    public static double CalculatePercentage(TimeSpan encoded, TimeSpan duration)
    {
        if (duration <= TimeSpan.Zero || encoded <= TimeSpan.Zero || !double.IsFinite(duration.TotalMilliseconds))
        {
            return 0;
        }

        return ClampPercentage(encoded.TotalMilliseconds / duration.TotalMilliseconds * 100);
    }

    public static double ClampPercentage(double percentage) => double.IsFinite(percentage) ? Math.Clamp(percentage, 0, 100) : 0;

    public static TimeSpan? CalculateEta(TimeSpan encoded, TimeSpan duration, double? speed)
    {
        if (speed is null or <= 0 || !double.IsFinite(speed.Value) || encoded <= TimeSpan.Zero || duration <= encoded)
        {
            return duration <= encoded && duration > TimeSpan.Zero ? TimeSpan.Zero : null;
        }

        return TimeSpan.FromSeconds((duration - encoded).TotalSeconds / speed.Value);
    }
}
