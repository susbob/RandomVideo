using VideoCompressor.Core;

namespace VideoCompressor.Core.Tests;

public sealed class DiscordEncodingPlannerTests
{
    private readonly DiscordEncodingPlanner _planner = new();

    [Fact]
    public void UsesDecimalMegabytesAndNamedSafetyMargin()
    {
        Assert.Equal(10_000_000, DiscordEncodingPlanner.CalculateHardLimitBytes(10));
        Assert.Equal(9_400_000, DiscordEncodingPlanner.CalculateEffectiveTargetBytes(10));
        Assert.Equal(0.94m, DiscordEncodingDefaults.TargetSafetyFactor);
    }

    [Fact]
    public void CalculatesTotalAudioOverheadAndVideoBudgets()
    {
        var total = DiscordEncodingPlanner.CalculateTotalBudgetBitsPerSecond(9_400_000, TimeSpan.FromSeconds(100));
        var overhead = DiscordEncodingPlanner.CalculateOverheadReserve(total);
        var audio = DiscordEncodingPlanner.SelectAudioBitRate(total, true, 2);

        Assert.Equal(752_000, total);
        Assert.Equal(16_000, overhead);
        Assert.Equal(80_000, audio);
        var plan = _planner.CreatePlan(TestMedia.Create(duration: TimeSpan.FromSeconds(100)), DiscordUploadTargetCatalog.Free);
        Assert.Equal(total - audio - overhead, plan.VideoBitRate);
    }

    [Theory]
    [InlineData(249999, 48000)]
    [InlineData(250000, 64000)]
    [InlineData(450000, 80000)]
    [InlineData(900000, 96000)]
    [InlineData(1800000, 128000)]
    public void SelectsStereoAudioLadder(long totalBudget, int expected) =>
        Assert.Equal(expected, DiscordEncodingPlanner.SelectAudioBitRate(totalBudget, true, 2));

    [Fact]
    public void AudioReservationIsZeroWithoutAudioAndLowerForMono()
    {
        Assert.Equal(0, DiscordEncodingPlanner.SelectAudioBitRate(1_000_000, false, null));
        Assert.True(DiscordEncodingPlanner.SelectAudioBitRate(1_000_000, true, 1)
            < DiscordEncodingPlanner.SelectAudioBitRate(1_000_000, true, 2));
    }

    [Fact]
    public void SelectsResolutionFromBitrateAndKeepsDimensionsEven()
    {
        var plan = _planner.CreatePlan(
            TestMedia.Create(duration: TimeSpan.FromMinutes(4), width: 1920, height: 1080, frameRate: 60),
            DiscordUploadTargetCatalog.Free);

        Assert.True(plan.OutputWidth < 1920);
        Assert.True(plan.OutputHeight < 1080);
        Assert.Equal(0, plan.OutputWidth % 2);
        Assert.Equal(0, plan.OutputHeight % 2);
        Assert.Equal(30, plan.OutputFrameRate);
        Assert.True(plan.Category is CompressionCategory.BalancedDownscale or CompressionCategory.AggressiveDownscale);
    }

    [Fact]
    public void PreservesResolutionAndLowFrameRateWhenBudgetAllows()
    {
        var plan = _planner.CreatePlan(
            TestMedia.Create(duration: TimeSpan.FromSeconds(30), width: 1280, height: 720, frameRate: 24, fileSize: 60_000_000),
            DiscordUploadTargetCatalog.NitroBasic);

        Assert.Equal(1280, plan.OutputWidth);
        Assert.Equal(720, plan.OutputHeight);
        Assert.Equal(24, plan.OutputFrameRate);
        Assert.Equal(CompressionCategory.PreserveResolution, plan.Category);
    }

    [Fact]
    public void ScalesPortraitAndSquareWithoutLandscapeForcingOrUpscaling()
    {
        var portrait = _planner.CreatePlan(
            TestMedia.Create(duration: TimeSpan.FromMinutes(10), width: 1080, height: 1920),
            DiscordUploadTargetCatalog.Free);
        var square = _planner.CreatePlan(
            TestMedia.Create(duration: TimeSpan.FromMinutes(10), width: 1080, height: 1080),
            DiscordUploadTargetCatalog.Free);

        Assert.True(portrait.OutputHeight > portrait.OutputWidth);
        Assert.True(portrait.OutputWidth <= 1080 && portrait.OutputHeight <= 1920);
        Assert.InRange(Math.Abs(portrait.OutputHeight - portrait.OutputWidth * 16 / 9d), 0, 2);
        Assert.Equal(square.OutputWidth, square.OutputHeight);
        Assert.True(square.OutputWidth <= 1080);
        Assert.Equal(0, portrait.OutputWidth % 2);
        Assert.Equal(0, portrait.OutputHeight % 2);
    }

    [Fact]
    public void DetectsAlreadyFitsOnlyForCompatibleRealVideo()
    {
        var compatible = TestMedia.Create(fileSize: 9_000_000);
        var incompatibleAudio = compatible with
        {
            AudioStreams = [new AudioStreamInfo(1, 0, "opus", 2, 48_000, null, null)]
        };

        Assert.Equal(CompressionCategory.AlreadyFits, _planner.CreatePlan(compatible, DiscordUploadTargetCatalog.Free).Category);
        Assert.NotEqual(CompressionCategory.AlreadyFits, _planner.CreatePlan(incompatibleAudio, DiscordUploadTargetCatalog.Free).Category);
    }

    [Fact]
    public void VeryLongVideoRecommendsSplittingWithSegmentEstimate()
    {
        var plan = _planner.CreatePlan(
            TestMedia.Create(duration: TimeSpan.FromHours(8), width: 3840, height: 2160, frameRate: 60),
            DiscordUploadTargetCatalog.Free);

        Assert.Equal(CompressionCategory.SplitRecommended, plan.Category);
        Assert.True(plan.SplittingRecommended);
        Assert.True(plan.EstimatedSegmentCount >= 2);
        Assert.True(plan.EstimatedSegmentDuration < plan.SourceDuration);
    }

    [Fact]
    public void SizeCorrectionUsesActualRatioAndSafetyReduction()
    {
        var corrected = DiscordEncodingPlanner.CalculateCorrectedVideoBitRate(1_000_000, 9_400_000, 10_000_000);
        Assert.Equal(911_800, corrected);
        Assert.Equal(DiscordEncodingDefaults.MinimumVideoBitRate,
            DiscordEncodingPlanner.CalculateCorrectedVideoBitRate(DiscordEncodingDefaults.MinimumVideoBitRate, 9_400_000, 10_000_000));
        Assert.Throws<ArgumentOutOfRangeException>(() => DiscordEncodingPlanner.CalculateCorrectedVideoBitRate(0, 1, 1));
    }

    [Fact]
    public void RotatedPortraitUsesDisplayDimensionsWithoutUpscaling()
    {
        var media = TestMedia.Create(width: 1920, height: 1080, fileSize: 100_000_000) with
        {
            VideoStreams = [TestMedia.Create(width: 1920, height: 1080).PrimaryVideo! with { RotationDegrees = 90 }]
        };

        var plan = _planner.CreatePlan(media, DiscordUploadTargetCatalog.NitroBasic);

        Assert.Equal(1080, plan.SourceWidth);
        Assert.Equal(1920, plan.SourceHeight);
        Assert.True(plan.OutputWidth <= 1080);
        Assert.True(plan.OutputHeight <= 1920);
        Assert.True(plan.OutputHeight > plan.OutputWidth);
    }

    [Fact]
    public void InvalidDurationAndLimitsFailWithoutDivisionOrOverflow()
    {
        Assert.Throws<InvalidDataException>(() => _planner.CreatePlan(TestMedia.Create(duration: TimeSpan.Zero), DiscordUploadTargetCatalog.Free));
        Assert.Throws<ArgumentOutOfRangeException>(() => DiscordEncodingPlanner.CalculateHardLimitBytes(0));
        Assert.Throws<ArgumentOutOfRangeException>(() => DiscordEncodingPlanner.CalculateHardLimitBytes(DiscordEncodingDefaults.MaximumUploadLimitMb + 1));
        Assert.Equal(10_000_000_000L, DiscordEncodingPlanner.CalculateHardLimitBytes(10_000));
        Assert.True(DiscordEncodingPlanner.CalculateTotalBudgetBitsPerSecond(long.MaxValue, TimeSpan.FromTicks(1)) > 0);
    }
}
