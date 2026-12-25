using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // A newly discovered opening is a separate, unclassified hypothesis. It
    // must be made in an isolated trial, never during detection or acceptance.
    object ProposeOpening(JsonObject request)
    {
        var m = session.Model;
        string key = Text(request, "key"), hostKey = Text(request, "hostKey");
        if (request.Any(field => field.Key is not ("op" or "key" or "hostKey" or "along" or "width" or "bottom" or "head")))
            throw new ArgumentException("试建仅接受矩形净口的位置和尺寸。");
        if (key.Length is < 1 or > 80 || !char.IsAsciiLetter(key[0]) ||
            key.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-') || key is "constructor" or "prototype" ||
            candidates.ContainsKey(key) || previous.Values.Any(record => (string?)record["key"] == key))
            throw new ArgumentException("请提供未使用的有效试建编号。");
        if (!candidates.TryGetValue(hostKey, out var c) || !refineKeys.TryGetValue(Text(c, "id"), out var allowed) ||
            allowed != hostKey || m.Get(Text(c, "id")) is not { Class: IfcClass.Wall } wall)
            throw new InvalidOperationException("仅可在 refine:true 副本中使用本轮墙体试建洞口。");

        double Dimension(string field) => request[field]?.GetValueKind() == JsonValueKind.Number &&
            Json.Number(request[field]) is { } n && double.IsFinite(n)
            ? n : throw new ArgumentException($"{field} 需要有限数值，单位为米。");
        var along = Dimension("along");
        var width = Dimension("width");
        var bottom = Dimension("bottom");
        var head = Dimension("head");
        var frame = Openings.FrameOf(m, wall, along);
        var axis = PathCurve.Of(wall);
        if (axis.IsArc || WallLean.Shaped(m, wall) || frame.KMin != 0 || frame.KMax != 0)
            throw new InvalidOperationException("洞口试建仅支持等厚竖直直墙。");
        var x0 = along - width / 2;
        var x1 = along + width / 2;
        var height = head - bottom;
        var sill = bottom - frame.Base;
        if (width <= 0 || height <= 0 || x0 <= 0 || x1 >= axis.Length ||
            sill < -1e-9 || head > frame.Base + Walls.HeightOf(m, wall) + 1e-9)
            throw new ArgumentException("洞口尺寸或位置超出当前宿主墙。");
        Openings.CheckFits(m, wall, along, sill, width, height, alone: true);
        foreach (var p in Openings.PlacedOn(m, wall.Id))
            if (Math.Abs(p.Along - along) <= (p.Width + width) / 2 + Collisions.Epsilon &&
                p.Sill <= sill + height + Collisions.Epsilon && sill <= p.Sill + p.Height + Collisions.Epsilon)
                throw new ArgumentException("试建位置与已有开口相交或相接。");

        Progress(.1, "核对净口与原生墙体、柱梁和相邻构件的位置");
        Vec2 Point(double x, double y) => frame.At(x, y, 0).Xy;
        var cut = Prism.ExtrudeFootprint([Point(x0, frame.YMin), Point(x1, frame.YMin),
            Point(x1, frame.YMax), Point(x0, frame.YMax)], bottom, height)
            ?? throw new ArgumentException("净口体积无效。");
        var booleans = session.Catalog.Get<ISolidBooleans>()
            ?? throw new InvalidOperationException("缺少原生实体相交检查，未试建。");
        var box = Measure.Bounds(cut)!.Value;
        // Match Lapin's native OpeningClashes tolerance for face contact.
        const double contact = 1e-8;
        double Intersection(Entity e)
        {
            double volume = 0;
            var parts = session.Geometry(e.Id)?.Parts;
            if (parts == null || parts.Count == 0) throw new InvalidOperationException($"无法核对 {e.Name} 的实体。");
            foreach (var part in parts)
            {
                var solid = part.Solid;
                if (Measure.Bounds(solid) is not { } other || !Collisions.Overlap(box.Min, box.Max, other.Min, other.Max)) continue;
                if (booleans.Intersection(cut, solid) is { } shared) volume += Measure.Volume(shared);
            }
            return volume;
        }
        var all = Reviewable(m);
        foreach (var e in all.Values)
        {
            if (e.Id == wall.Id || e.Class == IfcClass.OpeningElement) continue;
            if (Intersection(e) > contact)
                throw new InvalidOperationException($"净口与 {refineKeys.GetValueOrDefault(e.Id) ?? "previous:" + e.Id} 的实体相撞，未试建。");
        }
        if (Intersection(wall) < Measure.Volume(cut) - contact)
            throw new InvalidOperationException("拟建净口未完全落在现有墙体实体内。");

        var old = all.ToDictionary(pair => pair.Key, pair => Shape(m, pair.Value));
        string? added = null;
        List<JsonObject> rows;
        session.Begin("Propose a bare wall opening");
        try
        {
            session.Edit("Cut a rectangular opening", edit =>
            {
                var hole = Openings.AddBare(edit, wall, along, sill, width, height);
                added = hole.Id;
                var attrs = hole.CloneAttrs();
                var record = Shape(edit.Model, hole);
                record["key"] = key;
                record["hostKey"] = hostKey;
                record["modelKind"] = "opening";
                record["along"] = along;
                record["proposal"] = true;
                record["confidence"] = 0.0;
                record["notes"] = new JsonArray("根据局部点云试建的矩形裸洞口，需人工核实贯通性、边界和用途。");
                record["acceptedPosition"] = PositionOf(record);
                attrs[Evidence] = record;
                edit.Replace(hole.With(attrs: attrs));
            });
            if (added == null || m.Get(added) is not { } created || Openings.WallOf(m, added)?.Id != wall.Id ||
                Openings.FillOf(m, added) != null || Intersection(wall) > contact)
                throw new InvalidOperationException("无法验证原生净口贯通，已撤销。");
            var location = Openings.Place(m, created);
            if (Math.Abs(location.Along - along) > 1e-6 || Math.Abs(location.Width - width) > 1e-6 ||
                Math.Abs(location.Sill - sill) > 1e-6 || Math.Abs(location.Height - height) > 1e-6 ||
                !Reviewable(m).Keys.ToHashSet().SetEquals(old.Keys.Append(added)))
                throw new InvalidOperationException("试建位置与目标不符，已撤销。");
            foreach (var (id, shape) in old)
                if (!JsonNode.DeepEquals(shape, Shape(m, m.Get(id)!)))
                    throw new InvalidOperationException("试建带动其他构件，已撤销。");
            refineKeys.Add(added, key);
            rows = RefinedShapes();
            session.Commit();
        }
        catch
        {
            if (session.StepOpen) session.Rollback();
            if (added != null) refineKeys.Remove(added);
            throw;
        }
        PublishShapes(rows);
        checkedModel = false;
        Progress(1, "已在副本中试建裸洞口，需复测与人工审查");
        return new { candidates = candidates.Values.ToArray(), elements = made };
    }
}
