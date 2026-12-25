using System.IO.Compression;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;
using Lapin.Structure;

namespace Studio;

internal sealed partial class Worker
{
    object? editChanges;

    JsonObject LoadStudio(Session target, string file, string source)
    {
        if (!Path.IsPathFullyQualified(file) || !file.EndsWith(".lapin", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("工程需要 .lapin 绝对路径。");
        if (StringComparer.OrdinalIgnoreCase.Equals(Path.GetFullPath(file), Path.GetFullPath(Path.Combine(dir, "draft.lapin"))))
            throw new ArgumentException("草稿、编辑副本和正式模型需要独立路径。");

        // A full Lapin project may contain resources that this small worker cannot round-trip.
        // Fail before writing anything instead of silently losing versions, scripts or third-party data.
        using (var archive = ZipFile.OpenRead(file))
            foreach (var entry in archive.Entries)
            {
                var name = entry.FullName;
                if (name is "manifest.json" or "project/document.json" or "model/relations.arrow") continue;
                var parts = name.Split('/');
                if (parts.Length >= 4 && parts[0] == "model" && parts[1] is "core" or "architecture" or "structure" or "scan"
                    && name.EndsWith(".arrow", StringComparison.Ordinal)) continue;
                throw new InvalidDataException($"该工程包含尚无法保留的模块或附件 {name}。请保留原编辑副本。");
            }
        var content = Load(target, file);
        if (content.Extensions.Count > 0) throw new InvalidDataException("暂不支持含第三方扩展的项目，编辑副本已保留。");
        var m = target.Model;
        var existing = m.Entities.Where(PointCloudLinks.Is).ToArray();
        if (existing.Length != 1 || existing[0].Str("key") != PointCloudLinks.KeyOfPath(source))
            throw new InvalidDataException("工程与本次点云的路径、大小或修改时间不一致，请检查数据版本。");
        double[] identity = [1,0,0, 0,1,0, 0,0,1, 0,0,0];
        if (PointCloudLinks.TransformOf(m, existing[0]).Zip(identity).Any(p => Math.Abs(p.First - p.Second) > 1e-6))
            throw new InvalidDataException("点云的定位已改变。请恢复原定位后再复测。");
        var modelled = target.Catalog.Classes.Where(c => c.Descriptor.Kind == "element").Select(c => c.Descriptor.Class).ToHashSet();
        var unsupported = m.Entities.FirstOrDefault(e => modelled.Contains(e.Class) && KindOf(e) == null);
        if (unsupported != null) throw new InvalidDataException($"暂不支持 {unsupported.Class} 参与复测，请保留原编辑副本。");
        return content.Document;
    }

    static string? KindOf(Entity e) => e.Class switch
    {
        IfcClass.Wall => "wall", IfcClass.Slab => "slab", IfcClass.Column => "column", IfcClass.Beam => "beam",
        IfcClass.Door => "door", IfcClass.Window => "window", IfcClass.OpeningElement => "opening", _ => null
    };

    static Dictionary<string,Entity> Reviewable(IModelView m) =>
        m.Entities.Where(e => KindOf(e) != null && (e.Class != IfcClass.OpeningElement || Openings.FillOf(m, e.Id) == null))
            .ToDictionary(e => e.Id);

    // Exclude generated Studio evidence from model comparisons. Also check the host,
    // type and opening since their measurements affect a filled door or window.
    static bool Modified(IModelView prior, IModelView current, Entity before, Entity after)
    {
        static Entity WithoutMetadata(Entity e)
        {
            var attrs = e.CloneAttrs();
            attrs.Remove(Evidence);
            return e.With(attrs: attrs);
        }
        if (!ModelCompare.Same(WithoutMetadata(before), WithoutMetadata(after))) return true;
        if (Spatial.HostOf(prior, before)?.Id != Spatial.HostOf(current, after)?.Id) return true;
        if (Spatial.StoreyOf(prior, before.Id)?.Id != Spatial.StoreyOf(current, after.Id)?.Id) return true;
        foreach (var link in new[] { IfcClass.RelDefinesByType, IfcClass.RelFillsElement })
        {
            var a = prior.RelatingOf(before.Id, link);
            var b = current.RelatingOf(after.Id, link);
            if (a?.Id != b?.Id || a != null && b != null && !ModelCompare.Same(a, b)) return true;
        }
        return false;
    }

    static JsonArray XY(double x, double y) => new(x, y);

    static JsonObject Shape(IModelView m, Entity e)
    {
        var data = new JsonObject { ["id"] = e.Id, ["kind"] = KindOf(e), ["confidence"] = 1.0,
            ["notes"] = new JsonArray("编辑副本中的原生构件。置信度表示类型已确定，点云偏差以复测为准。") };
        var bands = LayerSets.BandsOf(m, e.Id);
        if (bands is { Count: > 0 })
            data["thickness"] = bands.Max(b => Math.Max(b.To, b.From)) - bands.Min(b => Math.Min(b.To, b.From));
        switch (e.Class)
        {
            case IfcClass.Wall:
                data["start"] = e.Attrs["start"]?.DeepClone();
                data["end"] = e.Attrs["end"]?.DeepClone();
                data["length"] = PathCurve.Of(e).Length;
                data["base"] = Spatial.Base(m, e);
                data["height"] = Walls.HeightOf(m, e);
                data["top"] = Spatial.Base(m, e) + Walls.HeightOf(m, e);
                if (data["thickness"] == null) data["thickness"] = e.NumOrNull("thickness");
                break;
            case IfcClass.Slab:
                data["top"] = Slabs.Top(m, e);
                data["area"] = Slabs.Area(e);
                data["outline"] = new JsonArray([.. Slabs.Corners(e).Select(v => (JsonNode)XY(v.X, v.Y))]);
                break;
            case IfcClass.Column:
                var column = Columns.Spec(m, e);
                data["at"] = e.Attrs["at"]?.DeepClone();
                data["width"] = column.Section.Width;
                data["depth"] = column.Section.Depth;
                data["shape"] = column.Section.Kind switch { "circle" => "round", "rectangle" => "rectangular", var other => other };
                if (column.Section.Kind == "circle") data["diameter"] = column.Section.Width;
                data["rotation"] = e.Num("rotation") * 180 / Math.PI;
                data["base"] = Spatial.Base(m, e);
                data["height"] = column.Height;
                data["top"] = Spatial.Base(m, e) + column.Height;
                break;
            case IfcClass.Beam:
                var beam = Beams.Spec(m, e);
                data["start"] = e.Attrs["start"]?.DeepClone();
                data["end"] = e.Attrs["end"]?.DeepClone();
                data["length"] = PathCurve.Of(e).Length;
                data["width"] = beam.Section.Width;
                data["depth"] = beam.Section.Depth;
                data["top"] = Beams.Top(m, e);
                data["bottom"] = Beams.Top(m, e) - beam.Section.Depth;
                break;
            case IfcClass.Door:
            case IfcClass.Window:
            case IfcClass.OpeningElement:
                var opening = e.Class == IfcClass.OpeningElement ? e : Openings.OpeningOf(m, e.Id);
                if (opening == null || Openings.WallOf(m, opening.Id) is not { Class: IfcClass.Wall } wall)
                    throw new InvalidDataException($"仅支持带宿主墙的开口和门窗。请检查 {e.Name}。");
                var p = Openings.Place(m, opening);
                var frame = Openings.FrameOf(m, wall, p.Along);
                JsonArray Point(double along, double y)
                {
                    var v = frame.At(along, y, 0);
                    return XY(v.X, v.Y);
                }
                var lo = p.Along - p.Width / 2;
                var hi = p.Along + p.Width / 2;
                data["outline"] = new JsonArray(Point(lo, frame.YMin), Point(hi, frame.YMin), Point(hi, frame.YMax), Point(lo, frame.YMax));
                data["at"] = Point(p.Along, frame.Centre);
                data["width"] = p.Width;
                data["height"] = p.Height;
                data["bottom"] = frame.Base + p.Sill;
                data["head"] = frame.Base + p.Sill + p.Height;
                data["host"] = wall.Id;
                break;
            default: throw new InvalidDataException($"暂不支持复测 {e.Class}。");
        }
        return data;
    }

    void ReviewEditable(Session? original, JsonObject? priorKeys)
    {
        var model = session.Model;
        var elements = Reviewable(model);
        var baseline = original == null ? new Dictionary<string, Entity>() : Reviewable(original.Model);
        var names = new Dictionary<string, string>();
        var reserved = new HashSet<string>();
        var changed = 0;
        var next = 0;
        foreach (var e in elements.Values)
        {
            if (baseline.TryGetValue(e.Id, out var old) && Modified(original!.Model, model, old, e)) changed++;
            if ((string?)priorKeys?[e.Id] is not { Length: > 0 } key) continue;
            if (!reserved.Add(key)) throw new ArgumentException($"编辑副本中的构件标识 {key} 重复。");
            names[e.Id] = key;
        }
        if (priorKeys != null)
            foreach (var (_, value) in priorKeys)
                if ((string?)value is { Length: > 0 } key) reserved.Add(key);
        foreach (var e in elements.Values.OrderBy(e => e.Id, StringComparer.Ordinal))
        {
            if (names.ContainsKey(e.Id)) continue;
            var name = (string?)e.Attrs[Evidence]?["key"];
            if (string.IsNullOrEmpty(name) || !reserved.Add(name))
                do { name = $"M{++next:D3}"; } while (!reserved.Add(name));
            names[e.Id] = name;
        }

        session.Edit("Record editor measurements", edit =>
        {
            foreach (var e in elements.Values)
            {
                var c = Shape(model, e);
                var key = names[e.Id];
                c["key"] = key;
                if ((string?)c["host"] is { } host && names.TryGetValue(host, out var hostKey)) c["hostKey"] = hostKey;
                var attrs = e.CloneAttrs();
                var evidence = (JsonObject)c.DeepClone();
                if (attrs[Evidence] is JsonObject prior)
                {
                    foreach (var field in new[] { "refined", "repairThickness", "manualThickness" })
                        if (prior[field] is { } value) evidence[field] = value.DeepClone();
                    // Retain the original measurement once, including the single-face warning.
                    var measured = prior["measurement"] ?? (prior["fromEditor"] == null ? prior : null);
                    if (measured != null)
                    {
                        var source = measured.DeepClone();
                        if (source["acceptedPosition"] == null && baseline.TryGetValue(e.Id, out var old))
                            source["acceptedPosition"] = PositionOf(Shape(original!.Model, old));
                        evidence["measurement"] = source;
                        if (measured["single"] != null) c["single"] = measured["single"]!.DeepClone();
                    }
                }
                evidence["fromEditor"] = true;
                evidence["modelKind"] = KindOf(e);
                attrs[Evidence] = evidence;
                edit.Replace(e.With(attrs: attrs));
                candidates[key] = c;
                made.Add(c);
            }
        });
        editChanges = new
        {
            added = elements.Keys.Except(baseline.Keys).Count(), modified = changed,
            removed = baseline.Keys.Except(elements.Keys).Count()
        };
        built = true;
    }
}
