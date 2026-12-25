using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;
using Lapin.Scan;

namespace Studio;

internal sealed partial class Worker
{
    // These checks add evidence to scan.deviation. They never move, resize or discard an element.
    sealed class Quality
    {
        readonly IModelView model;
        readonly double tolerance;
        readonly List<Surface> surfaces = [];
        readonly List<Wall> walls = [];
        sealed record Surface(double Z, Vec2[] Ring, bool Ceiling);
        sealed record Wall(string Id, PathCurve Axis, double HalfWidth, double Base, double Top);

        public Quality(Session session, Dictionary<string, string> keys, double tolerance)
        {
            model = session.Model;
            this.tolerance = tolerance;
            foreach (var w in model.OfClass(IfcClass.Wall))
            {
                var axis = PathCurve.Of(w);
                if (axis.IsArc) continue;
                var shape = Shape(model, w);
                walls.Add(new(w.Id, axis, (Json.Number(shape["thickness"]) ?? 0) / 2, Number(shape["base"]), Number(shape["top"])));
            }
            // Only a measured top face can be a floor reference. An inferred opposite
            // side of a one-sided slab is not another independent observation.
            foreach (var slab in model.OfClass(IfcClass.Slab))
            {
                var scan = MeasurementOf(slab);
                // The measured ceiling/floor remains at its surveyed Z even
                // when the model's slab has been moved vertically.
                if (scan?["acceptedPosition"]?["outline"] is not JsonArray outline) continue;
                var current = Shape(model, slab)["outline"];
                if (!JsonNode.DeepEquals(current, outline) &&
                    !JsonNode.DeepEquals(current, slab.Attrs[RegularizedOutline])) continue;
                // Fitting straight edges must not turn an added patch of
                // modelled area into survey evidence for a wall or column.
                Vec2[] ring = [.. outline.Select(p => new Vec2(Number(p![0]), Number(p[1])))];
                if (ring.Length < 3) continue;
                if (Json.Number(scan["top"]) is { } top) surfaces.Add(new(top, ring, false));
                if (Json.Number(scan["bottom"]) is { } bottom) surfaces.Add(new(bottom, ring, true));
            }
            FindOverlaps(session, keys);
        }

        // Minimum plan distance from a segment to a scanned polygon. A column is
        // represented by a segment of zero length at its location.
        static double PlanGap(Vec2 a, Vec2 b, Vec2[] ring)
        {
            if (Polygon2.Inside([ring], a)) return 0;
            var gap = double.PositiveInfinity;
            for (int i = 0; i < ring.Length && gap > 0; ++i)
                gap = Math.Min(gap, Polyline2.SegmentsDistance(a, b, ring[i], ring[(i + 1) % ring.Length]));
            return gap;
        }

        public (List<string> Warnings, JsonObject Evidence, string[] OverlapKeys) Review(Entity e)
        {
            var warnings = new List<string>();
            var data = new JsonObject();
            var shape = Shape(model, e);
            var scan = MeasurementOf(e);
            ThicknessEvidence(e, shape, data);
            var resolution = Math.Max(tolerance, Json.Number(scan?["voxel"]) ?? 0);
            void Metres(string name, double value) => data[name] = Math.Round(value, 4);

            if (scan?["box"] is JsonArray box && scan["voxel"] != null)
            {
                var faces = new List<string>();
                var voxel = Number(scan["voxel"]);
                void Edge(string name, int axis, JsonNode? coordinate, JsonNode? corrected = null)
                {
                    if (Json.Number(coordinate) is not { } value) return;
                    if (Math.Abs((Json.Number(corrected) ?? value) - Number(box[axis])) <= voxel) faces.Add(name);
                }
                // Test XY independently of height. Retain the survey's cut
                // ends and check the model's current ends after a translation.
                foreach (var p in new[] { scan["start"], scan["end"], shape["start"], shape["end"] }.OfType<JsonArray>())
                {
                    Edge("xMin", 0, p[0]); Edge("xMax", 3, p[0]);
                    Edge("yMin", 1, p[1]); Edge("yMax", 4, p[1]);
                }
                Edge("zMin", 2, scan["base"] ?? scan["bottom"], shape["base"] ?? shape["bottom"]);
                Edge("zMax", 5, scan["top"] ?? scan["head"], shape["top"] ?? shape["head"]);
                if (faces.Count != 0)
                {
                    data["clipFaces"] = Strings(faces.Distinct());
                    if (faces.Contains("zMax")) warnings.Add("上缘贴近任务范围上界，请核对实际顶标高");
                    if (faces.Contains("zMin")) warnings.Add("下缘贴近任务范围下界，请核对实际底标高");
                    if (faces.Any(f => !f.StartsWith('z'))) warnings.Add("端点贴近框选边界，请核对范围外的延伸");
                }
            }

            if (e.Class == IfcClass.Slab && scan != null)
            {
                var corners = Slabs.Corners(e);
                data["outlineEdges"] = corners.Count;
                if (corners.Count > 1)
                    Metres("shortestEdge", corners.Select((v, i) => (v - corners[(i + 1) % corners.Count]).Length).Min());
                if (Json.Number(shape["thickness"]) is { } thickness)
                {
                    Metres("slabThickness", thickness);
                    if (scan["thickness"] == null && (scan["top"] != null || scan["bottom"] != null))
                    {
                        var side = scan["top"] != null ? "top" : "bottom";
                        var assumed = scan["overrides"]?["thickness"] == null &&
                            Json.Number(scan["modelThickness"]) is { } original && Math.Abs(original - thickness) < 1e-6;
                        data["observedSide"] = side;
                        var face = side == "top" ? "上" : "下";
                        var source = assumed ? "采用类型值" : "仍需核实";
                        warnings.Add($"原始点云仅见板{face}表面，板厚 {thickness * 1000:0} mm {source}");
                    }
                }
            }

            if (e.Class == IfcClass.OpeningElement && (bool?)scan?["weakOpening"] == true)
            {
                data["weakOpening"] = true;
                if (Json.Number(scan["deviation"]?["p95"]) is { } p95) Metres("detectP95", p95);
                warnings.Add("未测得洞口贯通、进深或门窗框，拟合误差超过默认复测半径");
            }
            if (e.Class is IfcClass.Door or IfcClass.Window && model.Get(Text(shape, "host")) is { } host &&
                Openings.SpecOf(model, e.Id) is { NoFrame: not true } spec && Json.Number(Shape(model, host)["thickness"]) is { } width)
            {
                // Offset measures the frame centre relative to the centre of the wall.
                // This excludes handles, sills and trim which may deliberately project.
                var depth = spec.Frameless?.Glass ?? spec.Frame.Depth;
                var extension = Math.Max(0, Math.Abs(spec.Frame.Offset) + (depth - width) / 2);
                var single = (bool?)MeasurementOf(host)?["single"] == true;
                data["singleFaceHost"] = single;
                Metres("hostThickness", width);
                Metres("frameDepth", depth);
                Metres("frameOffset", spec.Frame.Offset);
                Metres("frameExtension", extension);
                if (extension > tolerance)
                    warnings.Add($"框体超出{(single ? "单面观测的" : "")}宿主墙 {extension * 1000:0} mm，请核对墙厚与框位");
            }

            void Ceiling(Vec2 a, Vec2 b, double radius, double z0, double z1)
            {
                var surface = surfaces.Where(s => s.Ceiling && s.Z > z0 + resolution && PlanGap(a, b, s.Ring) <= radius + resolution)
                    .MinBy(s => Math.Abs(s.Z - z1));
                if (surface == null) return;
                var delta = surface.Z - z1;
                Metres("ceilingZ", surface.Z);
                Metres("ceilingGap", delta);
                if (Math.Abs(delta) <= resolution) return;
                var kind = e.Class == IfcClass.Wall ? "墙" : "柱";
                warnings.Add($"{kind}顶{(delta > 0 ? "低于" : "高于")}邻近实测顶面 {Math.Abs(delta) * 1000:0} mm，请核对标高");
            }

            if (e.Class == IfcClass.Column && shape["at"] is JsonArray point)
            {
                var at = new Vec2(Number(point[0]), Number(point[1]));
                var radius = new Vec2(Number(shape["width"]), Number(shape["depth"])).Length / 2;
                Ceiling(at, at, radius, Number(shape["base"]), Number(shape["top"]));
            }
            if (e.Class == IfcClass.Wall && walls.Find(w => w.Id == e.Id) is { } wall)
            {
                var a = wall.Axis.Start;
                var b = wall.Axis.End;
                Ceiling(a, b, wall.HalfWidth, wall.Base, wall.Top);
                var floorGap = surfaces.Where(s => !s.Ceiling && Math.Abs(s.Z - wall.Base) <= resolution)
                    .Select(s => Math.Max(0, PlanGap(a, b, s.Ring) - wall.HalfWidth)).DefaultIfEmpty(double.PositiveInfinity).Min();
                var wallGap = walls.Where(w => w.Id != e.Id && w.Base < wall.Top && w.Top > wall.Base)
                    .Select(w => Math.Max(0, Polyline2.SegmentsDistance(a, b, w.Axis.Start, w.Axis.End) - w.HalfWidth - wall.HalfWidth))
                    .DefaultIfEmpty(double.PositiveInfinity).Min();
                if (double.IsFinite(floorGap)) Metres("floorGap", floorGap);
                if (double.IsFinite(wallGap)) Metres("wallGap", wallGap);
                if (double.IsFinite(floorGap) && double.IsFinite(wallGap) &&
                    Math.Min(floorGap, wallGap) > Math.Max(ScanModule.DefaultRadius, resolution))
                    warnings.Add($"孤立墙段，距同标高实测地坪 {floorGap:0.00} m，距其他墙 {wallGap:0.00} m");
            }
            if (!overlaps.TryGetValue(e.Id, out var findings)) return (warnings, data, []);
            var ordered = findings.OrderByDescending(f => f.Major).ThenByDescending(f => f.Cut.Area)
                .ThenBy(f => f.Peer, StringComparer.Ordinal).ToArray();
            var first = ordered[0];
            data["overlapPeers"] = Strings(ordered.Select(f => f.Peer));
            data["overlapPeer"] = first.Peer;
            data["overlapSeverity"] = first.Major ? "major" : "review";
            Metres("overlapHeight", first.Height);
            Metres("overlapArea", first.Cut.Area);
            Metres("overlapRatio", first.Cut.Ratio);
            Metres("overlapSectionZ", first.Cut.Z);
            if (first.Length > 0)
            {
                Metres("axisDistance", first.AxisDistance);
                Metres("overlapLength", first.Length);
                Metres("overlapDepth", first.Cut.Area / first.Length);
            }
            foreach (var f in ordered)
            {
                var reason = f.Length > 0 ? $"平行段 {f.Length:0.00} m，平均重叠厚度 {f.Cut.Area / f.Length * 1000:0} mm"
                    : $"截面重叠 {f.Cut.Area:0.00} m²，竖向重合 {f.Height * 1000:0} mm";
                warnings.Add($"与 {f.Peer} {(f.Major ? "大面积重叠" : "局部重叠")}，{reason}");
            }
            return (warnings, data, [.. ordered.Where(f => f.Major).Select(f => f.Peer)]);
        }

        sealed record Body(Entity Entity, Solid[] Solids, Vec3 Min, Vec3 Max);
        sealed record Cut(double Z, double Area, double Ratio, double Perimeter);
        sealed record Contact(string Peer, Cut Cut, double Height, double Length, double AxisDistance, bool Major);
        readonly Dictionary<string, List<Contact>> overlaps = [];

        // Work on the built solids, including joins and openings. Combining all layers
        // of a component into one even-odd operand cancels their common edges.
        static Cut Slice(Body a, Body b, double z)
        {
            var plane = ClipPlane.Through(new Vec3(0, 0, z), Vec3.UnitZ);
            static double Area(List<RegionBooleans.Region> regions) => regions.Sum(r =>
                Math.Abs(Polygon2.SignedArea(r.Outer.Pts)) - r.Holes.Sum(h => Math.Abs(Polygon2.SignedArea(h.Pts))));
            var edges = new List<RegionBooleans.Seg>();
            double Add(Body body, int operand)
            {
                var (_, faces) = SectionCaps.MakeWithFaces(body.Solids, [plane]);
                var part = new List<RegionBooleans.Seg>();
                foreach (var face in faces.SelectMany(x => x))
                    foreach (var ring in face.Loops)
                        for (var i = 0; i < ring.Length; ++i)
                            part.Add(new(face.At(ring[i]).Xy, face.At(ring[(i + 1) % ring.Length]).Xy, 0, 0));
                edges.AddRange(part.Select(e => e with { Operand = operand }));
                return Area(RegionBooleans.Apply(part, 1, RegionBooleans.Op.Union));
            }
            var smaller = Math.Min(Add(a, 0), Add(b, 1));
            if (smaller <= Collisions.Epsilon) return new(z, 0, 0, 0);
            var common = RegionBooleans.Apply(edges, 2, RegionBooleans.Op.Intersect);
            var area = Area(common);
            var perimeter = common.Sum(r => Polygon2.Perimeter(r.Outer.Pts) + r.Holes.Sum(h => Polygon2.Perimeter(h.Pts)));
            return new(z, area, Math.Clamp(area / smaller, 0, 1), perimeter);
        }

        void FindOverlaps(Session session, Dictionary<string, string> keys)
        {
            if (keys.Count == 0) return;
            var cache = new Dictionary<string, Body>();
            Body Built(Entity e)
            {
                if (cache.TryGetValue(e.Id, out var found)) return found;
                var solids = session.Geometry(e.Id)?.Parts.Select(p => p.Solid).ToArray() ?? [];
                var lo = new Vec3(double.PositiveInfinity, double.PositiveInfinity, double.PositiveInfinity);
                var hi = -lo;
                foreach (var s in solids)
                    foreach (var p in s.Vertices) { lo = Collisions.Min(lo, p); hi = Collisions.Max(hi, p); }
                return cache[e.Id] = new(e, solids, lo, hi);
            }
            void Compare(Body a, Body b, double length = 0)
            {
                if (!keys.ContainsKey(a.Entity.Id) && !keys.ContainsKey(b.Entity.Id)) return;
                if (!Collisions.Overlap(a.Min, a.Max, b.Min, b.Max)) return;
                var bottom = Math.Max(a.Min.Z, b.Min.Z);
                var height = Math.Min(a.Max.Z, b.Max.Z) - bottom;
                if (height <= tolerance) return;
                var ha = a.Max.Z - a.Min.Z;
                var hb = b.Max.Z - b.Min.Z;
                var major = height >= Math.Min(ha, hb) / 2;
                double axisDistance = 0, minWidth = 0;
                if (length > 0)
                {
                    var wa = walls.First(w => w.Id == a.Entity.Id);
                    var wb = walls.First(w => w.Id == b.Entity.Id);
                    // Exclude an end joint even when its mitre crosses a neighbour's axis.
                    if (length <= 2 * (wa.HalfWidth + wb.HalfWidth)) return;
                    var start = Math.Max(0, Math.Min(wa.Axis.Project(wb.Axis.Start), wa.Axis.Project(wb.Axis.End)));
                    axisDistance = wb.Axis.Distance(wa.Axis.PointAt(start + length / 2));
                    minWidth = 2 * Math.Min(wa.HalfWidth, wb.HalfWidth);
                    major &= length >= Math.Min(wa.Axis.Length, wb.Axis.Length) / 2;
                }

                // Require material at two of three interior levels. One lintel over
                // an opening or a single layer's projecting edge is insufficient.
                var cuts = new[] { 0.25, 0.50, 0.75 }.Select(f => Slice(a, b, bottom + f * height)).ToArray();
                var cut = cuts.OrderBy(c => c.Area).ElementAt(1);
                if (cut.Area <= tolerance * tolerance || 2 * cut.Area <= tolerance * cut.Perimeter) return;
                if (length > 0)
                {
                    if (cut.Area / length <= tolerance) return;
                    major &= cut.Area / length >= minWidth / 2;
                }
                else if (cut.Area <= Math.Pow(Math.Max(ha, hb), 2)) return;
                major &= cuts.Count(c => c.Ratio >= 0.5) >= 2;
                void Record(Entity self, Entity other)
                {
                    if (!keys.ContainsKey(self.Id)) return;
                    if (!overlaps.TryGetValue(self.Id, out var list)) overlaps[self.Id] = list = [];
                    list.Add(new(keys.GetValueOrDefault(other.Id, "previous:" + other.Id), cut, height, length, axisDistance, major));
                }
                Record(a.Entity, b.Entity);
                Record(b.Entity, a.Entity);
            }
            // Lapin's own broad phase excludes curved, nonparallel, end-to-end,
            // face-to-face and different-storey walls before any solid sections.
            foreach (var pair in WallOverlaps.Pairs(model))
                if (keys.ContainsKey(pair.A.Id) || keys.ContainsKey(pair.B.Id))
                    Compare(Built(pair.A), Built(pair.B), pair.Length);
            // scan.accept can move an endpoint to meet a corner. Its small turn can
            // exceed Lapin's parallel-angle limit even if the two axes diverge by
            // less than one measurement tolerance over the whole shorter wall.
            var nativeLimit = Math.Sin(WallOverlaps.MaxAngleDegrees * Math.PI / 180);
            foreach (var a in walls.Where(w => keys.ContainsKey(w.Id)))
                foreach (var b in walls)
                {
                    if (keys.ContainsKey(b.Id) && string.CompareOrdinal(a.Id, b.Id) >= 0) continue;
                    if (a.Base >= b.Top || b.Base >= a.Top) continue;
                    var sine = Math.Abs(Vec2.Cross(a.Axis.TangentAt(0), b.Axis.TangentAt(0)));
                    var drift = sine * Math.Min(a.Axis.Length, b.Axis.Length);
                    if (sine <= nativeLimit || drift > Math.Min(tolerance, Math.Min(a.HalfWidth, b.HalfWidth))) continue;
                    var t0 = a.Axis.Project(b.Axis.Start);
                    var t1 = a.Axis.Project(b.Axis.End);
                    var start = Math.Max(0, Math.Min(t0, t1));
                    var end = Math.Min(a.Axis.Length, Math.Max(t0, t1));
                    if (end - start <= WallOverlaps.MinLength) continue;
                    if (b.Axis.Distance(a.Axis.PointAt((start + end) / 2)) >= a.HalfWidth + b.HalfWidth) continue;
                    if (Spatial.StoreyOf(model, a.Id)?.Id != Spatial.StoreyOf(model, b.Id)?.Id) continue;
                    Compare(Built(model.Get(a.Id)!), Built(model.Get(b.Id)!), end - start);
                }
            if (!model.OfClass(IfcClass.Slab).Any(s => keys.ContainsKey(s.Id))) return;
            var slabs = model.OfClass(IfcClass.Slab).Select(Built).OrderBy(s => s.Min.Z).ToArray();
            for (int i = 0; i < slabs.Length; i++)
                for (int j = i + 1; j < slabs.Length && slabs[j].Min.Z < slabs[i].Max.Z; j++)
                    Compare(slabs[i], slabs[j]);
        }
    }
}
