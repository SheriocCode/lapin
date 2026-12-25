using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // Both snapshots use the editor's product and modules, including its boolean
    // engine. A changed neighbouring wall can trim stairs with identical attributes.
    static object DirectDiff(JsonObject request)
    {
        var product = ModuleLoader.ReadProduct(Text(request, "product"));
        var catalog = ModuleCatalog.Create(ModuleLoader.Load(Text(request, "modules"), product.Modules));
        Views.UseProduct(product);
        Session Snapshot(string key)
        {
            var file = Text(request, key);
            using var input = File.OpenRead(file);
            var digest = Convert.ToHexStringLower(SHA256.HashData(input));
            if (digest != Text(request, key + "Hash")) throw new IOException("比对期间工程已变化。");
            input.Position = 0;
            var contents = LapinPackage.Read(input);
            var session = new Session(catalog, product);
            session.Load(contents.Entities, contents.Relations, file, contents.Classes, contents.Extensions);
            return session;
        }

        var before = Snapshot("before");
        var after = Snapshot("after");
        var diff = ModelCompare.Compare(before.Model.Entities, before.Model.Relations, after.Model.Entities, after.Model.Relations);
        var added = new List<object>();
        var removed = new List<object>();
        var changed = new List<object>();
        var edited = diff.Changed.Select(e => e.Id).ToHashSet();
        var properties = 0;
        // Transfer only the affected originals for a temporary, non-pickable
        // layer in Lapin. Never substitute a partial preview for the full delta.
        List<object>? preview = request["preview"]?.GetValue<bool>() == true ? [] : null;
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
            if (edited.Contains(e.Id)) View(e, "changed", original.Name == e.Name ? null : original.Name);
            var previous = Mesh(before, e.Id);
            if (previous.Indices.Length == 0 && current.Indices.Length == 0)
            {
                if (edited.Contains(e.Id)) properties++;
                continue;
            }
            // Comparing the actual render mesh also flags retriangulation. This
            // signal is not a measurement of surface displacement.
            if (edited.Contains(e.Id) || !current.Positions.AsSpan().SequenceEqual(previous.Positions) ||
                !current.Indices.AsSpan().SequenceEqual(previous.Indices))
            {
                changed.Add(Row(e, !edited.Contains(e.Id)));
                Original(e.Id, previous);
            }
        }
        return new
        {
            added, removed, changed, views, preview,
            metadata = new { added = diff.Added.Count - added.Count, removed = diff.Removed.Count - removed.Count, changed = properties },
            relations = new { added = diff.RelationsAdded, removed = diff.RelationsRemoved, changed = diff.RelationsChanged }
        };
    }
}
