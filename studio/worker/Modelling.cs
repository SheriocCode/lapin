using System.Text.Json.Nodes;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    const string Evidence = "studioScan";
    readonly Dictionary<string, JsonObject> previous = new();
    readonly List<JsonObject> made = [];
    bool built;
    bool checkedModel;

    void ReadPrevious()
    {
        foreach (var e in Reviewable(session.Model).Values)
        {
            if (e.Attrs[Evidence] is not JsonObject scan)
                throw new InvalidDataException($"基底中存在缺少 Studio 来源记录的 {e.Class}，请先复测编辑副本。");
            previous.Add(e.Id, ReferenceForDetection(e, scan));
        }
    }

    static bool IsOpening(string kind) => kind is "door" or "window" or "opening";

    static double Number(JsonNode? n) => Json.Number(n) ?? throw new ArgumentException("需要数值。");
    static double Thickness(double value) => value is >= 0.03 and <= 1.5
        ? value : throw new ArgumentException("厚度应为 0.03 至 1.5 米。");

    // New dimensions from the user must not be snapped to a nearby type by scan.accept.
    string ExactType(string kind, double value)
    {
        string cls = kind == "wall" ? IfcClass.WallType : IfcClass.SlabType;
        foreach (var t in session.Model.OfClass(cls))
            if (Math.Abs(LayerSets.LayersOf(session.Model, t.Id).Sum(l => l.Thickness) - value) < 1e-6)
                return t.Id;
        var type = Run(kind == "wall" ? "architecture.createWallType" : "architecture.createSlabType", new()
        {
            ["name"] = $"Studio {kind} {value * 1000:0.###} mm",
            ["layers"] = new JsonArray(new JsonObject
            {
                ["material"] = kind == "wall" ? "Masonry" : "Concrete", ["thickness"] = value, ["core"] = true
            })
        });
        return Text(type, "id");
    }

    static JsonObject ValidateOverride(JsonObject c, JsonNode? input)
    {
        var o = input == null ? new JsonObject() : input.DeepClone().AsObject();
        var kind = Text(c, "kind");
        foreach (var (k, value) in o)
        {
            switch (k)
            {
                case "kind" when IsOpening(kind) && IsOpening((string)value!):
                    break;
                case "thickness" when kind is "wall" or "slab":
                    Thickness(Number(value));
                    break;
                case "base" or "top" when !IsOpening(kind):
                    if (!double.IsFinite(Number(value))) throw new ArgumentException("标高必须为有限数。");
                    break;
                default:
                    throw new ArgumentException($"{Text(c, "key")} 不支持修改 {k}。");
            }
        }
        return o;
    }

    object Build(JsonObject request)
    {
        if (built) throw new InvalidOperationException("请从正式基底开启新任务进行返工。");
        if (request["keys"] is not JsonArray input) throw new ArgumentException("缺少所选候选构件的 keys。");
        var keys = input.Select(n => (string)n!).Distinct().ToList();
        var thickness = Thickness((double?)request["thickness"] ?? 0.2);
        var overrides = request["overrides"]?.AsObject();
        var corrections = new Dictionary<string, JsonObject>();
        var selected = new List<JsonObject>();
        var skipped = new List<object>();
        var notes = new List<string>();
        foreach (var key in keys)
        {
            if (!candidates.TryGetValue(key, out var c)) throw new ArgumentException($"未检测到候选 {key}。");
            corrections[key] = ValidateOverride(c, overrides?[key]);
            if ((string?)c["existingId"] is { } id)
                skipped.Add(new { key, reason = $"正式模型已包含同一位置的构件 {id}，未重复添加。" });
            else selected.Add(c);
        }
        var chosen = selected.Select(c => Text(c, "key")).ToHashSet();
        var batch = new List<JsonObject>();
        foreach (var c in selected.OrderBy(c => IsOpening(Text(c, "kind"))))
        {
            if (IsOpening(Text(c, "kind")) && c["host"] == null &&
                (c["hostKey"] == null || !chosen.Contains(Text(c, "hostKey"))))
                skipped.Add(new { key = Text(c, "key"), reason = "未选择宿主墙，且正式模型中没有可用的墙。" });
            else batch.Add(c);
        }

        void Accept(List<JsonObject> items)
        {
            if (items.Count == 0) return;
            var byId = items.ToDictionary(c => Text(c, "id"));
            JsonObject r;
            session.Begin("Accept scan candidates");
            try
            {
                var ov = new JsonObject();
                foreach (var (id, c) in byId)
                {
                    var edit = (JsonObject)corrections[Text(c, "key")].DeepClone();
                    var kind = Text(c, "kind");
                    double? exact = Json.Number(edit["thickness"]) ?? (kind == "wall" && c["thickness"] == null ? thickness : null);
                    if (exact.HasValue) edit["type"] = ExactType(kind, exact.Value);
                    if (edit.Count > 0) ov[id] = edit;
                }
                r = Run("scan.accept", new()
                {
                    ["candidates"] = Strings(byId.Keys), ["exteriorThickness"] = thickness,
                    ["overrides"] = ov, ["createTypes"] = true
                });
                session.Commit();
            }
            catch (Exception ex) when (ex is CommandException or ModelException or ArgumentException or InvalidOperationException)
            {
                if (session.StepOpen) session.Rollback();
                if (items.Count == 1)
                {
                    skipped.Add(new { key = Text(items[0], "key"), reason = ex.Message });
                    return;
                }
                // Retain wall-before-opening order even when one member spoils a batch.
                var split = items.Count / 2;
                notes.Add($"分批重试 {items.Count} 个构件。{ex.Message}");
                Accept(items[..split]);
                Accept(items[split..]);
                return;
            }
            foreach (var n in r["notes"]!.AsArray()) notes.Add((string)n!);
            foreach (var result in r["elements"]!.AsArray().OfType<JsonObject>())
            {
                var c = byId[Text(result, "candidate")];
                var key = Text(c, "key");
                var row = (JsonObject)result.DeepClone();
                row["key"] = key;
                row["kind"] = (string?)corrections[key]["kind"] ?? Text(c, "kind");
                if (Text(c, "kind") is "wall" or "slab" && (string?)result["type"] is { } t)
                    row["thickness"] = LayerSets.LayersOf(session.Model, t).Sum(l => l.Thickness);
                made.Add(row);
            }
        }

        Progress(0.1, $"正在创建 {batch.Count} 个原生构件");
        Accept(batch);
        if (made.Count > 0)
        {
            var openings = made.Where(m => IsOpening(Text(m, "kind"))).Select(m => Text(m, "candidate")).ToArray();
            var outlines = openings.Length == 0 ? new Dictionary<string, JsonObject>()
                : Ask("scan.preview", new() { ["candidates"] = Strings(openings), ["exteriorThickness"] = thickness })
                    ["items"]!.AsArray().OfType<JsonObject>().ToDictionary(p => Text(p, "id"));
            session.Edit("Attach scan evidence", edit =>
            {
                foreach (var row in made)
                {
                    var key = Text(row, "key");
                    var e = edit.Model.Get(Text(row, "id"))!;
                    var attrs = e.CloneAttrs();
                    var c = (JsonObject)candidates[key].DeepClone();
                    foreach (var field in new[] { "id", "wall", "storey" }) c.Remove(field);
                    c["modelKind"] = Text(row, "kind");
                    c["overrides"] = corrections[key].DeepClone();
                    c["modelThickness"] = row["thickness"]?.DeepClone();
                    c["acceptedPosition"] = PositionOf(Shape(edit.Model, e));
                    c["box"] = new JsonArray([.. detectedBox.Select(x => (JsonNode)x)]);
                    c["voxel"] = voxel;
                    if (outlines.TryGetValue(Text(row, "candidate"), out var outline))
                        c["outline"] = outline["outline"]?.DeepClone();
                    attrs[Evidence] = c;
                    edit.Replace(e.With(attrs: attrs));
                }
            });
        }
        built = true;
        Progress(1, $"生成 {made.Count} 个构件，跳过 {skipped.Count} 个");
        return new { elements = made, skipped, notes };
    }

    object Check(JsonObject request)
    {
        if (!built) throw new InvalidOperationException("请先创建构件。");
        checkedModel = false;
        if (request["tolerance"] is { } tolerance)
            Run("scan.setOptions", new() { ["tolerance"] = Number(tolerance) });
        Progress(0.05, "对照原始点云复测构件表面");
        var rows = new List<object>();
        var keys = made.ToDictionary(r => Text(r, "id"), r => Text(r, "key"));
        var quality = new Quality(session, keys, Number(Ask("scan.options", new())["tolerance"]));
        foreach (var group in made.Chunk(100))
        {
            var result = Ask("scan.deviation", new()
            {
                ["ids"] = Strings(group.Select(r => Text(r, "id"))),
                ["links"] = Strings([linkId])
            });
            var metrics = result["elements"]!.AsArray().OfType<JsonObject>().ToDictionary(r => Text(r, "id"));
            foreach (var row in group)
            {
                var id = Text(row, "id");
                var (warnings, evidence, overlapKeys) = quality.Review(session.Model.Get(id)!);
                rows.Add(new
                {
                    key = Text(row, "key"), id, kind = Text(row, "kind"), deviation = metrics[id],
                    thickness = row["thickness"], type = row["type"], warnings, evidence, overlapKeys
                });
            }
            Progress((double)rows.Count / made.Count, $"复测 {rows.Count} / {made.Count}");
        }
        checkedModel = true;
        return new { elements = rows, tolerance = Ask("scan.options", new())["tolerance"] };
    }
}
