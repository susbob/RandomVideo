using System.Diagnostics;
using System.Text.Json;
using VideoCompressor.Core;

namespace VideoCompressor.Cli;

internal sealed class JsonLineEvents(TextWriter output)
{
    private readonly object _sync = new();
    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private TimeSpan? _lastProgress;
    private double _percent;
    private JobState? _stage;
    private bool _done;

    public void Update(CompressionJob job)
    {
        lock (_sync)
        {
            if (_done) return;
            if (job.State is JobState.Analyzing or JobState.Planning or JobState.PassOne or JobState.PassTwo or JobState.Validating)
            {
                if (_stage != job.State)
                {
                    _stage = job.State;
                    Write(new { @event = "stage", stage = job.State.ToString() });
                }

                if (job.Progress is { } progress) Progress(progress.Percentage);
            }
        }
    }

    internal void Progress(double percent)
    {
        lock (_sync)
        {
            if (_done || (_lastProgress.HasValue && _clock.Elapsed - _lastProgress.Value < TimeSpan.FromMilliseconds(250))) return;
            _percent = Math.Max(_percent, ProgressCalculator.ClampPercentage(percent));
            _lastProgress = _clock.Elapsed;
            Write(new { @event = "progress", percent = _percent });
        }
    }

    public int Finish(string status, string? path = null, long bytes = 0, string? message = null)
    {
        lock (_sync)
        {
            if (_done) throw new InvalidOperationException("The final event was already written.");
            _done = true;
            if (status is "Completed" or "AlreadyFits")
                Write(new { @event = "done", status, output = path, bytes });
            else
                Write(new { @event = "done", status, message = message ?? "Compression failed. See the Video Compressor log for details." });

            return status switch
            {
                "Completed" or "AlreadyFits" => 0,
                "SplitRecommended" => 2,
                "Canceled" => 3,
                _ => 1
            };
        }
    }

    private void Write<T>(T value)
    {
        output.WriteLine(JsonSerializer.Serialize(value));
        output.Flush();
    }
}
