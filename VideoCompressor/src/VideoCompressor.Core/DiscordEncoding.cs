using System.Globalization;

namespace VideoCompressor.Core;

public sealed record DiscordUploadTarget(string Id, string Name, decimal LimitMb, bool IsCustom = false)
{
    public override string ToString() => $"{Name}, {LimitMb:0.##} MB";
}

public static class DiscordUploadTargetCatalog
{
    public static DiscordUploadTarget Free { get; } = new("free", "Discord Free", 10);
    public static DiscordUploadTarget NitroBasic { get; } = new("nitro-basic", "Discord Nitro Basic", 50);
    public static DiscordUploadTarget Nitro { get; } = new("nitro", "Discord Nitro", 500);
    public static DiscordUploadTarget Custom { get; } = new("custom", "Custom", 10, true);
    public static IReadOnlyList<DiscordUploadTarget> All { get; } = [Free, NitroBasic, Nitro, Custom];

    public static DiscordUploadTarget Find(string? id) =>
        All.FirstOrDefault(target => target.Id.Equals(id, StringComparison.OrdinalIgnoreCase)) ?? Free;

    public static DiscordUploadTarget CreateCustom(decimal limitMb) => new("custom", "Custom", limitMb, true);
}

public enum CompressionCategory
{
    AlreadyFits,
    PreserveResolution,
    BalancedDownscale,
    AggressiveDownscale,
    SplitRecommended
}

public static class DiscordEncodingDefaults
{
    public const decimal DecimalBytesPerMegabyte = 1_000_000m;

    /// <summary>Leaves six percent for muxing and rate-control variation.</summary>
    public const decimal TargetSafetyFactor = 0.94m;

    public const double ContainerOverheadFraction = 0.02;
    public const int MinimumContainerOverheadBitsPerSecond = 16_000;
    public const double MinimumBitsPerPixelPerFrame = 0.055;
    public const double HighFrameRateQualityMultiplier = 1.15;
    public const double SizeCorrectionSafetyFactor = 0.97;
    public const int MinimumVideoBitRate = 32_000;
    public const int MaximumOutputFrameRate = 60;
    public const decimal MaximumUploadLimitMb = 10_000m;
    public const string X264Preset = "medium";
}

public sealed record DiscordEncodingPlan(
    DiscordUploadTarget UploadTarget,
    long HardLimitBytes,
    long EffectiveTargetBytes,
    TimeSpan SourceDuration,
    int SourceWidth,
    int SourceHeight,
    double SourceFrameRate,
    long? SourceVideoBitRate,
    int SelectedVideoStreamIndex,
    int SelectedVideoTypeIndex,
    int? SelectedAudioStreamIndex,
    int? SelectedAudioTypeIndex,
    bool SourceHasAudio,
    int SourceAudioChannels,
    long TotalBudgetBitsPerSecond,
    int OverheadReserveBitsPerSecond,
    int AudioBitRate,
    int VideoBitRate,
    int OutputWidth,
    int OutputHeight,
    double OutputFrameRate,
    string ScaleDecision,
    CompressionCategory Category,
    long EstimatedOutputBytes,
    bool SplittingRecommended,
    int EstimatedSegmentCount,
    TimeSpan EstimatedSegmentDuration,
    string Explanation)
{
    public string VideoMapSpecifier => $"0:v:{SelectedVideoTypeIndex}";
    public string AudioMapSpecifier => $"0:a:{SelectedAudioTypeIndex ?? 0}?";
    public bool IsAlreadyCompatible => Category == CompressionCategory.AlreadyFits;
    public string CategoryDisplay => Category switch
    {
        CompressionCategory.AlreadyFits => "Already Fits",
        CompressionCategory.PreserveResolution => "Preserve Resolution",
        CompressionCategory.BalancedDownscale => "Balanced Downscale",
        CompressionCategory.AggressiveDownscale => "Aggressive Downscale",
        _ => "Split Recommended"
    };
}

public sealed class DiscordEncodingPlanner : IDiscordEncodingPlanner
{
    private static readonly int[] ResolutionLadder = [2160, 1440, 1080, 720, 480, 360, 240];

    public DiscordEncodingPlan CreatePlan(MediaInfo source, DiscordUploadTarget target)
    {
        ArgumentNullException.ThrowIfNull(source);
        ArgumentNullException.ThrowIfNull(target);
        var video = source.PrimaryVideo ?? throw new InvalidDataException("FFprobe did not find a real, non-attached video stream.");
        if (source.Duration <= TimeSpan.Zero || !double.IsFinite(source.Duration.TotalSeconds))
        {
            throw new InvalidDataException("The source duration must be greater than zero.");
        }

        var hardLimitBytes = CalculateHardLimitBytes(target.LimitMb);
        var effectiveTargetBytes = CalculateEffectiveTargetBytes(target.LimitMb);
        var totalBudget = CalculateTotalBudgetBitsPerSecond(effectiveTargetBytes, source.Duration);
        var audio = source.PrimaryAudio;
        var audioBitRate = SelectAudioBitRate(totalBudget, audio is not null, audio?.Channels);
        var overhead = CalculateOverheadReserve(totalBudget);
        var rawVideoBitRate = totalBudget - audioBitRate - overhead;
        var videoBitRate = rawVideoBitRate is > int.MaxValue ? int.MaxValue : (int)Math.Max(0, rawVideoBitRate);
        var sourceFps = NormalizeFrameRate(video.FrameRate);
        var displayWidth = video.DisplayWidth;
        var displayHeight = video.DisplayHeight;
        var outputFps = SelectFrameRate(videoBitRate, displayWidth, displayHeight, sourceFps);
        var candidates = BuildResolutionCandidates(displayWidth, displayHeight);
        var selected = candidates[^1];
        var reasonable = false;
        if (videoBitRate >= DiscordEncodingDefaults.MinimumVideoBitRate)
        {
            foreach (var candidate in candidates)
            {
                var bitsPerPixelPerFrame = CalculateBitsPerPixelPerFrame(videoBitRate, candidate.Width, candidate.Height, outputFps);
                if (bitsPerPixelPerFrame >= DiscordEncodingDefaults.MinimumBitsPerPixelPerFrame)
                {
                    selected = candidate;
                    reasonable = true;
                    break;
                }
            }
        }

        var alreadyFits = IsAlreadyDiscordCompatible(source, hardLimitBytes);
        var splitRecommended = !alreadyFits && (!reasonable || rawVideoBitRate <= 0);
        var category = SelectCategory(alreadyFits, splitRecommended, displayWidth, displayHeight, selected.Width, selected.Height);
        var estimatedBytes = rawVideoBitRate <= 0
            ? 0
            : (long)Math.Floor((videoBitRate + audioBitRate + overhead) * source.Duration.TotalSeconds / 8d);
        var (segmentCount, segmentDuration) = EstimateSegments(
            splitRecommended, effectiveTargetBytes, source.Duration, selected.Width, selected.Height, outputFps, audioBitRate, overhead);
        var scaleDecision = selected.Width == MakeEven(displayWidth) && selected.Height == MakeEven(displayHeight)
            ? "Source resolution retained"
            : $"Scaled from {displayWidth}x{displayHeight} to {selected.Width}x{selected.Height}";
        var explanation = BuildExplanation(source, target, videoBitRate, selected, outputFps, category, segmentCount, segmentDuration);

        return new DiscordEncodingPlan(
            target,
            hardLimitBytes,
            effectiveTargetBytes,
            source.Duration,
            displayWidth,
            displayHeight,
            sourceFps,
            video.BitRate,
            video.Index,
            video.TypeIndex,
            audio?.Index,
            audio?.TypeIndex,
            audio is not null,
            audio?.Channels ?? 0,
            totalBudget,
            overhead,
            audioBitRate,
            videoBitRate,
            selected.Width,
            selected.Height,
            outputFps,
            scaleDecision,
            category,
            estimatedBytes,
            splitRecommended,
            segmentCount,
            segmentDuration,
            explanation);
    }

    public static long CalculateHardLimitBytes(decimal limitMb)
    {
        if (limitMb <= 0 || limitMb > DiscordEncodingDefaults.MaximumUploadLimitMb)
        {
            throw new ArgumentOutOfRangeException(
                nameof(limitMb),
                $"The upload limit must be greater than zero and no more than {DiscordEncodingDefaults.MaximumUploadLimitMb:0} MB.");
        }

        return checked((long)Math.Floor(limitMb * DiscordEncodingDefaults.DecimalBytesPerMegabyte));
    }

    public static long CalculateEffectiveTargetBytes(decimal limitMb) =>
        checked((long)Math.Floor(CalculateHardLimitBytes(limitMb) * DiscordEncodingDefaults.TargetSafetyFactor));

    public static long CalculateTotalBudgetBitsPerSecond(long effectiveTargetBytes, TimeSpan duration)
    {
        if (effectiveTargetBytes <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(effectiveTargetBytes));
        }

        if (duration <= TimeSpan.Zero || !double.IsFinite(duration.TotalSeconds))
        {
            throw new ArgumentOutOfRangeException(nameof(duration));
        }

        var budget = Math.Floor(effectiveTargetBytes * 8d / duration.TotalSeconds);
        return budget >= long.MaxValue ? long.MaxValue : (long)budget;
    }

    public static int CalculateOverheadReserve(long totalBudgetBitsPerSecond)
    {
        if (totalBudgetBitsPerSecond <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(totalBudgetBitsPerSecond));
        }

        return (int)Math.Min(int.MaxValue, Math.Max(
            DiscordEncodingDefaults.MinimumContainerOverheadBitsPerSecond,
            Math.Floor(totalBudgetBitsPerSecond * DiscordEncodingDefaults.ContainerOverheadFraction)));
    }

    public static int SelectAudioBitRate(long totalBudgetBitsPerSecond, bool hasAudio, int? channels)
    {
        if (!hasAudio)
        {
            return 0;
        }

        var stereo = totalBudgetBitsPerSecond switch
        {
            < 250_000 => 48_000,
            < 450_000 => 64_000,
            < 900_000 => 80_000,
            < 1_800_000 => 96_000,
            _ => 128_000
        };
        return channels == 1 ? stereo switch
        {
            48_000 => 32_000,
            64_000 => 48_000,
            80_000 => 56_000,
            96_000 => 64_000,
            _ => 96_000
        } : stereo;
    }

    public static int CalculateCorrectedVideoBitRate(int originalVideoBitRate, long effectiveTargetBytes, long actualOutputBytes)
    {
        if (originalVideoBitRate <= 0 || effectiveTargetBytes <= 0 || actualOutputBytes <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(originalVideoBitRate), "Bitrate and sizes must be positive.");
        }

        if (originalVideoBitRate <= DiscordEncodingDefaults.MinimumVideoBitRate)
        {
            return DiscordEncodingDefaults.MinimumVideoBitRate;
        }

        var corrected = Math.Floor(
            originalVideoBitRate * (double)effectiveTargetBytes / actualOutputBytes * DiscordEncodingDefaults.SizeCorrectionSafetyFactor);
        return (int)Math.Clamp(corrected, DiscordEncodingDefaults.MinimumVideoBitRate, originalVideoBitRate - 1d);
    }

    public static bool IsAlreadyDiscordCompatible(MediaInfo source, long hardLimitBytes)
    {
        var video = source.PrimaryVideo;
        return video is not null
            && source.FileSize > 0
            && source.FileSize < hardLimitBytes
            && ValidationRules.IsMp4Container(source.ContainerFormat)
            && video.Codec.Equals("h264", StringComparison.OrdinalIgnoreCase)
            && (video.PixelFormat.Equals("yuv420p", StringComparison.OrdinalIgnoreCase)
                || video.PixelFormat.Equals("yuvj420p", StringComparison.OrdinalIgnoreCase))
            && source.AudioStreams.All(stream => stream.Codec.Equals("aac", StringComparison.OrdinalIgnoreCase));
    }

    public static double CalculateBitsPerPixelPerFrame(int videoBitRate, int width, int height, double frameRate) =>
        width <= 0 || height <= 0 || frameRate <= 0 ? 0 : videoBitRate / (width * (double)height * frameRate);

    public static int MakeEven(int value) => Math.Max(2, value - Math.Abs(value % 2));

    private static double NormalizeFrameRate(double? frameRate) =>
        frameRate is > 0 and <= 240 && double.IsFinite(frameRate.Value) ? frameRate.Value : 30;

    private static double SelectFrameRate(int videoBitRate, int width, int height, double sourceFrameRate)
    {
        if (sourceFrameRate <= 30)
        {
            return sourceFrameRate;
        }

        var retained = Math.Min(sourceFrameRate, DiscordEncodingDefaults.MaximumOutputFrameRate);
        var required = DiscordEncodingDefaults.MinimumBitsPerPixelPerFrame * DiscordEncodingDefaults.HighFrameRateQualityMultiplier;
        return CalculateBitsPerPixelPerFrame(videoBitRate, MakeEven(width), MakeEven(height), retained) >= required ? retained : 30;
    }

    private static IReadOnlyList<(int Width, int Height)> BuildResolutionCandidates(int sourceWidth, int sourceHeight)
    {
        var sourceEven = (Width: MakeEven(sourceWidth), Height: MakeEven(sourceHeight));
        var candidates = new List<(int Width, int Height)> { sourceEven };
        var shortEdge = Math.Min(sourceWidth, sourceHeight);
        foreach (var targetShortEdge in ResolutionLadder.Where(value => value < shortEdge))
        {
            var scaled = ScaleToShortEdge(sourceWidth, sourceHeight, targetShortEdge);
            if (!candidates.Contains(scaled))
            {
                candidates.Add(scaled);
            }
        }

        if (shortEdge <= 240 && candidates.Count == 1)
        {
            return candidates;
        }

        if (candidates[^1].Width > sourceWidth || candidates[^1].Height > sourceHeight)
        {
            candidates[^1] = sourceEven;
        }

        return candidates;
    }

    private static (int Width, int Height) ScaleToShortEdge(int sourceWidth, int sourceHeight, int targetShortEdge)
    {
        if (sourceWidth == sourceHeight)
        {
            return (MakeEven(targetShortEdge), MakeEven(targetShortEdge));
        }

        if (sourceWidth > sourceHeight)
        {
            var width = MakeEven((int)Math.Floor(targetShortEdge * (sourceWidth / (double)sourceHeight)));
            return (Math.Min(MakeEven(sourceWidth), width), MakeEven(targetShortEdge));
        }

        var height = MakeEven((int)Math.Floor(targetShortEdge * (sourceHeight / (double)sourceWidth)));
        return (MakeEven(targetShortEdge), Math.Min(MakeEven(sourceHeight), height));
    }

    private static CompressionCategory SelectCategory(
        bool alreadyFits, bool split, int sourceWidth, int sourceHeight, int width, int height)
    {
        if (alreadyFits)
        {
            return CompressionCategory.AlreadyFits;
        }

        if (split)
        {
            return CompressionCategory.SplitRecommended;
        }

        if (MakeEven(sourceWidth) == width && MakeEven(sourceHeight) == height)
        {
            return CompressionCategory.PreserveResolution;
        }

        return Math.Min(width, height) >= 720
            ? CompressionCategory.BalancedDownscale
            : CompressionCategory.AggressiveDownscale;
    }

    private static (int Count, TimeSpan Duration) EstimateSegments(
        bool recommended,
        long effectiveBytes,
        TimeSpan duration,
        int width,
        int height,
        double fps,
        int audioBitRate,
        int overhead)
    {
        if (!recommended)
        {
            return (1, duration);
        }

        var usableVideo = Math.Ceiling(width * (double)height * fps * DiscordEncodingDefaults.MinimumBitsPerPixelPerFrame);
        var requiredTotal = usableVideo + audioBitRate + overhead;
        var secondsPerSegment = Math.Max(1, Math.Floor(effectiveBytes * 8d / requiredTotal));
        var count = Math.Max(2, (int)Math.Ceiling(duration.TotalSeconds / secondsPerSegment));
        return (count, TimeSpan.FromSeconds(Math.Ceiling(duration.TotalSeconds / count)));
    }

    private static string BuildExplanation(
        MediaInfo source,
        DiscordUploadTarget target,
        int videoBitRate,
        (int Width, int Height) output,
        double outputFps,
        CompressionCategory category,
        int segments,
        TimeSpan segmentDuration)
    {
        if (category == CompressionCategory.AlreadyFits)
        {
            return "The source is already below the selected upload limit and uses Discord-compatible MP4, H.264 video, and AAC audio. Recompression is not needed.";
        }

        var duration = source.Duration.TotalMinutes >= 1
            ? $"{source.Duration.TotalMinutes:0.#}-minute"
            : $"{source.Duration.TotalSeconds:0.#}-second";
        var prefix = $"This {duration} {source.Width}x{source.Height} video must fit under {target.LimitMb.ToString("0.##", CultureInfo.InvariantCulture)} MB.";
        if (category == CompressionCategory.SplitRecommended)
        {
            return $"{prefix} The calculated {videoBitRate / 1000d:0} kbps video budget is too low for a reasonable 240p H.264 encode. Split it into about {segments} segments of {segmentDuration.TotalSeconds:0} seconds.";
        }

        if (output.Width == MakeEven(source.Width) && output.Height == MakeEven(source.Height))
        {
            return $"{prefix} The calculated {videoBitRate / 1000d:0} kbps video budget can preserve {output.Width}x{output.Height} at {outputFps:0.##} fps.";
        }

        return $"{prefix} The calculated {videoBitRate / 1000d:0} kbps video budget is too low for the source resolution, so the output will use {output.Width}x{output.Height} at {outputFps:0.##} fps.";
    }
}
