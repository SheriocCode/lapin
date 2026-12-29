using System.Text.Json.Nodes;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;

namespace Lapin.Protocol;

public sealed partial class EngineDispatcher
{
    // Only offer steps on the current author's native undo stack. Sequence numbers
    // are scoped to this document and to the revision checked by AstraOperation.
    IEnumerable<Transaction> RecentAstraSteps() => session.History.UndoStepsOf(session.Author).Take(20);

    string? RevertConflict(Transaction step)
    {
        if (step.Count > 100 || step.Entities.Count == 0) return "请在编辑器中核对该步骤";
        var touched = step.TouchedIds().ToHashSet();
        if (session.History.Done.Reverse().TakeWhile(t => t.Seq != step.Seq)
            .Any(t => t.TouchedIds().Any(touched.Contains))) return "后续操作涉及相同对象";
        return null;
    }

    object AstraRecent(JsonObject args)
    {
        var id = (string?)args["id"];
        return new { steps = RecentAstraSteps()
            .Where(t => id == null || t.TouchedIds().Contains(id)).Take(6).Select(t =>
            {
                var conflict = RevertConflict(t);
                return new {
                    seq = t.Seq, at = t.At, label = t.Label.StartsWith("Astra · ", StringComparison.Ordinal) ? "Astra" : t.Label,
                    canRevert = conflict == null, conflict, total = t.Count,
                    entities = t.Entities.Take(100).Select(c => new {
                        id = c.Id, name = (c.After ?? c.Before)?.Name, type = (c.After ?? c.Before)?.Class,
                        change = c.Before == null ? "added" : c.After == null ? "removed" : "changed",
                        fields = c.Before != null && c.After != null ? ModelCompare.Fields(c.Before, c.After) : [],
                        values = c.Before != null && c.After != null ? ModelPreview.Measurements(c.Before, c.After, ModelCompare.Fields(c.Before, c.After)) : null
                    }).ToArray(),
                    relations = t.Relations.Take(100).Select(c => new {
                        id = c.Id, type = (c.After ?? c.Before)?.Class,
                        change = c.Before == null ? "added" : c.After == null ? "removed" : "changed",
                        participants = Transaction.Concerned(c).Skip(1).Take(12).ToArray()
                    }).ToArray()
                };
            }).ToArray() };
    }

    static HashSet<string> RestoreIds(JsonObject args)
    {
        if (args["ids"] is not JsonArray { Count: > 0 and <= 100 } ids)
            throw new CommandException("请提供要还原的构件编号。");
        var result = ids.Select(n => (string?)n ?? "").ToHashSet();
        if (result.Count != ids.Count || result.Contains("")) throw new CommandException("构件编号重复或为空。");
        return result;
    }

    // Write the inverse as part of the caller's open step. Popping the actual
    // undo stack here would bypass rollback on cancellation or disconnection.
    Diff AstraRevert(JsonObject args)
    {
        var step = RecentAstraSteps().FirstOrDefault(t => t.Seq == (long?)args["seq"])
            ?? throw new CommandException("操作历史已变化，请重新核对。");
        if (RevertConflict(step) is { } reason) throw new CommandException(reason);
        if (!RestoreIds(args).SetEquals(step.Entities.Select(c => c.Id)))
            throw new CommandException("请先核对该步涉及的全部构件，不能只撤销其中一部分。");
        var entities = session.Model.Entities.ToDictionary(e => e.Id);
        var relations = session.Model.Relations.ToDictionary(r => r.Id);
        var inverse = History.Backwards(step);
        foreach (var change in inverse.Entities)
        {
            var now = entities.GetValueOrDefault(change.Id);
            if (change.Before == null ? now != null : now == null || !ModelCompare.Same(now, change.Before))
                throw new CommandException("构件已变化，请重新核对。");
            if (change.After == null) entities.Remove(change.Id);
            else entities[change.Id] = change.After;
        }
        foreach (var change in inverse.Relations)
        {
            var now = relations.GetValueOrDefault(change.Id);
            if (change.Before == null ? now != null : now == null || !ModelCompare.Same(now, change.Before))
                throw new CommandException("关联关系已变化，请重新核对。");
            if (change.After == null) relations.Remove(change.Id);
            else relations[change.Id] = change.After;
        }
        return session.Edit("还原历史操作", edit => ModelCompare.Apply(edit, entities.Values.ToArray(), relations.Values.ToArray()));
    }

    // Restore existing native records and their original path joins only. A
    // changed neighbour or unrelated dependency must not be silently rewritten.
    Diff AstraRestoreVersion(JsonObject p, JsonObject args)
    {
        var ids = RestoreIds(args);
        var baseline = ReadBaseline(p, verify: true);
        var original = baseline.Entities.ToDictionary(e => e.Id);
        foreach (var id in ids)
            if (!original.TryGetValue(id, out var old) || session.Model.Get(id)?.Class != old.Class)
                throw new CommandException("仅能还原两个版本中均存在的同类构件。");
        // A missing opening, type change or different host needs its own resolution.
        // Ignore unrelated changes inside shared lists (e.g. another column on this floor).
        var dependencies = baseline.Relations.Where(r => r.Class != IfcClass.RelConnectsPathElements)
            .ToDictionary(r => r.Id);
        foreach (var now in session.Model.Relations.Where(r => r.Class != IfcClass.RelConnectsPathElements))
        {
            dependencies.Remove(now.Id, out var old);
            if (old != null && ModelCompare.Same(old, now)) continue;
            if (Transaction.Concerned(new Change<Relation>(now.Id, old, now, 0)).Any(ids.Contains))
                throw new CommandException("构件的宿主、类型或其他关联有变化，请先核对关联。");
        }
        if (dependencies.Values.Any(r => ids.Contains(r.Relating) || r.Related.Any(ids.Contains)))
            throw new CommandException("构件原有关联缺失，请先核对关联。");
        bool Join(Relation r) => r.Class == IfcClass.RelConnectsPathElements &&
            (ids.Contains(r.Relating) || r.Related.Any(ids.Contains));
        var prior = baseline.Relations.Where(Join).ToDictionary(r => r.Id);
        var current = session.Model.Relations.Where(Join).ToDictionary(r => r.Id);
        foreach (var r in prior.Values.Concat(current.Values))
            foreach (var id in r.Related.Prepend(r.Relating))
                if (!ids.Contains(id) && (!original.TryGetValue(id, out var old) ||
                    session.Model.Get(id) is not { } now || !ModelCompare.Same(old, now)))
                    throw new CommandException("相接构件也有改动，请先核对还原范围。");
        foreach (var r in prior.Values)
            if (!current.ContainsKey(r.Id) && session.Model.GetRelation(r.Id) != null)
                throw new CommandException("原连接编号已被占用。");
        if (ids.All(id => ModelCompare.Same(original[id], session.Model.Get(id)!)) &&
            current.Count == prior.Count && prior.Values.All(r => current.TryGetValue(r.Id, out var now) && ModelCompare.Same(now, r)))
            throw new CommandException("所选构件及连接已经与提交一致。");
        return session.Edit("从提交还原构件", edit =>
        {
            foreach (var id in ids)
                if (!ModelCompare.Same(original[id], edit.Model.Get(id)!)) edit.Replace(original[id]);
            foreach (var id in current.Keys.Except(prior.Keys)) edit.RemoveRelation(id);
            foreach (var r in prior.Values)
                if (!current.TryGetValue(r.Id, out var now)) edit.AddRelation(r);
                else if (!ModelCompare.Same(r, now)) edit.ReplaceRelation(r);
        });
    }
}
