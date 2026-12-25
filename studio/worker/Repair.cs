using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // A repair process owns a draft copy. It never replays scan.accept or rewrites
    // the source file. The id-to-key allowlist is scoped to the current run.
    readonly Dictionary<string, string> refineKeys = new();

    void OpenRefinement(Session? original, JsonObject priorKeys)
    {
        var all = Reviewable(session.Model);
        var reserved = new HashSet<string>();
        foreach (var (id, value) in priorKeys)
        {
            if (!all.TryGetValue(id, out var e) || (string?)value is not { Length: > 0 } key ||
                key.StartsWith("previous:", StringComparison.Ordinal) || !reserved.Add(key) ||
                (string?)e.Attrs[Evidence]?["key"] != key)
                throw new ArgumentException($"草稿构件 {id} 与 priorKeys 或工程来源记录不一致。");
            if (original?.Model.Get(id) == null) refineKeys[id] = key;
        }
        foreach (var e in all.Values)
        {
            if (e.Attrs[Evidence] is not JsonObject { } scan || (string?)scan["modelKind"] != KindOf(e))
                throw new InvalidDataException($"草稿构件 {e.Id} 缺少匹配的 Studio 来源。");
            if (!refineKeys.ContainsKey(e.Id)) previous.Add(e.Id, scan);
        }
        PublishShapes(RefinedShapes());
        editChanges = new { added = made.Count, modified = 0, removed = 0 };
        built = true;
    }

    static JsonObject? MeasurementOf(Entity e) => e.Attrs[Evidence] is JsonObject record
        ? record["fromEditor"] == null ? record : record["measurement"] as JsonObject
        : null;

    // Geometric dimensions and their provenance are separate. A trial thickness
    // remains unmeasured when the scanner only saw one face.
    static void ThicknessEvidence(Entity e, JsonObject shape, JsonObject result)
    {
        if (e.Class is not (IfcClass.Wall or IfcClass.Slab) || Json.Number(shape["thickness"]) is not { } current) return;
        var scan = MeasurementOf(e);
        var measured = Json.Number(scan?["thickness"]);
        bool Matches(JsonNode? value) => Json.Number(value) is { } mm && Math.Abs(mm - current) < 1e-6;
        result["measuredThickness"] = measured;
        result["assumedThickness"] = scan != null && measured == null;
        result["thicknessSource"] = Matches(e.Attrs[Evidence]?["manualThickness"]) ? "override"
            : Matches(e.Attrs[Evidence]?["repairThickness"]) ? "repair"
            : !Matches(scan?["modelThickness"]) ? "edited"
            : scan?["overrides"]?["thickness"] != null ? "override"
            : measured.HasValue ? "measured" : "assumed";
    }

    List<JsonObject> RefinedShapes()
    {
        var model = session.Model;
        var rows = new List<JsonObject>();
        foreach (var (id, key) in refineKeys)
        {
            var e = model.Get(id) ?? throw new InvalidOperationException($"试修后找不到 {key}。");
            var c = Shape(model, e);
            c["key"] = key;
            var scan = MeasurementOf(e);
            foreach (var name in new[] { "confidence", "notes", "single", "faces", "weakOpening", "bothFaces",
                "frame", "reveal", "frameCover", "leafCover", "floor", "overrides", "voxel", "box", "proposal", "along" })
                if (scan?[name] is { } field) c[name] = field.DeepClone();
            if ((string?)c["host"] is { } host)
                c["hostKey"] = refineKeys.GetValueOrDefault(host) ?? "previous:" + host;
            if (model.RelatingOf(e.Id, IfcClass.RelDefinesByType) is { } type) c["type"] = type.Id;
            if (e.Class is IfcClass.Door or IfcClass.Window && Openings.SpecOf(model, id) is { NoFrame: not true } spec)
            {
                c["frameDepth"] = spec.Frameless?.Glass ?? spec.Frame.Depth;
                c["frameOffset"] = spec.Frame.Offset;
                c["flipSide"] = e.Bool("flipSide");
            }
            ThicknessEvidence(e, c, c);
            rows.Add(c);
        }
        return rows;
    }

    void PublishShapes(List<JsonObject> rows)
    {
        candidates.Clear();
        made.Clear();
        foreach (var c in rows)
        {
            candidates.Add(Text(c, "key"), c);
            made.Add(c);
        }
    }

    // Validate the complete allowlist before performing any mutation. Native
    // constraints (opening fit, layer sizes, etc.) are checked inside the step.
    Dictionary<string, JsonObject> ReadEdits(JsonObject request, bool manual = false)
    {
        if (refineKeys.Count == 0) throw new InvalidOperationException("试修需要 refine:true 和本轮可修改的构件。");
        if (request["edits"] is not JsonObject { Count: > 0 } edits) throw new ArgumentException("需要至少一项试修。");
        var result = new Dictionary<string, JsonObject>();
        foreach (var (key, patch) in edits)
        {
            if (!candidates.TryGetValue(key, out var c) || patch is not JsonObject { Count: > 0 } fields)
                throw new ArgumentException($"不能试修 {key}，请指定本轮已建构件及其参数。");
            var kind = Text(c, "kind");
            foreach (var (name, raw) in fields)
            {
                if (raw?.GetValueKind() != JsonValueKind.Number || !double.IsFinite(Number(raw)))
                    throw new ArgumentException($"{key} 的 {name} 必须是有限数值。");
                var value = Number(raw);
                var allowed = (kind, name) switch
                {
                    ("wall", "thickness") => Thickness(value) > 0,
                    ("slab", "thickness") when manual => Thickness(value) > 0,
                    ("wall", "shift") => Math.Abs(value) <= 1.5,
                    ("wall" or "column", "base" or "top") or ("slab", "top") => Math.Abs(value) < 1e6,
                    ("door" or "window", "frameDepth") => value is >= 0.005 and <= 1.5,
                    ("door" or "window", "frameOffset") => Math.Abs(value) <= 1.5,
                    _ => false
                };
                if (!allowed) throw new ArgumentException($"{key} 不支持 {name} 或其值超出试修范围。");
            }
            result.Add(Text(c, "id"), fields);
        }
        return result;
    }

    object Repair(JsonObject request) => ApplyChanges(ReadEdits(request), null);

    object ApplyChanges(Dictionary<string, JsonObject> edits, Revision? revision, Action? outline = null)
    {
        var m = session.Model;
        var before = made.ToDictionary(row => Text(row, "key"));
        var initialKeys = new Dictionary<string, string>(refineKeys);
        var frameOffsets = new Dictionary<string, double>();
        var saved = previous.Keys.ToDictionary(id => id, id => Shape(m, m.Get(id)!));
        var skipped = new List<object>();
        List<JsonObject> rows;
        Progress(0, revision == null ? $"在草稿副本中试修 {edits.Count} 个构件" : "在保留稿中应用人工修订");
        session.Begin(revision == null ? "Refine scan model" : "Apply reviewed changes");
        try
        {
            outline?.Invoke();
            if (revision != null) ApplyRevision(revision, skipped);
            // Hosts first, preserving each frame's true position when the wall
            // section changes. Explicit frame offsets refer to the final wall.
            foreach (var (id, fields) in edits)
            {
                var e = m.Get(id)!;
                switch (e.Class)
                {
                    case IfcClass.Wall: RepairWall(e, fields, frameOffsets); break;
                    case IfcClass.Column: RepairColumn(e, fields); break;
                    case IfcClass.Slab:
                        if (Json.Number(fields["thickness"]) is { } thickness) ResizeSlab(e, thickness);
                        if (fields["top"] != null) Run("architecture.updateSlab", new()
                        {
                            ["id"] = id, ["offset"] = e.Num("offset") + Number(fields["top"]) - Slabs.Top(m, e)
                        });
                        break;
                    case IfcClass.Door:
                    case IfcClass.Window:
                        frameOffsets.TryAdd(id, Number(before[refineKeys[id]]["frameOffset"]));
                        break;
                }
            }
            foreach (var (id, offset) in frameOffsets)
                RepairFrame(m.Get(id)!, edits.GetValueOrDefault(id), offset);

            foreach (var (id, shape) in saved)
                if (m.Get(id) is not { } entity || !JsonNode.DeepEquals(shape, Shape(m, entity)))
                    throw new InvalidOperationException($"试修影响到正式基底构件 {id}，已撤销。");
            if (!Reviewable(m).Keys.ToHashSet().SetEquals(previous.Keys.Concat(refineKeys.Keys)))
                throw new InvalidOperationException("修改意外改变了其他构件，请在建模视图检查依赖关系。");
            var changed = RefinedShapes().Where(row => !JsonNode.DeepEquals(before[Text(row, "key")], row)).ToList();
            foreach (var row in changed)
            {
                var id = Text(row, "id");
                if (!JsonNode.DeepEquals(row["host"], before[refineKeys[id]]["host"]))
                    throw new InvalidOperationException($"试修改变了 {refineKeys[id]} 的宿主，已撤销。");
                if (!edits.ContainsKey(id) && (outline != null || !IsOpening(Text(row, "kind"))))
                    throw new InvalidOperationException($"试修会带动未选中的 {refineKeys[id]}，已撤销。");
            }
            // Only update the current model snapshot. Keep the immutable scan,
            // including any original overrides and the accepted position.
            session.Edit("Record refined geometry", edit =>
            {
                foreach (var row in changed)
                {
                    var id = Text(row, "id");
                    var e = edit.Model.Get(id)!;
                    var attrs = e.CloneAttrs();
                    var record = (JsonObject)row.DeepClone();
                    record["fromEditor"] = true;
                    record["refined"] = true;
                    record["modelKind"] = KindOf(e);
                    record["measurement"] = MeasurementOf(e)?.DeepClone();
                    if (!JsonNode.DeepEquals(before[refineKeys[id]]["thickness"], row["thickness"]))
                    {
                        record[revision == null ? "repairThickness" : "manualThickness"] = row["thickness"]?.DeepClone();
                        record["thicknessSource"] = revision == null ? "repair" : "override";
                    }
                    else foreach (var field in new[] { "repairThickness", "manualThickness" })
                        if (attrs[Evidence]?[field] is { } old) record[field] = old.DeepClone();
                    attrs[Evidence] = record;
                    edit.Replace(e.With(attrs: attrs));
                }
            });
            rows = RefinedShapes();
            foreach (var row in rows)
            {
                var id = Text(row, "id");
                if (!edits.TryGetValue(id, out var fields)) continue;
                foreach (var (field, value) in fields)
                    if (field != "shift" && Math.Abs(Number(row[field]) - Number(value)) > 1e-6)
                        throw new InvalidOperationException($"{refineKeys[id]} 的 {field} 与目标不符，已撤销。");
            }
            session.Commit();
        }
        catch
        {
            if (session.StepOpen) session.Rollback();
            refineKeys.Clear();
            foreach (var (id, key) in initialKeys) refineKeys.Add(id, key);
            throw;
        }
        PublishShapes(rows);
        checkedModel = false;
        Progress(1, "更新完成，请重新核对点云偏差");
        return new { candidates = candidates.Values.ToArray(), elements = made, skipped, changes = editChanges };
    }
}
