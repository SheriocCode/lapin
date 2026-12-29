using System.Text.Json.Nodes;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;

namespace Lapin.Protocol;

// File comparisons and unsaved previews must agree on indirect geometry and mesh budgets.
internal static class ModelPreview
{
    // Limit the live payload to measurements. Never send contours or arbitrary property sets.
    internal static object[]? Measurements(Entity? before, Entity? after, IReadOnlyList<string> fields)
    {
        if (before == null || after == null || fields.Count == 0) return null;
        static bool Numeric(System.Text.Json.Nodes.JsonNode? v) =>
            v?.GetValueKind() == System.Text.Json.JsonValueKind.Number;
        static bool Point(System.Text.Json.Nodes.JsonNode? v) =>
            v is System.Text.Json.Nodes.JsonArray a && a.Count is 2 or 3 && a.All(Numeric);
        var items = new List<object>();
        foreach (var key in fields)
        {
            if (key is not ("along" or "start" or "end" or "sill" or "offset" or "baseOffset" or "topOffset"
                or "width" or "height" or "thickness" or "length" or "depth" or "elevation")) continue;
            var a = before.Attrs[key];
            var b = after.Attrs[key];
            if (key is "start" or "end" ? Point(a) && Point(b) : Numeric(a) && Numeric(b))
                items.Add(new { key, before = a, after = b });
        }
        return items.Count == 0 ? null : items.ToArray();
    }

    // Resolve names on the corresponding side of the comparison, including deleted objects.
    // A membership edit on a storey should not send every unaffected object to the client.
    internal static (ModelDiff, List<object>) Review(IEnumerable<Entity> entities, IEnumerable<Relation> relations,
        Func<string, Entity?> original, Session after)
    {
        var details = new List<object>();
        var diff = ModelCompare.Compare(entities, relations, after.Model.Entities, after.Model.Relations,
            review: true, onRelation: (a, b) => details.Add(RelationDetail(a, b, original, id => after.Model.Get(id))));
        return (diff, details);
    }

    static object RelationDetail(Relation? a, Relation? b, Func<string, Entity?> original, Func<string, Entity?> current)
    {
        var kind = a == null ? "added" : b == null ? "removed" : a.Id != b.Id ? "rekeyed" : "changed";
        var membersChanged = a != null && b != null && !a.Related.SequenceEqual(b.Related);
        // Preserve duplicate occurrences. For a pure reorder show both sequences.
        static string[] ExceptMembers(IReadOnlyList<string> ids, IReadOnlyList<string> other)
        {
            var counts = other.CountBy(id => id).ToDictionary();
            return ids.Where(id => !counts.ContainsKey(id) || --counts[id] < 0).ToArray();
        }
        var gone = membersChanged ? ExceptMembers(a!.Related, b!.Related) : [];
        var joined = membersChanged ? ExceptMembers(b!.Related, a!.Related) : [];
        var reordered = membersChanged && gone.Length + joined.Length == 0;
        object? Side(Relation? relation, Func<string, Entity?> lookup, string[] affected)
        {
            if (relation == null) return null;
            object Member(string id)
            {
                var entity = lookup(id);
                return new { id, name = entity?.Name, type = entity?.Class };
            }
            var ids = membersChanged && !reordered ? affected : relation.Related;
            return new { id = relation.Id, type = relation.Class, relating = Member(relation.Relating),
                count = relation.Related.Count, related = ids.Select(Member).ToArray() };
        }
        static string? Value(JsonObject? attrs, string key) =>
            attrs != null && attrs.TryGetPropertyValue(key, out var value) ? value?.ToJsonString() ?? "null" : null;
        var keys = (a?.Attrs?.Select(p => p.Key) ?? []).Union(b?.Attrs?.Select(p => p.Key) ?? []);
        var fields = keys.Where(k => kind != "changed" || !JsonNode.DeepEquals(a?.Attrs?[k], b?.Attrs?[k])
                || a?.Attrs?.ContainsKey(k) != b?.Attrs?.ContainsKey(k))
            .Select(key => new { key, before = Value(a?.Attrs, key), after = Value(b?.Attrs, key) }).ToArray();
        return new { kind, before = Side(a, original, gone), after = Side(b, current, joined),
            membersChanged, reordered, fields };
    }

    public static object Compare(Session before, Session after, bool includePreview)
    {
        var (diff, relationDetails) = Review(before.Model.Entities, before.Model.Relations, id => before.Model.Get(id), after);
        var added = new List<object>();
        var removed = new List<object>();
        var changed = new List<object>();
        var edits = diff.Changed.ToDictionary(e => e.Id);
        var properties = 0;
        // Transfer only the affected originals for a temporary, non-pickable
        // layer in Lapin. Never substitute a partial preview for the full delta.
        List<object>? preview = includePreview ? [] : null;
        long remaining = 2_000_000;
        void Original(string id, TriMesh mesh)
        {
            if (preview == null || mesh.Indices.Length == 0) return;
            remaining -= mesh.Positions.LongLength + mesh.Indices.LongLength;
            if (remaining < 0) { preview = null; return; }
            preview.Add(new { id, positions = mesh.Positions, indices = mesh.Indices });
        }
        // Keep model views discoverable even when they have no render mesh.
        // The metadata counts below still include them for older clients.
        var views = new List<object>();
        void View(Entity e, string change, string? previousName = null)
        {
            if (e.Class == "LapinView")
                views.Add(new { id = e.Id, name = e.Name, change, previousName });
        }
        static object Row(Entity e, bool geometryOnly = false) => new { id = e.Id, name = e.Name, type = e.Class, geometryOnly };
        static TriMesh Mesh(Session session, string id) =>
            session.Geometry(id) is { } geometry ? TriMesh.Merge(geometry.Parts.Select(p => p.Tessellate())) : TriMesh.Empty;

        foreach (var entry in diff.Removed)
        {
            var entity = before.Model.Get(entry.Id)!;
            View(entity, "removed");
            var previous = Mesh(before, entry.Id);
            if (previous.Indices.Length > 0) removed.Add(Row(entity));
            Original(entry.Id, previous);
        }

        foreach (var e in after.Model.Entities)
        {
            var current = Mesh(after, e.Id);
            var original = before.Model.Get(e.Id);
            if (original == null)
            {
                View(e, "added");
                if (current.Indices.Length > 0) added.Add(Row(e));
                continue;
            }
            if (edits.ContainsKey(e.Id)) View(e, "changed", original.Name == e.Name ? null : original.Name);
            var previous = Mesh(before, e.Id);
            if (previous.Indices.Length == 0 && current.Indices.Length == 0)
            {
                if (edits.ContainsKey(e.Id)) properties++;
                continue;
            }
            if (edits.ContainsKey(e.Id) || !MeshSurface.Same(previous, current))
            {
                // A filled opening has no mesh of its own. Its position belongs on the
                // visible door/window in a mesh comparison, never on the whole wall.
                edits.TryGetValue(e.Id, out var edit);
                var fields = edit?.Fields ?? [];
                var values = Measurements(original, e, fields);
                object[]? openingValues = null;
                if (e.Class is IfcClass.Door or IfcClass.Window &&
                    after.Model.RelatingOf(e.Id, IfcClass.RelFillsElement) is { } opening &&
                    edits.TryGetValue(opening.Id, out var moved))
                    openingValues = Measurements(before.Model.Get(opening.Id), opening, moved.Fields);
                changed.Add(new { id = e.Id, name = e.Name, type = e.Class, geometryOnly = edit == null, fields, values, openingValues });
                Original(e.Id, previous);
            }
        }
        return new
        {
            added, removed, changed, views, preview, relationDetails,
            metadata = new { added = diff.Added.Count - added.Count, removed = diff.Removed.Count - removed.Count, changed = properties },
            relations = new { added = diff.RelationsAdded, removed = diff.RelationsRemoved, changed = diff.RelationsChanged, rekeyed = diff.RelationsRekeyed }
        };
    }
}
