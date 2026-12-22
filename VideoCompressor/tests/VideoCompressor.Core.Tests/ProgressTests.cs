using VideoCompressor.Core;
using VideoCompressor.Infrastructure;

namespace VideoCompressor.Core.Tests;

public sealed class ProgressTests
{
    [Fact]
    public void CalculatesPercentageAndClampsIt()
    {
        Assert.Equal(25, ProgressCalculator.CalculatePercentage(TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(20)));
        Assert.Equal(100, ProgressCalculator.CalculatePercentage(TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(20)));
        Assert.Equal(0, ProgressCalculator.CalculatePercentage(TimeSpan.FromSeconds(5), TimeSpan.Zero));
        Assert.Equal(0, ProgressCalculator.ClampPercentage(double.NaN));
        Assert.Equal(0, ProgressCalculator.ClampPercentage(double.NegativeInfinity));
        Assert.Equal(0, ProgressCalculator.ClampPercentage(double.PositiveInfinity));
        Assert.Equal(0, ProgressCalculator.ClampPercentage(-1));
    }

    [Fact]
    public void CalculatesEtaUsingEncodingSpeed()
    {
        var eta = ProgressCalculator.CalculateEta(TimeSpan.FromSeconds(20), TimeSpan.FromSeconds(100), 2);
        Assert.Equal(TimeSpan.FromSeconds(40), eta);
        Assert.Null(ProgressCalculator.CalculateEta(TimeSpan.FromSeconds(20), TimeSpan.FromSeconds(100), null));
    }

    [Fact]
    public void ParsesProgressKeyValueBatch()
    {
        var parser = new FFmpegProgressParser(TimeSpan.FromSeconds(10), () => TimeSpan.FromSeconds(3));

        Assert.Null(parser.ParseLine("out_time_us=2500000"));
        Assert.Null(parser.ParseLine("speed=1.25x"));
        Assert.Null(parser.ParseLine("total_size=12345"));
        var result = parser.ParseLine("progress=continue");

        Assert.NotNull(result);
        Assert.Equal(TimeSpan.FromSeconds(2.5), result.EncodedTime);
        Assert.Equal(25, result.Percentage);
        Assert.Equal(1.25, result.Speed);
        Assert.Equal(TimeSpan.FromSeconds(6), result.EstimatedRemaining);
        Assert.Equal(12345, result.OutputBytes);
    }
}
