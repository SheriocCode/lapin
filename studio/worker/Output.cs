using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Geometry;
using Lapin.Ifc;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    static float[] OpeningEdges(JsonObject c)
    {
        if (c["outline"] is not JsonArray ring || c["bottom"] == null || c["head"] == null) return [];
        var edges = new List<float>();
        void Point(int i, string z)
        {
            edges.Add((float)Number(ring[i]![0]));
            edges.Add((float)Number(ring[i]![1]));
            edges.Add((float)Number(c[z]));
        }
        for (var i = 0; i < ring.Count; i++)
        {
            var j = (i + 1) % ring.Count;
            Point(i, "bottom"); Point(j, "bottom");
            Point(i, "head"); Point(j, "head");
            Point(i, "bottom"); Point(i, "head");
        }
        return [.. edges];
    }

    static object Mesh(Session s, Entity entity, bool previous)
    {
        var scan = entity.Attrs[Evidence]!.AsObject();
        var kind = Text(scan, "modelKind");
        var id = entity.Id;
        var key = previous ? "previous:" + id : Text(scan, "key");
        var model = s.Geometry(id);
        var mesh = model == null ? TriMesh.Empty : TriMesh.Merge(model.Parts.Select(p => p.Tessellate()));
        var edges = mesh.Edges.Length == 0 && IsOpening(kind) ? OpeningEdges(Shape(s.Model, entity)) : mesh.Edges;
        var xyz = mesh.Positions.Length > 0 ? mesh.Positions : edges;
        if (xyz.Length == 0) throw new InvalidDataException($"{key} 重开后缺少几何。");
        var bounds = new[] { xyz[0], xyz[1], xyz[2], xyz[0], xyz[1], xyz[2] };
        for (var i = 3; i < xyz.Length; ++i)
        {
            int axis = i % 3;
            bounds[axis] = Math.Min(bounds[axis], xyz[i]);
            bounds[axis + 3] = Math.Max(bounds[axis + 3], xyz[i]);
        }
        return new { key, id, kind, previous, positions = mesh.Positions, indices = mesh.Indices, edges, bounds };
    }

    object Save()
    {
        if (!checkedModel) throw new InvalidOperationException("请先复测草稿。");
        var lapin = Path.Combine(dir, "draft.lapin");
        var ifc = Path.Combine(dir, "draft.ifc");
        Progress(0.1, "写入 Lapin 原生工程");
        var model = session.Model;
        var modules = session.Catalog.Modules.Select(m => new PackageModule(m.Id, m.SchemaVersion)).ToList();
        LapinPackage.Write(lapin, model, session.ModuleOf, id => Spatial.StoreyOf(model, id)?.Id, "Lapin Studio", session.Product.Id, modules, document);
        Progress(0.35, "重新打开工程并检查构件");
        var reopened = Create();
        Load(reopened, lapin);
        if (model.Entities.Any(e => reopened.Model.Get(e.Id)?.Class != e.Class) ||
            model.Relations.Any(r => reopened.Model.GetRelation(r.Id)?.Class != r.Class))
            throw new InvalidDataException("重开后缺少模型实体或关系，工程未通过校验。");
        var targets = previous.Keys.Concat(made.Select(row => Text(row, "id"))).ToList();
        var elements = new List<object>();
        foreach (var id in targets)
        {
            var entity = reopened.Model.Get(id);
            if (entity == null || entity.Class != model.Get(id)!.Class || entity.Attrs[Evidence] == null)
                throw new InvalidDataException($"重新打开后缺少构件或来源 {id}。");
            elements.Add(Mesh(reopened, entity, previous.ContainsKey(id)));
        }

        Progress(0.65, "导出 IFC4 和审查几何");
        var export = IfcExport.Write(reopened, ifc);
        var parsed = StepFile.Read(ifc);
        if (!parsed.OfType("IFCPROJECT").Any()) throw new InvalidDataException("IFC 中缺少项目。");
        var globalIds = parsed.Rooted.Select(r => r[0] as string).ToHashSet();
        var missing = targets.Where(id => !globalIds.Contains(id)).ToList();
        if (missing.Count > 0) throw new InvalidDataException($"IFC 缺少构件 {string.Join(", ", missing)}。");
        using (var stream = File.Create(Path.Combine(dir, "mesh.json"))) JsonSerializer.Serialize(stream, new { elements }, Wire);
        Progress(1, "已复核原生工程和 IFC 构件标识");
        return new
        {
            verified = true, elements = targets.Count, previous = previous.Count,
            added = made.Count, ifcElements = export.Elements, schema = export.Schema, notes = export.Notes, warnings = export.Warnings
        };
    }
}
