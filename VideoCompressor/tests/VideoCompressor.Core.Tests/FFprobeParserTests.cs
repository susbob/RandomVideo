using VideoCompressor.Infrastructure;

namespace VideoCompressor.Core.Tests;

public sealed class FFprobeParserTests
{
    [Fact]
    public void ParsesMediaAndToleratesMalformedOptionalFields()
    {
        const string json = """
        {
          "streams": [
            { "index": 0, "codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080,
              "avg_frame_rate": "30000/1001", "pix_fmt": "yuv420p", "bit_rate": "oops",
              "nb_read_packets": "120", "disposition": { "default": 1, "attached_pic": 0 } },
            { "index": 1, "codec_type": "audio", "codec_name": "aac", "channels": 2, "sample_rate": "48000",
              "tags": { "language": "eng" } },
            { "index": 2, "codec_type": "subtitle", "codec_name": "subrip", "tags": { "title": "English" } }
          ],
          "format": { "format_name": "matroska,webm", "duration": "61.25", "size": "123456", "bit_rate": "161234" },
          "chapters": [{}, {}]
        }
        """;

        var result = FFprobeJsonParser.Parse(json, "test file.mkv");

        Assert.Equal("h264", result.VideoCodec);
        Assert.Equal(1920, result.Width);
        Assert.Equal(1080, result.Height);
        Assert.Equal(29.970, result.FrameRate!.Value, 3);
        Assert.Null(result.VideoBitRate);
        Assert.Equal(120, result.PrimaryVideo!.PacketCount);
        Assert.Single(result.AudioStreams);
        Assert.Equal(48000, result.AudioStreams[0].SampleRate);
        Assert.Single(result.SubtitleStreams);
        Assert.Equal(3, result.StreamCount);
        Assert.Equal(2, result.ChapterCount);
    }

    [Fact]
    public void RejectsAttachedPictureAndSelectsPrimaryMovingVideo()
    {
        const string json = """
        {
          "streams": [
            { "index": 0, "codec_type": "video", "codec_name": "mjpeg", "width": 600, "height": 600,
              "disposition": { "default": 1, "attached_pic": 1 } },
            { "index": 2, "codec_type": "video", "codec_name": "h264", "width": 1280, "height": 720,
              "avg_frame_rate": "30/1", "disposition": { "default": 0, "attached_pic": 0 } },
            { "index": 1, "codec_type": "audio", "codec_name": "aac", "channels": 2 }
          ],
          "format": { "format_name": "mov,mp4", "duration": "5", "size": "1000" }
        }
        """;

        var result = FFprobeJsonParser.Parse(json, "attached-picture-first.mp4");

        Assert.True(result.HasVideo);
        Assert.Equal(2, result.PrimaryVideo!.Index);
        Assert.Equal(1, result.PrimaryVideo.TypeIndex);
        Assert.Equal(1280, result.Width);
        Assert.False(result.PrimaryVideo.IsAttachedPicture);
    }

    [Fact]
    public void AudioOnlyProbeResultHasNoVideo()
    {
        const string json = """
        { "streams": [{ "index": 0, "codec_type": "audio", "codec_name": "aac", "channels": 2 }],
          "format": { "format_name": "mov,mp4", "duration": "3", "size": "100" } }
        """;
        var result = FFprobeJsonParser.Parse(json, "audio-only.mp4");
        Assert.False(result.HasVideo);
        Assert.Null(result.PrimaryVideo);
    }

    [Fact]
    public void UsesRotationForDisplayDimensionsAndFallsBackFromMalformedFrameRate()
    {
        const string json = """
        {
          "streams": [{
            "index": 0, "codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080,
            "avg_frame_rate": "0/0", "r_frame_rate": "N/A", "duration": "2", "nb_frames": "48",
            "side_data_list": [{ "rotation": -90 }], "disposition": { "attached_pic": 0 }
          }],
          "format": { "format_name": "mov,mp4", "duration": "N/A", "size": "1000" }
        }
        """;

        var result = FFprobeJsonParser.Parse(json, "rotated phone.mp4");

        Assert.Equal(1080, result.Width);
        Assert.Equal(1920, result.Height);
        Assert.Equal(270, result.PrimaryVideo!.RotationDegrees);
        Assert.Equal(24, result.FrameRate);
        Assert.Equal(TimeSpan.FromSeconds(2), result.Duration);
    }

    [Fact]
    public void UnmarkedThumbnailDoesNotBeatMovingVideo()
    {
        const string json = """
        {
          "streams": [
            { "index": 0, "codec_type": "video", "codec_name": "mjpeg", "width": 640, "height": 640,
              "nb_read_packets": "1", "disposition": { "default": 1, "attached_pic": 0 } },
            { "index": 1, "codec_type": "video", "codec_name": "h264", "width": 1280, "height": 720,
              "nb_read_packets": "90", "avg_frame_rate": "30/1", "disposition": { "default": 0, "attached_pic": 0 } }
          ],
          "format": { "format_name": "mov,mp4", "duration": "3", "size": "1000" }
        }
        """;

        var result = FFprobeJsonParser.Parse(json, "thumbnail-first.mp4");

        Assert.Equal(1, result.PrimaryVideo!.Index);
        Assert.Equal("h264", result.VideoCodec);
    }
}
