using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    const string RegularizedOutline = "studioRegularizedOutline";

    // A script supplies geometry only. Keep it on the same transaction,
    // rollback, survey provenance and post-edit checks as native refinements.
    object TrialOutline(JsonObject request)
    {
        var key = Text(request, "key");
        if (!candidates.TryGetValue(key, out var row) || Text(row, "kind") != "slab" ||
            !refineKeys.TryGetValue(Text(row, "id"), out var allowed) || allowed != key)
            throw new ArgumentException("外轮廓试算需要 refine:true 与当前副本可修改的楼板。");
        if (request.Any(p => p.Key is not ("op" or "key" or "outline")) ||
            request["outline"] is not JsonArray { Count: >= 3 and <= 2000 } input)
            throw new ArgumentException("只接受楼板编号及 3 至 2000 个外轮廓坐标。");
        var ring = new Vec2[input.Count];
        for (int i = 0; i < input.Count; ++i)
        {
            if (input[i] is not JsonArray { Count: 2 } p ||
                p[0]?.GetValueKind() != JsonValueKind.Number || p[1]?.GetValueKind() != JsonValueKind.Number ||
                Json.Number(p[0]) is not { } x || Json.Number(p[1]) is not { } y ||
                Math.Abs(x) > 1e7 || Math.Abs(y) > 1e7)
                throw new ArgumentException("外轮廓需要有限的 XY 坐标对，单位为米。");
            ring[i] = new Vec2(x, y);
        }
        var id = Text(row, "id");
        var slab = session.Model.Get(id)!;
        CheckFlatSlab(slab);
        var source = Slabs.Corners(slab).ToArray();
        var fitted = Polygon2.EnsureCcw(ring).ToArray();
        if (!SlabFitter.Safe(fitted, source, Math.Abs(Polygon2.SignedArea(source)), .001))
            throw new ArgumentException("轮廓自交、边长小于 1 mm、面积变化超过 4% 或与原轮廓对称差超过 10%。");
        return ApplyChanges(new() { [id] = new() }, null, () => UpdateOutline(slab, fitted, Shape(session.Model, slab)));
    }

    static void CheckFlatSlab(Entity slab)
    {
        if (slab.Class != IfcClass.Slab || Slabs.Rises(slab)?.Any(x => x != 0) == true ||
            Slabs.Ellipses(slab)?.Any(x => x != null) == true || slab.Attrs[FloorSlopes.Key] != null)
            throw new InvalidOperationException("只支持平直楼板的折线外轮廓。请在建模视图检查曲线或坡面。");
    }

    void RegularizeSlab(Entity slab)
    {
        CheckFlatSlab(slab);
        var source = Slabs.Corners(slab);
        if (source.Count < 4 || source.Count > 2000)
            throw new InvalidOperationException("楼板轮廓过于简单或复杂，无法安全规整。");
        var before = Shape(session.Model, slab);
        if (JsonNode.DeepEquals(slab.Attrs[RegularizedOutline], before["outline"])) return;
        var survey = MeasurementOf(slab);
        var voxel = Json.Number(survey?["voxel"]) ?? .035;
        var axis = MainSlabAxis(slab, source);
        var origin = new Vec2(source.Average(p => p.X), source.Average(p => p.Y));
        Vec2 Local(Vec2 p) => new(Vec2.Dot(p - origin, axis), Vec2.Dot(p - origin, axis.Perp));
        Vec2 World(Vec2 p) => origin + axis * p.X + axis.Perp * p.Y;
        var coordinates = source.Select(Local).ToArray();
        var model = SlabFitter.Fit(coordinates, voxel);
        var adjusted = SupportSlabEdges(slab, model, origin, axis, voxel);
        if (!SlabFitter.Safe(adjusted, coordinates, Slabs.Area(slab), 3 * Math.Clamp(3*voxel,.05,.15)))
            throw new InvalidOperationException("对照板面与邻墙后轮廓变化过大，已撤销。");
        UpdateOutline(slab, adjusted.Select(World).ToArray(), before);
    }

    void UpdateOutline(Entity slab, Vec2[] fitted, JsonObject before)
    {
        var survey = MeasurementOf(slab);
        OutlineHoles.Fits(fitted, OutlineHoles.Of(slab));

        var points = new JsonArray([.. fitted.Select(p => (JsonNode)XY(p.X, p.Y))]);
        Run("architecture.updateSlab", new() { ["id"] = slab.Id, ["points"] = points });
        var current = session.Model.Get(slab.Id)!;
        var actual = Shape(session.Model, current);
        if (!JsonNode.DeepEquals(before["top"], actual["top"]) ||
            !JsonNode.DeepEquals(before["thickness"], actual["thickness"]) ||
            new[] { OutlineHoles.Key, OutlineHoles.ArcsKey, OutlineHoles.EllipsesKey }
                .Any(k => !JsonNode.DeepEquals(slab.Attrs[k], current.Attrs[k])))
            throw new InvalidOperationException("规整影响了板厚、标高或内部洞口，已撤销。");

        // A later manual move invalidates this marker. Only an unchanged fitted
        // outline may still use the original survey footprint as elevation evidence.
        session.Edit("Track regularized slab", edit =>
        {
            var attrs = current.CloneAttrs();
            if (JsonNode.DeepEquals(before["outline"], survey?["acceptedPosition"]?["outline"]) ||
                JsonNode.DeepEquals(before["outline"], slab.Attrs[RegularizedOutline]))
                attrs[RegularizedOutline] = actual["outline"]!.DeepClone();
            else
                attrs.Remove(RegularizedOutline);
            edit.Replace(current.With(attrs: attrs));
        });
    }

    Vec2 MainSlabAxis(Entity slab, IReadOnlyList<Vec2> ring)
    {
        var m = session.Model;
        var top = Slabs.Top(m, slab);
        var left = ring.Min(p => p.X) - .5;
        var right = ring.Max(p => p.X) + .5;
        var low = ring.Min(p => p.Y) - .5;
        var high = ring.Max(p => p.Y) + .5;
        // Four times the azimuth: opposite directions and perpendicular walls
        // vote for the same frame. Ignore remote walls and other floors.
        static Vec2? Direction(List<Vec2> edges)
        {
            double x = 0, y = 0, length = 0;
            foreach (var edge in edges)
            {
                var weight = edge.Length;
                var theta = 4 * Math.Atan2(edge.Y, edge.X);
                x += weight * Math.Cos(theta);
                y += weight * Math.Sin(theta);
                length += weight;
            }
            if (length <= 0 || Math.Sqrt(x*x + y*y) < .75 * length) return null;
            var angle = Math.Atan2(y, x) * .25;
            return new Vec2(Math.Cos(angle), Math.Sin(angle));
        }

        var runs = new List<Vec2>();
        foreach (var wall in m.OfClass(IfcClass.Wall))
        {
            var path = PathCurve.Of(wall);
            var z = Spatial.Base(m, wall);
            if (path.IsArc || path.Length < 1 || z > top + .5 || z + Walls.HeightOf(m, wall) < top - .5 ||
                Math.Max(path.Start.X, path.End.X) < left || Math.Min(path.Start.X, path.End.X) > right ||
                Math.Max(path.Start.Y, path.End.Y) < low || Math.Min(path.Start.Y, path.End.Y) > high) continue;
            runs.Add(path.End - path.Start);
        }
        if (runs.Count >= 2 && Direction(runs) is { } axis) return axis;
        var contour = ring.Select((p, i) => p - ring[(i+ring.Count-1)%ring.Count]).Where(v => v.Length > .50).ToList();
        return Direction(contour) ?? throw new InvalidOperationException("找不到一致的建筑主轴，请先在建模视图核对外轮廓。");
    }

    static class SlabFitter
    {
        readonly record struct Sample(Vec2 Point, double Length);
        readonly record struct FitLine(double Cost, double Position, int Start);
        readonly record struct Candidate(double Cost, Vec2[] Ring);

        public static Vec2[] Fit(Vec2[] original, double voxel)
        {
            var perimeter = Polygon2.Perimeter(original);
            var cell = Math.Clamp(3 * voxel, .05, .15);
            var step = Math.Max(.6 * cell, perimeter / 1800);
            var area = Math.Abs(Polygon2.SignedArea(original));
            if (area < 1 || !double.IsFinite(perimeter)) throw new InvalidOperationException("楼板过小或轮廓异常。");
            var minEdge = 3 * cell;
            // A corner costs the integrated squared error of a four-cell
            // excursion over one metre. Use a smaller penalty on small slabs.
            var penalty = Math.Pow(4 * cell, 2) * Math.Min(1, area / 50);
            var first = Enumerable.Range(0, original.Length).MaxBy(i => original[i].Y - original[i].X);
            var samples = new List<Sample>();
            for (int i = 0; i < original.Length; i++)
            {
                var a = original[(first+i)%original.Length];
                var edge = original[(first+i+1)%original.Length] - a;
                int n = Math.Max(1, (int)Math.Ceiling(edge.Length / step));
                for (int j = 0; j < n; j++)
                    samples.Add(new(a + edge * ((j + .5) / n), edge.Length / n));
            }

            foreach (var cost in new[] { penalty, penalty * .45, penalty * .18 })
            {
                var options = new[] { Solve(samples, 0, cost, minEdge), Solve(samples, 1, cost, minEdge) };
                foreach (var option in options.OrderBy(x => x.Cost))
                {
                    var ring = option.Ring;
                    if (ring.Length > original.Length || !Safe(ring, original, area, minEdge)) continue;
                    return ring;
                }
            }
            throw new InvalidOperationException("无法在保留原有板面范围和凹角的同时规整，请在建模视图核对。");
        }

        // Partition the cyclic arc-length samples into alternating horizontal
        // and vertical runs. For any interval the least-squares line is its
        // length-weighted mean. Accumulate moments to avoid fitting each
        // interval separately, then intersect consecutive lines at corners.
        static Candidate Solve(List<Sample> p, int last, double penalty, double minEdge)
        {
            int n = p.Count;
            var table = new FitLine[n+1,2];
            var none = new FitLine(double.PositiveInfinity, 0, -1);
            table[0,1-last] = none;
            for (int j = 1; j <= n; j++)
            {
                table[j,0] = table[j,1] = none;
                double length = 0, x = 0, y = 0, xx = 0, yy = 0;
                for (int i = j - 1; i >= 0; --i)
                {
                    var (point, w) = p[i];
                    length += w;
                    x += point.X*w; y += point.Y*w;
                    xx += point.X*point.X*w; yy += point.Y*point.Y*w;
                    if (length < minEdge) continue;
                    double h = table[i,1].Cost + penalty + yy - y*y/length;
                    double v = table[i,0].Cost + penalty + xx - x*x/length;
                    if (h < table[j,0].Cost) table[j,0] = new(h, y / length, i);
                    if (v < table[j,1].Cost) table[j,1] = new(v, x / length, i);
                }
            }
            if (!double.IsFinite(table[n,last].Cost)) return new(double.PositiveInfinity, []);
            var points = new List<Vec2>();
            for (int end = n, direction = last; end > 0; direction = 1-direction)
            {
                var line = table[end,direction];
                var prior = line.Start == 0 ? table[n,last] : table[line.Start,1-direction];
                points.Add(direction == 0 ? new(prior.Position, line.Position) : new(line.Position, prior.Position));
                end = line.Start;
            }
            points.Reverse();
            return new(table[n,last].Cost, [.. points]);
        }

        // Compare the actual footprints. Equal areas alone can conceal a
        // bridged recess on one side and missing floor on the other side.
        public static bool Safe(Vec2[] ring, Vec2[] source, double originalArea, double minEdge)
        {
            if (ring.Length < 3 || originalArea <= 0) return false;
            var area = Polygon2.SignedArea(ring);
            if (Math.Abs(area - originalArea) > .04 * originalArea) return false;
            for (int i = 0; i < ring.Length; i++)
            {
                var a = ring[i];
                var b = ring[(i+1)%ring.Length];
                if ((b-a).Length < minEdge) return false;
                for (int j=i+2; j<ring.Length; ++j)
                {
                    if (i==0 && j==ring.Length-1) continue;
                    if (Polyline2.SegmentsDistance(a, b, ring[j], ring[(j+1)%ring.Length]) < 1e-5) return false;
                }
            }
            var edges = new List<RegionBooleans.Seg>();
            void Add(Vec2[] pts, int operand)
            {
                for (int i=0; i<pts.Length; i++) edges.Add(new(pts[i], pts[(i+1)%pts.Length], 0, operand));
            }
            Add(source, 0);
            Add(ring, 1);
            double overlap = RegionBooleans.Apply(edges, 2, RegionBooleans.Op.Intersect).Sum(r =>
                Math.Abs(Polygon2.SignedArea(r.Outer.Pts)) - r.Holes.Sum(h => Math.Abs(Polygon2.SignedArea(h.Pts))));
            return originalArea + area - 2 * overlap <= .10 * originalArea;
        }
    }
}
