using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;
using Lapin.Structure;

namespace Studio;

internal sealed partial class Worker
{
    static (double Offset, double Height) Elevations(IModelView model, Entity e, JsonObject fields)
    {
        var z = Spatial.Base(model, e);
        var bottom = Json.Number(fields["base"]) ?? z;
        var top = Json.Number(fields["top"]) ?? (z + (e.Class == IfcClass.Column ? Columns.Spec(model, e).Height : Walls.HeightOf(model, e)));
        if (top - bottom <= 0.05) throw new ArgumentException("墙或柱的顶面应高于底面至少 50 mm。");
        if (AttachRelations.Of(model, e.Id, Attachments.Top).Any() || AttachRelations.Of(model, e.Id, Attachments.Bottom).Any())
            throw new InvalidOperationException("有附着约束的构件请在建模视图调整。");
        return (e.Num("baseOffset") + (bottom - z), top - bottom);
    }

    void RepairColumn(Entity e, JsonObject fields)
    {
        if (ColumnLean.Of(session.Model, e) != null) throw new InvalidOperationException("试修标高仅支持直柱。");
        var (offset, height) = Elevations(session.Model, e, fields);
        // structure.updateColumn handles XY/rotation only. The native column
        // reads its instance height first, then its type and storey defaults.
        session.Edit("Adjust column elevations", edit =>
        {
            var attrs = e.CloneAttrs();
            attrs["baseOffset"] = offset;
            attrs["height"] = height;
            edit.Replace(e.With(attrs: attrs));
        });
    }

    static double Anchor(Openings.WallFrame frame, JsonObject? scan)
    {
        if ((bool?)scan?["single"] != true) return frame.Centre;
        // scan.accept places the measured plane on the left. A wall reversed
        // in the editor keeps that physical plane on its new right side.
        if (scan["start"] is not JsonArray a || scan["end"] is not JsonArray b)
            throw new InvalidDataException("单面墙缺少原始方向，无法确定实测面。");
        double dot = (Number(b[0]) - Number(a[0])) * frame.Dir.X + (Number(b[1]) - Number(a[1])) * frame.Dir.Y;
        if (Math.Abs(dot) < 1e-6) throw new InvalidDataException("无法确定单面墙修订后的朝向。");
        return dot > 0 ? frame.YMax : frame.YMin;
    }

    // A second detection sees the original survey, not the wall axis moved by
    // a thickness correction, nor the corrected top of a short column. Use
    // the original observation for duplicate matching only if the built face
    // is still there. This comparison never writes back to either record.
    JsonObject ReferenceForDetection(Entity e, JsonObject record)
    {
        if ((bool?)record["refined"] != true || MeasurementOf(e) is not { } scan) return record;
        var m = session.Model;
        var comparison = Shape(m, e);
        // Replaying the same scan should not add a second slab. This link
        // expires if the fitted boundary or its original elevation changed.
        if (e.Class == IfcClass.Slab && e.Attrs[RegularizedOutline] is JsonArray fitted &&
            JsonNode.DeepEquals(comparison["outline"], fitted) &&
            Json.Number(scan["acceptedPosition"]?["top"]) is { } acceptedTop &&
            Math.Abs(acceptedTop - Slabs.Top(m, e)) < 1e-6) return scan;
        if (e.Class is IfcClass.Wall or IfcClass.Column && scan["top"] != null)
        {
            // SameLocation still requires matching bases and a matching plan.
            comparison["top"] = scan["top"]!.DeepClone();
            comparison["height"] = scan["height"]?.DeepClone();
        }
        if (e.Class == IfcClass.Wall && (bool?)scan["single"] == true)
        {
            var frame = Openings.FrameOf(m, e);
            var shift = frame.Left * Anchor(frame, scan);
            var a = Walls.Start(e) + shift;
            var b = Walls.End(e) + shift;
            comparison["start"] = XY(a.X, a.Y);
            comparison["end"] = XY(b.X, b.Y);
        }
        if (comparison["host"] is { } host && m.Get((string)host!) is { } wall &&
            MeasurementOf(wall) is { } origin && (bool?)origin["single"] == true)
        {
            var hole = e.Class == IfcClass.OpeningElement ? e : Openings.OpeningOf(m, e.Id)!;
            var location = Openings.Place(m, hole);
            var frame = Openings.FrameOf(m, wall, location.Along);
            var point = frame.At(location.Along, Anchor(frame, origin), 0);
            comparison["at"] = XY(point.X, point.Y);
        }
        return SameLocation(scan, comparison) ? scan : record;
    }

    void RepairWall(Entity wall, JsonObject fields, Dictionary<string, double> offsets)
    {
        var m = session.Model;
        var id = wall.Id;
        var old = Openings.FrameOf(m, wall);
        var end = Walls.End(wall);
        if (PathCurve.Of(wall).IsArc || WallLean.Shaped(m, wall) || old.KMin != 0 || old.KMax != 0)
            throw new InvalidOperationException("自动试修仅支持等厚、竖直的直墙。");
        foreach (var p in Openings.PlacedOn(m, id))
            if (previous.ContainsKey(p.Fill?.Id ?? p.Opening.Id))
                throw new InvalidOperationException("宿主墙上含有正式基底开口，无法独立试修。");

        var command = new JsonObject { ["id"] = id };
        if (fields.ContainsKey("base") || fields.ContainsKey("top"))
        {
            if (WallTop.Of(wall) != null) throw new InvalidOperationException("不能解除已设置的墙顶约束。");
            var (offset, height) = Elevations(m, wall, fields);
            command["baseOffset"] = offset;
            command["height"] = height;
        }
        double translate = Json.Number(fields["shift"]) ?? 0;
        if (Json.Number(fields["thickness"]) is { } thickness && Math.Abs(thickness - (old.YMax - old.YMin)) > 1e-7)
        {
            var measured = MeasurementOf(wall);
            var frames = Openings.PlacedOn(m, id).Where(o => o.Fill != null && o.Spec is { NoFrame: not true })
                .Select(o => (Id: o.Fill!.Id, Offset: o.Spec!.Frame.Offset, Sign: o.Fill!.Bool("flipSide") ? -1 : 1)).ToArray();
            Run("architecture.setWallThickness", new() { ["ids"] = Strings([id]), ["thickness"] = thickness });
            var next = Openings.FrameOf(m, m.Get(id)!);
            var compensation = Anchor(old, measured) - Anchor(next, measured);
            translate += compensation;
            var centreShift = compensation + next.Centre - old.Centre;
            foreach (var frame in frames)
                offsets[frame.Id] = frame.Offset + frame.Sign * centreShift;
        }
        var start = old.Start + old.Left * translate;
        end += old.Left * translate;
        var joins = Joins.Of(m, id).ToDictionary(r => r.Id, r => Joins.Compute(m, r, session.Catalog, out _));
        if (command.Count > 1) Run("architecture.updateWall", command);
        var current = m.Get(id)!;
        if ((start - Walls.Start(current)).Length > 1e-9 || (end - Walls.End(current)).Length > 1e-9)
        {
            // The grip command either drags its neighbour or snaps this end
            // back. Translate both axis points rigidly and let the native
            // join solver recompute the cut, without changing either joint.
            session.Edit("Translate wall axis", edit =>
            {
                var attrs = current.CloneAttrs();
                attrs["start"] = XY(start.X, start.Y);
                attrs["end"] = XY(end.X, end.Y);
                edit.Replace(current.With(attrs: attrs));
            });
        }
        foreach (var (relation, prior) in joins)
            if (m.GetRelation(relation) is not { } joint || prior == null ||
                Joins.Compute(m, joint, session.Catalog, out _) is not { } after ||
                after.A.Connection != prior.A.Connection || after.B.Connection != prior.B.Connection ||
                previous.ContainsKey(Joins.Other(joint, id)))
                throw new InvalidOperationException($"试修将影响 {refineKeys[id]} 的墙端连接，已撤销。");
        var moved = m.Get(id)!;
        if ((start - Walls.Start(moved)).Length > 1e-6 || (end - Walls.End(moved)).Length > 1e-6)
            throw new InvalidOperationException($"试修无法保持 {refineKeys[id]} 的端点与实测面，已撤销。");
    }

    void RepairFrame(Entity fill, JsonObject? fields, double offset)
    {
        var m = session.Model;
        var id = fill.Id;
        if (Openings.SpecOf(m, id) is not { NoFrame: not true, Frameless: null } spec)
            throw new InvalidOperationException("试修框体需要有框门窗。");
        if (Json.Number(fields?["frameDepth"]) is { } depth && Math.Abs(depth - spec.Frame.Depth) > 1e-7)
        {
            var opening = Openings.OpeningOf(m, id);
            if (opening == null || opening.Attrs[Openings.HoleWidthKey] != null || opening.Attrs[Openings.HoleHeightKey] != null ||
                opening.Attrs[Openings.FillOffsetKey] != null)
                throw new InvalidOperationException("请在建模视图调整自定义洞口的门窗框。");
            // Duplicate the unpositioned, unsized type. Editing the shared type
            // would silently change every other occurrence in the model.
            var original = m.RelatingOf(id, IfcClass.RelDefinesByType);
            var raw = JoinerySpec.From(original?.Attrs["spec"]) ?? throw new InvalidDataException("找不到门窗类型。");
            var copy = raw with { Name = $"{raw.Name} · {depth * 1000:0.###} mm", Frame = raw.Frame with { Depth = depth } };
            var type = Run("architecture.createJoineryType", new() { ["spec"] = copy.ToJson() });
            Run("architecture.setJoineryType", new() { ["ids"] = Strings([id]), ["typeId"] = Text(type, "id") });
        }
        var desired = Json.Number(fields?["frameOffset"]) ?? offset;
        if (Math.Abs(Openings.SpecOf(m, id)!.Frame.Offset - desired) > 1e-8)
            Run("architecture.setJoineryPosition", new()
            {
                ["ids"] = Strings([id]), ["from"] = "centre", ["distance"] = -desired
            });
        if (Math.Abs(Openings.SpecOf(m, id)!.Frame.Offset - desired) > 1e-6)
            throw new InvalidOperationException($"试修未能保持 {refineKeys[id]} 的实际框位。");
    }
}
