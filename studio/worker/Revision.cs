using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // Human review is the only operation allowed to remove or reclassify
    // elements. It cannot be reached through the automatic repair allowlist.
    sealed record Revision(Dictionary<string, string> Omitted, Dictionary<string, string> Conversions)
    {
        public HashSet<string> Regularize { get; } = [];
    }

    object Revise(JsonObject request)
    {
        if (refineKeys.Count == 0 || request["changes"] is not JsonObject { Count: > 0 } changes)
            throw new ArgumentException("人工修订需要 refine:true、本轮可修改的构件和 changes。");
        var changeset = new Revision(new(), new());
        var sizes = new JsonObject();
        foreach (var (key, input) in changes)
        {
            if (!candidates.TryGetValue(key, out var row) || input is not JsonObject patch)
                throw new ArgumentException($"不能修订 {key}，请指定本轮草稿中的构件。");
            var kind = Text(row, "kind");
            var id = Text(row, "id");
            var size = new JsonObject();
            foreach (var (name, value) in patch)
            {
                switch (name)
                {
                    case "omit" when value?.GetValueKind() is JsonValueKind.True or JsonValueKind.False:
                        if ((bool)value!) changeset.Omitted[id] = "根据人工审查意见排除";
                        break;
                    case "comment" when value?.GetValueKind() == JsonValueKind.String:
                        // Comments live with the review, never in the geometry.
                        break;
                    case "regularize" when kind == "slab" && value?.GetValueKind() is JsonValueKind.True or JsonValueKind.False:
                        if ((bool)value!) changeset.Regularize.Add(id);
                        break;
                    case "kind" when IsOpening(kind) && value?.GetValueKind() == JsonValueKind.String && IsOpening((string)value!):
                        if ((string)value! != kind) changeset.Conversions[id] = (string)value!;
                        break;
                    case "thickness" when kind is "wall" or "slab":
                    case "top" when kind is "wall" or "slab" or "column":
                    case "base" when kind is "wall" or "column":
                        if (value?.GetValueKind() != JsonValueKind.Number || !double.IsFinite(Number(value)))
                            throw new ArgumentException($"{key} 的 {name} 必须是有限数值。");
                        size[name] = value.DeepClone();
                        break;
                    default: throw new ArgumentException($"{key} 不支持人工修订参数 {name}。");
                }
            }
            if (size.Count > 0 && !changeset.Omitted.ContainsKey(id)) sizes[key] = size;
        }
        foreach (var row in made)
        {
            if ((string?)row["host"] is not { } host || !changeset.Omitted.ContainsKey(host)) continue;
            changeset.Omitted.TryAdd(Text(row, "id"), $"宿主墙 {refineKeys[host]} 已排除，随墙移除");
        }
        foreach (var id in changeset.Omitted.Keys) changeset.Conversions.Remove(id);
        var edits = sizes.Count == 0 ? new Dictionary<string, JsonObject>()
            : ReadEdits(new JsonObject { ["edits"] = sizes }, manual: true);
        foreach (var id in changeset.Regularize)
        {
            if (changeset.Omitted.ContainsKey(id)) throw new ArgumentException("同一块板不能同时排除和规整。");
            edits.TryAdd(id, new JsonObject());
        }
        return ApplyChanges(edits, changeset);
    }

    void ApplyRevision(Revision revision, List<object> skipped)
    {
        var model = session.Model;
        var removed = new HashSet<string>();
        foreach (var (id, reason) in revision.Omitted)
        {
            var key = refineKeys[id];
            var e = model.Get(id)!;
            if (e.Class == IfcClass.Wall && (Joins.Of(model, id).Any(r => previous.ContainsKey(Joins.Other(r, id))) ||
                Openings.PlacedOn(model, id).Any(p => previous.ContainsKey(p.Fill?.Id ?? p.Opening.Id))))
                throw new InvalidOperationException($"排除 {key} 会影响正式基底，请通过建模视图复核。");
            if (IsOpening(KindOf(e)!) && (string?)candidates[key]["host"] is { } host && previous.ContainsKey(host))
                throw new InvalidOperationException($"排除 {key} 会改变正式基底墙上的开口。");
            removed.Add(id);
            if (Openings.OpeningOf(model, id) is { } opening) removed.Add(opening.Id);
            skipped.Add(new { key, reason });
            refineKeys.Remove(id);
        }
        if (removed.Count > 0) Run("element.delete", new() { ["ids"] = Strings(removed) });
        foreach (var (id, kind) in revision.Conversions) ConvertOpening(model.Get(id)!, kind);
        foreach (var id in revision.Regularize) RegularizeSlab(model.Get(id)!);
    }

    void ConvertOpening(Entity e, string kind)
    {
        var m = session.Model;
        var key = refineKeys[e.Id];
        var hole = e.Class == IfcClass.OpeningElement ? e : Openings.OpeningOf(m, e.Id)!;
        var wall = Openings.WallOf(m, hole.Id)!;
        var placed = Openings.Place(m, hole);
        if (hole.Attrs["shape"] != null || hole.Attrs[Openings.HoleWidthKey] != null || hole.Attrs[Openings.HoleHeightKey] != null ||
            hole.Attrs[Openings.FillOffsetKey] != null || placed.Spec?.Shape != null)
            throw new InvalidOperationException($"{key} 为自定义洞口，请在建模视图转换。");

        // A conversion explicitly replaces this fill and hole. Keep their
        // wall, station, sill and clear dimensions, with no type-size snapping.
        var ids = new[] { e.Id, hole.Id }.Distinct();
        Run("element.delete", new() { ["ids"] = Strings(ids) });
        Entity next = null!;
        session.Edit("Reclassify opening", edit =>
        {
            if (kind == "opening")
                next = Openings.AddBare(edit, wall, placed.Along, placed.Sill, placed.Width, placed.Height);
            else
            {
                var name = $"Studio {kind} {placed.Width*1000:0.###} × {placed.Height*1000:0.###}";
                var spec = kind == "door" ? JoinerySpec.DefaultDoor(name) : JoinerySpec.DefaultWindow(name);
                if (kind == "window" && placed.Width < 0.8)
                    spec = spec with { Columns = [1], Panels = [spec.Panels[0]] };
                spec = spec with { Width = placed.Width, Height = placed.Height, SillHeight = placed.Sill };
                if (placed.Spec is { NoFrame: not true, Frameless: null } prior)
                    spec = spec with { Frame = spec.Frame with { Depth = prior.Frame.Depth, Offset = prior.Frame.Offset } };
                var type = Openings.CreateType(edit, spec);
                next = Openings.AddFill(edit, wall, type, placed.Along, placed.Sill);
            }
            var attrs = next.CloneAttrs();
            if (kind != "opening" && placed.Fill != null)
            {
                attrs["flipHand"] = placed.Fill.Bool("flipHand");
                attrs["flipSide"] = placed.Fill.Bool("flipSide");
            }
            attrs[Evidence] = e.Attrs[Evidence]!.DeepClone();
            edit.Replace(next.With(attrs: attrs));
        });
        var shape = Shape(m, m.Get(next.Id)!);
        if (KindOf(next) != kind || Text(shape, "host") != wall.Id ||
            Math.Abs(Number(shape["width"]) - placed.Width) > 1e-6 ||
            Math.Abs(Number(shape["height"]) - placed.Height) > 1e-6 ||
            Math.Abs(Number(shape["bottom"]) - Spatial.Base(m, wall) - placed.Sill) > 1e-6)
            throw new InvalidOperationException($"{key} 转换后洞口与原标高、尺寸或宿主不一致，已撤销。");
        refineKeys.Remove(e.Id);
        refineKeys.Add(next.Id, key);
    }

    void ResizeSlab(Entity slab, double thickness)
    {
        var m = session.Model;
        var type = m.RelatingOf(slab.Id, IfcClass.RelDefinesByType);
        if (type == null || LayerSets.LayersOf(m, type.Id) is not { Count: > 0 } layers || type.Attrs["beamBlock"] != null)
            throw new InvalidOperationException("请在建模视图调整无分层或复杂楼板的厚度。");
        var resized = WallThickness.Resized(layers, thickness).Select(l => LayerSets.SpecOf(m, l)).ToArray();
        session.Edit("Adjust slab thickness", edit =>
        {
            var next = Slabs.CreateType(edit, $"{type.Name} · {thickness*1000:0.###} mm", resized);
            Slabs.SetType(edit, slab, next);
        });
    }
}
