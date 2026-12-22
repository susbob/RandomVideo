namespace VideoCompressor.Core;

public static class OutputNamingPolicy
{
    public static string GetAvailableOutputPath(string sourcePath, string outputDirectory, string extension)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sourcePath);
        ArgumentException.ThrowIfNullOrWhiteSpace(outputDirectory);
        extension = extension.StartsWith('.') ? extension : $".{extension}";

        var sourceFullPath = Path.GetFullPath(sourcePath);
        var baseName = Path.GetFileNameWithoutExtension(sourcePath);
        for (var suffix = 1; ; suffix++)
        {
            var candidateName = suffix == 1
                ? $"{baseName}-discord{extension}"
                : $"{baseName}-discord-{suffix}{extension}";
            var candidate = Path.GetFullPath(Path.Combine(outputDirectory, candidateName));
            if (!string.Equals(candidate, sourceFullPath, StringComparison.OrdinalIgnoreCase) && !File.Exists(candidate))
            {
                return candidate;
            }
        }
    }

    public static void EnsureSourceAndOutputDiffer(string sourcePath, string outputPath)
    {
        if (string.Equals(Path.GetFullPath(sourcePath), Path.GetFullPath(outputPath), StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("The output path cannot be the same as the source path.");
        }
    }

    public static string GetTemporaryPath(string sourcePath, string outputDirectory, string extension)
    {
        extension = extension.StartsWith('.') ? extension : $".{extension}";
        var baseName = Path.GetFileNameWithoutExtension(sourcePath);
        var initial = Path.Combine(outputDirectory, $"{baseName}.compression-in-progress{extension}");
        if (!File.Exists(initial))
        {
            return initial;
        }

        return Path.Combine(outputDirectory, $"{baseName}.compression-in-progress-{Guid.NewGuid():N}{extension}");
    }
}
