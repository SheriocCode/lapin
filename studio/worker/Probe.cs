using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;
using Lapin.Scan;

namespace Studio;

internal sealed partial class Worker
{
    // A probe is read-only. It describes the live native geometry, including a repair or a manual move.
    // Never read the UI's float32 reservoirs or reuse the detector's fitted points as evidence.
    object Probe(JsonObject request)
    {
        if (!built) throw new InvalidOperationException("请先建模或打开一份可复测草稿。");
        if (request["keys"] is not JsonArray { Count: > 0 } input) throw new ArgumentException("请指定要局部取证的构件 keys。");
        var tolerance = request["tolerance"] == null ? ScanSettings.Tolerance(session.Model) : Number(request["tolerance"]);
        if (!(tolerance >= .001 && tolerance <= .5)) throw new ArgumentException("复测容差应在 1 至 500 mm 之间。");
        var ids = made.ToDictionary(r => Text(r, "key"), r => Text(r, "id"));
        var keys = input.Select(k => (string?)k ?? "").Distinct().ToArray();
        foreach (var key in keys)
            if (!ids.ContainsKey(key)) throw new ArgumentException($"草稿中找不到构件 {key}。");
        var observations = new List<ProbeObservation>();
        foreach (var key in keys)
        {
            var e = session.Model.Get(ids[key]) ?? throw new InvalidOperationException($"草稿中的 {key} 已被移除。");
            var shape = Shape(session.Model, e);
            var result = new ProbeObservation(key, Text(shape, "kind"));
            Progress((double)observations.Count / keys.Length, $"读取 {key} 周边原始扫描点并比对截面");
            switch (result.kind)
            {
                case "wall": ProbeWall(result, e, shape, tolerance); break;
                case "column": ProbeColumn(result, e, shape, tolerance); break;
                case "slab": ProbeSlab(result, e, shape, tolerance); break;
                case "beam": ProbeBeam(result, e, shape); break;
                default: ProbeOpening(result, e, shape, tolerance, ids); break;
            }
            if (result.points == 0)
            {
                result.options.Clear();
                result.summary = "扩大邻域后没有可用扫描点。请核对链接裁切、测区边界和构件位置。";
            }
            observations.Add(result);
        }
        Progress(1, $"完成 {observations.Count} 个构件的局部取证");
        return new { observations };
    }

    sealed record ProbeProfile(string axis, double start, double step, long[] counts);
    sealed record ProbeOption(string label, string reason, Dictionary<string, Dictionary<string, double>> edits, double strength);
    sealed class ProbeObservation(string elementKey, string elementKind)
    {
        public string key { get; } = elementKey;
        public string kind { get; } = elementKind;
        public long points { get; set; }
        public double[] box { get; set; } = [];
        public string summary { get; set; } = "";
        public Dictionary<string, object> metrics { get; } = [];
        public List<ProbeOption> options { get; } = [];
        public ProbeProfile? profile { get; set; }

        public void Value(string name, double value) => metrics[name] = Math.Round(value, 5);
        public void Suggest(string label, string reason, double strength, params (string key, string field, double value)[] changes)
        {
            Dictionary<string, Dictionary<string, double>> edits = [];
            foreach (var (k, name, value) in changes)
            {
                if (!edits.TryGetValue(k, out var row)) edits[k] = row = [];
                row[name] = Math.Round(value, 4);
            }
            if (edits.Count > 0) options.Add(new(label, reason, edits, Math.Round(Math.Clamp(strength, 0, 1), 3)));
        }
    }

    static JsonObject? ProbeOrigin(Entity entity)
    {
        var scan = entity.Attrs[Evidence] as JsonObject;
        return scan?["fromEditor"] == null ? scan : scan["measurement"] as JsonObject;
    }

    // Studio accepts only identity-placed metric clouds, verified when opening an editable project.
    // Read every intersecting octree node, including its coarser ancestors. No stride or point cap.
    // Cut a rotated prism in the element's coordinates and honour the project link's actual crop.
    void ProbeRead(ProbeObservation result, Entity e, Vec2 centre, Vec2 axis,
        double halfLength, double halfDepth, double bottom, double top, Action<double, double, double> visit)
    {
        var dx = Math.Abs(axis.X) * halfLength + Math.Abs(axis.Y) * halfDepth;
        var dy = Math.Abs(axis.Y) * halfLength + Math.Abs(axis.X) * halfDepth;
        var xmin = centre.X - dx; var xmax = centre.X + dx;
        var ymin = centre.Y - dy; var ymax = centre.Y + dy;
        result.box = [xmin, ymin, bottom, xmax, ymax, top];
        var crop = PointCloudLinks.CropOf(session.Model.Get(linkId)!);
        if (crop != null) result.metrics["linkCropped"] = true;
        var task = ProbeOrigin(e)?["box"] is JsonArray { Count: 6 } a ? a.Select(Number).ToArray() : null;
        long outside = 0, count = 0;
        foreach (var node in store.Nodes)
        {
            if (node.Count == 0) continue;
            var (x0, y0, z0, edge) = store.CubeOf(node.Name);
            if (x0 > xmax || x0 + edge < xmin || y0 > ymax || y0 + edge < ymin || z0 > top || z0 + edge < bottom) continue;
            var tile = store.Read(node.Name);
            for (var i = 0; i < tile.Count; i++)
            {
                var z = tile.Z(i);
                if (z < bottom || z > top) continue;
                var x = tile.X(i);
                if (x < xmin || x > xmax) continue;
                var y = tile.Y(i);
                if (y < ymin || y > ymax || crop != null && !crop.Inside(x, y, z)) continue;
                var u = (x - centre.X) * axis.X + (y - centre.Y) * axis.Y;
                var v = (y - centre.Y) * axis.X - (x - centre.X) * axis.Y;
                if (Math.Abs(u) > halfLength || Math.Abs(v) > halfDepth) continue;
                if (task != null && (x < task[0] || y < task[1] || z < task[2] || x > task[3] || y > task[4] || z > task[5])) outside++;
                count++;
                visit(u, v, z);
            }
        }
        result.points = count;
        if (task != null) result.metrics["outsideTask"] = outside;
    }
}
