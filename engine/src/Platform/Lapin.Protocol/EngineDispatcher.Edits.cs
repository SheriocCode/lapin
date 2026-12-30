using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;

namespace Lapin.Protocol;

public sealed partial class EngineDispatcher
{
    sealed record Baseline(string Path, string Digest, long Size, DateTime Written,
        IReadOnlyList<Entity> Entities, IReadOnlyList<Relation> Relations);

    Baseline? _baseline;

    // All Astra calls arrive on a single local editor connection. The first write
    // checks the same revision as the read, then acquires the engine's script step.
    (object? Result, Diff? Change) AstraOperation(JsonObject p, ref BatchFailure? failure)
    {
        var op = (string?)p["op"];
        var own = session.OwnsStep(session.Connection);
        if (session.Path == null || (string?)p["path"] != session.Path ||
            (!own && (session.StepOpen || (long?)p["version"] != session.DocumentVersion)))
            throw new CommandException("当前模型已有其他编辑或已切换，请重新发送。");
        if (op == "check") return (new { version = session.DocumentVersion }, null);
        if (op == "recent") return (AstraRecent(p["args"] as JsonObject ?? []), null);
        if (op == "changes" && (int?)p["base"] > 0) return (WorkingChanges(p), null);
        if (own && op is ("revert" or "restore"))
        {
            var input = p["args"] as JsonObject ?? throw new CommandException("缺少还原目标。");
            if (session.History.StepEntityCount != 0 || op == "restore" && !((int?)p["base"] > 0))
                throw new CommandException("请在本轮其他编辑之前还原，并核对基准。");
            var change = op == "revert" ? AstraRevert(input) : AstraRestoreVersion(p, input);
            return (new { restored = RestoreIds(input).ToArray() }, change);
        }
        if (op == "nodes")
        {
            var data = session.Nodes();
            return (new { data.Nodes, data.Relations }, null);
        }
        if (op == "begin" && !own)
        {
            session.Begin((string?)p["label"] ?? "Astra");
            return (null, null);
        }
        var method = op == "query" ? "doc.query" : op == "execute" && own ? "doc.execute" : null;
        if (method == null) throw new CommandException("Astra 编辑会话已结束。");
        var call = p["call"] as JsonObject ?? throw new CommandException("缺少原生命令。");
        JsonObject? args = null;
        try
        {
            if (AllowedRemote(method, call, "editor") is { } refused) throw new CommandException(refused);
            if (HostOnlyByModule(method, call, session.Catalog) || ExtensionCommand(method, call, session.Catalog))
                throw new CommandException("该操作需要在 Lapin 中手动执行。");
            var query = method == "doc.query";
            var name = (string?)call[query ? "name" : "command"] ?? throw new CommandException("缺少命令名。");
            args = CommandCatalogue.Coerce(session, name, call["args"] as JsonObject ?? [], query: query);
            if (query) return (session.Query(name, args)?.DeepClone(), null);
            var diff = session.Execute(name, args, out var result);
            return (result?.DeepClone(), diff);
        }
        catch (Exception ex) when (op == "execute" && call["command"] is JsonValue v &&
            v.TryGetValue<string>(out var command) && command == "edit.batch")
        {
            // Permission checks and coercion can fail before a single step has run.
            failure = (args == null ? null : BatchFailure.From(ex, args)) ?? new("batch", ex switch
            {
                OperationCanceledException => "cancelled",
                CommandException => "command_rejected",
                InvalidOperationException or InvalidCastException when args == null => "invalid_structure",
                _ => "exception",
            });
            throw;
        }
    }

    Baseline ReadBaseline(JsonObject p, bool verify = false)
    {
        var working = session.Path;
        if (working == null || working != (string?)p["path"])
            throw new CommandException("工作模型已变化，请刷新后重试。");
        var folder = Path.GetDirectoryName(working)!;
        var number = (int?)p["base"] ?? 0;
        string versions;
        if (string.Equals(Path.GetFileName(folder), "Models", StringComparison.OrdinalIgnoreCase))
        {
            var root = Path.GetDirectoryName(folder)!;
            var survey = (string?)p["survey"] ?? "";
            var draft = (string?)p["draft"] ?? "";
            if (!File.Exists(Path.Combine(root, "project.lapinproj")) || survey.Length != 20 ||
                !survey.All(char.IsAsciiHexDigit) || !Guid.TryParseExact(draft, "D", out _) || draft.Length != 36)
                throw new CommandException("工作模型与工程不匹配。");
            folder = Path.Combine(root, ".lapin", "projects", survey, "direct", draft);
            versions = Path.Combine(root, ".lapin", "versions");
        }
        else
        {
            if (Path.GetFileName(working) != "working.lapin") throw new CommandException("请打开工作模型。");
            versions = Path.GetFullPath(Path.Combine(folder, "..", "..", "versions"));
        }
        var path = HostFiles.Check(number > 0 ? Path.Combine(versions, $"v{number}.lapin")
            : Path.Combine(folder, (bool?)p["revision"] == true ? "base.lapin" : "draft.lapin"));
        var digest = (string?)p["digest"] ?? throw new CommandException("缺少比较基准。");
        var file = new FileInfo(path);
        if (!verify && _baseline is { } old && old.Path == path && old.Digest == digest
            && file.Length == old.Size && file.LastWriteTimeUtc == old.Written) return old;
        using var stream = File.OpenRead(path);
        if (Convert.ToHexStringLower(SHA256.HashData(stream)) != digest)
            throw new CommandException("版本文件已变化，请重新核对。");
        stream.Position = 0;
        var content = LapinPackage.Read(stream);
        var (entities, relations) = session.Upgraded(content.Entities, content.Relations);
        return _baseline = new(path, digest, stream.Length, file.LastWriteTimeUtc, entities, relations);
    }

    object WorkingChanges(JsonObject p)
    {
        var baseline = ReadBaseline(p);
        if ((bool?)p["preview"] == true)
        {
            var before = new Session(session.Catalog, session.Product);
            before.Load(baseline.Entities, baseline.Relations, baseline.Path);
            return ModelPreview.Compare(before, session, true);
        }

        // Compare native entities, not triangulation. Generate the mesh overlay only on demand.
        var originals = baseline.Entities.ToDictionary(e => e.Id);
        var (delta, relationDetails) = ModelPreview.Review(baseline.Entities, baseline.Relations,
            id => originals.GetValueOrDefault(id), session);
        // Index old hosting only when a removed opening actually needs it.
        var deletedHosts = new Dictionary<string, Entity>();
        var deletedFills = new Dictionary<string, Entity>();
        if (delta.Removed.Any(e => e.Class == IfcClass.OpeningElement))
            foreach (var rel in baseline.Relations)
            {
                if (rel.Class == IfcClass.RelVoidsElement && originals.TryGetValue(rel.Relating, out var wall))
                    foreach (var opening in rel.Related) deletedHosts[opening] = wall;
                if (rel.Class == IfcClass.RelFillsElement && rel.Related.FirstOrDefault() is { } id && originals.TryGetValue(id, out var door))
                    deletedFills[rel.Relating] = door;
            }
        var stamps = new Dictionary<string, long>();
        foreach (var tx in session.History.Done)
            foreach (var entry in tx.Entities) stamps[entry.Id] = tx.At.ToUnixTimeMilliseconds();
        var classes = session.Catalog.Classes.Where(c => c.Descriptor.Kind == "element")
            .Select(c => c.Descriptor.Class).ToHashSet();
        var views = new List<object>();
        var other = new List<object>();
        List<object> Rows(IReadOnlyList<EntityChange> changes, string change)
        {
            var rows = new List<object>();
            foreach (var e in changes)
            {
                long? at = stamps.TryGetValue(e.Id, out var time) ? time : null;
                if (e.Class == "LapinView") views.Add(new { id = e.Id, name = e.Name, change, at });
                else if (classes.Contains(e.Class))
                {
                    var current = session.Model.Get(e.Id);
                    var values = ModelPreview.Measurements(originals.GetValueOrDefault(e.Id), current, e.Fields);
                    Entity? fill = null, host = null;
                    if (e.Class == IfcClass.OpeningElement)
                    {
                        if (current != null)
                        {
                            host = session.Model.RelatingOf(e.Id, IfcClass.RelVoidsElement);
                            fill = session.Model.RelatedOf(e.Id, IfcClass.RelFillsElement).FirstOrDefault();
                        }
                        else
                        {
                            host = deletedHosts.GetValueOrDefault(e.Id);
                            fill = deletedFills.GetValueOrDefault(e.Id);
                        }
                    }
                    rows.Add(new { id = e.Id, name = e.Name, type = e.Class, fields = e.Fields, at, values,
                        host = host?.Name, fill = fill?.Name, focusId = fill?.Id });
                }
                else other.Add(new { id = e.Id, name = e.Name, type = e.Class, change, fields = e.Fields, at });
            }
            return rows;
        }
        return new
        {
            version = session.DocumentVersion,
            added = Rows(delta.Added, "added"), changed = Rows(delta.Changed, "changed"),
            removed = Rows(delta.Removed, "removed"), views, other, relationDetails,
            relations = new { added = delta.RelationsAdded, removed = delta.RelationsRemoved, changed = delta.RelationsChanged, rekeyed = delta.RelationsRekeyed }
        };
    }

    Diff RestoreElement(JsonObject p)
    {
        if ((long?)p["version"] != session.DocumentVersion)
            throw new CommandException("工作模型已变化，请刷新后重试。");
        var baseline = ReadBaseline(p, verify: true);
        var entities = baseline.Entities;
        var relations = baseline.Relations;
        var id = (string?)p["id"] ?? throw new CommandException("请选择构件。");
        var prior = entities.FirstOrDefault(e => e.Id == id);
        var current = session.Model.Get(id);
        if (prior == null && current == null) throw new CommandException("找不到该构件。");
        var name = (prior ?? current)!.Name;
        return session.Edit("还原 · " + name, edit =>
        {
            if (current != null && prior != null) { edit.Replace(prior); return; }
            if (prior == null)
            {
                edit.Remove(id);
                if (edit.EntityChanges.Any(c => c.Id != id && c.Before?.Class is not
                    (IfcClass.MaterialLayerSetUsage or IfcClass.OpeningElement)))
                    throw new CommandException("移除此构件也会删除关联构件，请先处理关联构件。");
                return;
            }
            edit.Add(prior);
            var restoring = new HashSet<string> { id };
            // The editor owns a filling's opening and a wall's layer usage. Remove()
            // removes these auxiliary records with their element, so recreate them too.
            foreach (var rel in relations.Where(r => r.Related.Contains(id) && edit.Model.Get(r.Relating) == null))
            {
                var owner = entities.FirstOrDefault(e => e.Id == rel.Relating);
                if (owner?.Class is IfcClass.MaterialLayerSetUsage or IfcClass.OpeningElement)
                {
                    edit.Add(owner);
                    restoring.Add(owner.Id);
                }
            }
            foreach (var r in relations.Where(r => restoring.Contains(r.Relating) || r.Related.Any(restoring.Contains)))
            {
                var existing = edit.Model.GetRelation(r.Id);
                if (existing != null && (existing.Class != r.Class || existing.Relating != r.Relating || restoring.Contains(r.Relating)))
                    throw new CommandException("关联关系已经变化，无法单独还原。");
                var added = r.Related.Where(restoring.Contains);
                var members = existing != null ? existing.Related.Union(added).ToArray()
                    : restoring.Contains(r.Relating) ? r.Related.ToArray() : added.ToArray();
                if (edit.Model.Get(r.Relating) == null || members.Any(m => edit.Model.Get(m) == null))
                    throw new CommandException("请先还原依赖的构件。");
                if (existing == null) edit.AddRelation(r with { Related = members });
                else edit.ReplaceRelation(existing with { Related = members });
            }
        });
    }
}
