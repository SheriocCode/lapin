using System.Text.Json.Nodes;
using Lapin.Model;
using Lapin.Platform;
using Lapin.Scan;

namespace Studio;

internal sealed partial class Worker
{
    static readonly Dictionary<string, string> Prefix = new()
    {
        ["wall"] = "W", ["door"] = "D", ["window"] = "F", ["opening"] = "O",
        ["slab"] = "S", ["column"] = "C", ["beam"] = "B"
    };

    // Engine candidate IDs are generated per session. Assign human-readable keys only
    // after sorting by measured geometry. They are scoped to one detection recipe.
    readonly Dictionary<string, JsonObject> candidates = new();
    double[] detectedBox = [];
    double voxel;
    static double Coord(JsonObject c, int index)
    {
        var point = c["start"] ?? c["at"] ?? c["outline"]?[0];
        return (double?)point?[index] ?? 0;
    }

    JsonObject Detect(JsonObject a)
    {
        if (built) throw new InvalidOperationException("新一轮检测应从原基底开启独立任务。");
        var box = Box(a);
        var kinds = a["kinds"]?.AsArray().Select(x => (string)x!).Distinct().ToArray() ?? Prefix.Keys.ToArray();
        if (kinds.Length == 0 || kinds.Any(k => !Prefix.ContainsKey(k))) throw new ArgumentException("需要有效的构件类别。");
        Progress(0.05, "在任务范围内识别平面、墙体与构件");
        var d = Ask("scan.detect", new JsonObject
        {
            ["box"] = new JsonArray([.. box.Select(x => (JsonNode)x)]),
            ["density"] = (double?)a["density"] ?? 0.035,
            ["kinds"] = Strings(kinds), ["manhattan"] = (bool?)a["manhattan"] ?? false,
            ["links"] = Strings([linkId])
        });
        var keysById = new Dictionary<string, string>();
        candidates.Clear();
        detectedBox = box;
        voxel = Number(d["density"]);
        foreach (var group in d["candidates"]!.AsArray().OfType<JsonObject>().GroupBy(c => Text(c, "kind")))
        {
            var n = 0;
            foreach (var c in group.OrderBy(c => Coord(c, 0)).ThenBy(c => Coord(c, 1)).ThenBy(c => (double?)c["base"] ?? (double?)c["top"] ?? 0))
            {
                var key = $"{Prefix[group.Key]}{++n:D3}";
                c["key"] = key;
                candidates.Add(key, c);
                keysById.Add(Text(c, "id"), key);
            }
        }
        foreach (var c in candidates.Values)
        {
            if ((string?)c["wall"] is { } wall && keysById.TryGetValue(wall, out var hostKey))
                c["hostKey"] = hostKey;
            // No through-observation, reveal or frame, and a residual beyond even the
            // engine's search radius. Leave the decision to the workflow's filter.
            if (Text(c, "kind") == "opening")
                c["weakOpening"] = (bool?)c["bothFaces"] == false && c["frame"] == null &&
                    c["reveal"] == null && Json.Number(c["deviation"]?["p95"]) > Math.Max(ScanModule.DefaultRadius, voxel);
            foreach (var (id, prior) in previous)
            {
                if (!SameLocation(c, prior) && !SameObservation(c, prior)) continue;
                c["existingId"] = id;
                break;
            }
        }
        Progress(1, $"共找到 {candidates.Count} 个候选构件");
        return d;
    }

    // A scanned face and the wall axis produced by scan.accept can be half a wall apart.
    // Reuse that observation after native editing only while the accepted geometry is still there.
    static JsonObject PositionOf(JsonObject shape)
    {
        var position = new JsonObject();
        foreach (var key in new[] { "start", "end", "at", "outline", "base", "bottom", "top", "head" })
            if (shape[key] is { } value) position[key] = value.DeepClone();
        return position;
    }

    static bool SameObservation(JsonObject candidate, JsonObject prior) =>
        prior["measurement"] is JsonObject measured && measured["acceptedPosition"] is JsonObject position &&
        JsonNode.DeepEquals(position, PositionOf(prior)) && SameLocation(candidate, measured);

    // Compare source measurements, not generated IDs or key numbers, which are local to one run.
    // A recropped wall can stop at a different endpoint. Only suppress a segment that
    // is almost entirely covered by a parallel wall observed at the same elevation.
    static bool SameLocation(JsonObject c, JsonObject prior)
    {
        var kind = Text(c, "kind");
        if (Text(prior, "kind") != kind && !(IsOpening(kind) && IsOpening(Text(prior, "kind")))) return false;
        bool Near(string field, double tol) => c[field] == null || prior[field] == null
            ? c[field] == null && prior[field] == null
            : Math.Abs(Number(c[field]) - Number(prior[field])) < tol;
        if (!Near("base", 0.15) || !Near("top", 0.2) || !Near("bottom", 0.15)) return false;
        if (kind is "wall" or "beam" && c["end"] is JsonArray end && prior["end"] is JsonArray oldEnd)
        {
            double x = Coord(prior, 0), y = Coord(prior, 1);
            double dx = Number(oldEnd[0]) - x, dy = Number(oldEnd[1]) - y;
            var length = Math.Sqrt(dx * dx + dy * dy);
            if (length < 0.01) return false;
            dx /= length;
            dy /= length;
            double x0 = Coord(c, 0) - x, y0 = Coord(c, 1) - y;
            double x1 = Number(end[0]) - x, y1 = Number(end[1]) - y;
            if (Math.Abs(x0 * dy - y0 * dx) > 0.045 || Math.Abs(x1 * dy - y1 * dx) > 0.045) return false;
            double t0 = x0 * dx + y0 * dy, t1 = x1 * dx + y1 * dy;
            return Math.Min(t0, t1) >= -0.10 && Math.Max(t0, t1) <= length + 0.10;
        }
        if (kind == "slab")
            return Near("area", 0.05) && JsonNode.DeepEquals(c["outline"], prior["outline"]);
        return Math.Abs(Coord(c, 0) - Coord(prior, 0)) < 0.05 &&
               Math.Abs(Coord(c, 1) - Coord(prior, 1)) < 0.05 && Near("width", 0.10) && Near("height", 0.10);
    }
}
