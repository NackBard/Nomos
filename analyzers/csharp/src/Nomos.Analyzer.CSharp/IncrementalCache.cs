using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Nomos.Abstractions;
using Nomos.Core;

namespace Nomos.Analyzer.CSharp;

/// <summary>
/// Disk cache for incremental runs (<c>--cache</c>, <c>--changed</c>, D-071).
/// Preserves byte-for-byte identity with a clean run by verifying exact source file digests and configuration fingerprint.
/// </summary>
internal static class IncrementalCache
{
    private const int FormatVersion = 1;

    private static readonly string[] BuiltInExcludes =
    [
        "**/bin/**", "**/obj/**", "**/.git/**", "**/.vs/**", "**/node_modules/**",
        "**/packages/**", "**/vendor/**", "**/third_party/**", "**/third-party/**", "**/externals/**", "**/submodules/**",
        "**/*.g.cs", "**/*.Designer.cs", "**/*.AssemblyInfo.cs",
    ];

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    internal sealed record FileStamp(string Path, long MtimeTicks, long Size, string Sha256);

    internal sealed record CacheEntry(
        int FormatVersion,
        string AnalyzerVersion,
        string ConfigFingerprint,
        List<FileStamp> Files,
        string? SarifFile,
        string FactsJson,
        string? SarifJson,
        bool Partial);

    /// <summary>Parses <c>--changed</c> (comma-separated relative paths or <c>@file</c> with one path per line).</summary>
    public static HashSet<string> ParseChanged(string? value)
    {
        var result = new HashSet<string>(StringComparer.Ordinal);
        if (string.IsNullOrWhiteSpace(value)) return result;

        IEnumerable<string> items;
        if (value.StartsWith('@'))
        {
            var path = value[1..];
            if (!File.Exists(path)) return result;
            items = File.ReadAllLines(path);
        }
        else
        {
            items = value.Split(',');
        }

        foreach (var raw in items)
        {
            var norm = raw.Trim().Replace('\\', '/');
            while (norm.StartsWith("./", StringComparison.Ordinal)) norm = norm[2..];
            if (norm.Length > 0) result.Add(norm);
        }
        return result;
    }

    /// <summary>Computes the cache file path for <paramref name="root"/> inside <paramref name="cacheDir"/>.</summary>
    public static string CacheFilePath(string cacheDir, string root)
    {
        var fullRoot = Path.GetFullPath(root);
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(fullRoot))).ToLowerInvariant()[..16];
        return Path.Combine(cacheDir, $"cs-v{FormatVersion}-{hash}.json");
    }

    /// <summary>Computes a deterministic fingerprint of all non-source inputs affecting analysis output.</summary>
    public static string ComputeConfigFingerprint(
        string analyzerVersion,
        string? configPath,
        string[]? selectedRules,
        NomosConfig settings,
        string root,
        bool hasSarif)
    {
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        void Feed(string s) => sha.AppendData(Encoding.UTF8.GetBytes(s + "\n"));

        Feed($"fmt:{FormatVersion}");
        Feed($"ver:{analyzerVersion}");
        Feed($"sarif:{(hasSarif ? "1" : "0")}");

        if (configPath is not null && File.Exists(configPath))
        {
            Feed("cfg:" + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(configPath))));
        }
        else
        {
            Feed("cfg:none");
        }

        if (selectedRules is null)
        {
            Feed("rules:all");
        }
        else
        {
            Feed("rules:" + string.Join(',', selectedRules.OrderBy(r => r, StringComparer.Ordinal)));
        }

        if (settings.Analyzers.GetValueOrDefault("MNT004")?.Thresholds.GetValueOrDefault("report") is { ValueKind: JsonValueKind.String } report)
        {
            var covPath = Path.Combine(root, report.GetString()!);
            if (File.Exists(covPath))
                Feed("cov:" + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(covPath))));
            else
                Feed("cov:missing");
        }
        else
        {
            Feed("cov:none");
        }

        return Convert.ToHexString(sha.GetHashAndReset()).ToLowerInvariant();
    }

    /// <summary>Discovers C# source files under <paramref name="root"/> using the exact rules of <see cref="SourceCollector"/>.</summary>
    public static List<(string FullPath, string RelativePath)> DiscoverSources(string root, NomosConfig config)
    {
        var fullRoot = Path.GetFullPath(root);
        var excludes = BuiltInExcludes.Concat(config.Exclude).ToList();
        return Directory.EnumerateFiles(fullRoot, "*", SearchOption.AllDirectories)
            .Select(f => (FullPath: f, RelativePath: Path.GetRelativePath(fullRoot, f).Replace('\\', '/')))
            .Where(f => Path.GetExtension(f.FullPath).Equals(".cs", StringComparison.OrdinalIgnoreCase))
            .Where(f => !excludes.Any(e => Glob.IsMatch(e, f.RelativePath))
                && (config.Include.Count == 0 || config.Include.Any(i => Glob.IsMatch(i, f.RelativePath))))
            .OrderBy(f => f.RelativePath, StringComparer.Ordinal)
            .ToList();
    }

    /// <summary>Attempts to load and validate an existing cache entry.</summary>
    public static CacheEntry? TryRead(string cacheFile, string analyzerVersion, string configFingerprint)
    {
        try
        {
            if (!File.Exists(cacheFile)) return null;
            var entry = JsonSerializer.Deserialize<CacheEntry>(File.ReadAllText(cacheFile, Encoding.UTF8));
            if (entry is null
                || entry.FormatVersion != FormatVersion
                || !string.Equals(entry.AnalyzerVersion, analyzerVersion, StringComparison.Ordinal)
                || !string.Equals(entry.ConfigFingerprint, configFingerprint, StringComparison.Ordinal))
            {
                return null;
            }
            return entry;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// Checks whether all discovered files match the cached digests and produces fresh stamps for saving.
    /// Avoids reading file bytes when <c>mtimeTicks</c> and <c>size</c> match and the path is not in <paramref name="changedHint"/>.
    /// </summary>
    public static (bool IsHit, List<FileStamp> Stamps) VerifyFiles(
        List<(string FullPath, string RelativePath)> discovered,
        CacheEntry? cached,
        HashSet<string> changedHint)
    {
        var cachedByPath = cached?.Files.ToDictionary(f => f.Path, StringComparer.Ordinal);
        var allMatch = cachedByPath is not null && cachedByPath.Count == discovered.Count;
        var stamps = new List<FileStamp>(discovered.Count);

        foreach (var (fullPath, relPath) in discovered)
        {
            var info = new FileInfo(fullPath);
            var mtime = info.LastWriteTimeUtc.Ticks;
            var size = info.Length;

            if (cachedByPath is not null
                && cachedByPath.TryGetValue(relPath, out var prev)
                && prev.MtimeTicks == mtime
                && prev.Size == size
                && !changedHint.Contains(relPath))
            {
                stamps.Add(prev);
                continue;
            }

            var sha256 = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(fullPath))).ToLowerInvariant();
            stamps.Add(new FileStamp(relPath, mtime, size, sha256));
            if (cachedByPath is null
                || !cachedByPath.TryGetValue(relPath, out var existing)
                || !string.Equals(existing.Sha256, sha256, StringComparison.Ordinal))
            {
                allMatch = false;
            }
        }

        return (allMatch, stamps);
    }

    /// <summary>Updates the <c>checks.sarifFile</c> field inside cached facts JSON when the requested <c>--sarif</c> path differs.</summary>
    public static string RewriteSarifPath(string factsJson, string? oldSarif, string? newSarif)
    {
        if (string.Equals(oldSarif, newSarif, StringComparison.Ordinal) || oldSarif is null || newSarif is null)
            return factsJson;

        var oldToken = "\"sarifFile\": " + JsonSerializer.Serialize(oldSarif, JsonOptions);
        var newToken = "\"sarifFile\": " + JsonSerializer.Serialize(newSarif, JsonOptions);
        var idx = factsJson.IndexOf(oldToken, StringComparison.Ordinal);
        if (idx < 0) return factsJson;
        return string.Concat(factsJson.AsSpan(0, idx), newToken, factsJson.AsSpan(idx + oldToken.Length));
    }

    /// <summary>Atomically writes a cache entry to disk; swallows IO errors so caching never breaks analysis.</summary>
    public static void Save(string cacheFile, CacheEntry entry)
    {
        try
        {
            var dir = Path.GetDirectoryName(cacheFile);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var tmp = $"{cacheFile}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(entry, JsonOptions), new UTF8Encoding(false));
            File.Move(tmp, cacheFile, overwrite: true);
        }
        catch
        {
            // Cache write failures are non-fatal.
        }
    }
}
