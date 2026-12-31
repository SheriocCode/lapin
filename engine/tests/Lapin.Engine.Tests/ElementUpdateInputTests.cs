using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Model;
using Lapin.Platform;

namespace Lapin.Engine.Tests;

public class ElementUpdateInputTests
{
    sealed class Observer : ILapinModule, IDrivenElements
    {
        public string Id => "observer";
        public string Name => "Observer";
        public void Register(IModuleRegistry r) => r.Service<IDrivenElements>(this);
        public bool Drives(IModelView m, Entity e) => true;
        public List<string> Seen { get; } = [];
        public void Before(ICommandContext ctx, DrivenEdit edit, DrivenOutcome outcome)
        {
            if (edit.Command == "element.update") Seen.AddRange(edit.Ids);
        }
    }

    [Theory]
    [InlineData("42")]
    [InlineData("false")]
    [InlineData("{}")]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("\"  \"")]
    public void Rejects_the_whole_list_before_any_module_receives_a_subset(string invalid)
    {
        var observer = new Observer();
        var f = new Fixture(observer);
        var args = new JsonObject
        {
            ["ids"] = new JsonArray(f.Storey, JsonNode.Parse(invalid)),
            ["attrs"] = new JsonObject { ["height"] = 5 },
        };
        var error = Assert.Throws<CommandException>(() => f.Run("element.update", args));
        Assert.Equal(Refusal.InvalidArgument, error.Code);
        Assert.Empty(observer.Seen);
        Assert.Equal(3, f.Model.Get(f.Storey)!.Num("height"));
    }

    [Theory]
    [InlineData("{\"attrs\":{}}")]
    [InlineData("{\"ids\":\"other\",\"attrs\":{\"height\":5}}")]
    [InlineData("{\"ids\":{},\"attrs\":{\"height\":5}}")]
    public void A_valid_id_does_not_hide_a_bad_update_or_leave_a_batch_partly_applied(string json)
    {
        var observer = new Observer();
        var f = new Fixture(observer);
        var args = JsonNode.Parse(json)!.AsObject();
        args["id"] = f.Storey;
        var steps = new JsonArray(
            new JsonObject { ["command"] = "storey.update", ["args"] = new JsonObject { ["id"] = f.Storey, ["height"] = 4 } },
            new JsonObject { ["command"] = "element.update", ["args"] = args });
        Assert.Throws<CommandException>(() => f.Run("edit.batch", new JsonObject { ["steps"] = steps }));
        Assert.Empty(observer.Seen);
        Assert.Equal(3, f.Model.Get(f.Storey)!.Num("height"));
    }

    [Fact]
    public void Keeps_the_union_in_order_and_a_null_field_still_removes_its_value()
    {
        var observer = new Observer();
        var f = new Fixture(new ArchitectureModule(), observer);
        var a = f.Wall(0, 0, 4, 0);
        var b = f.Wall(0, 5, 4, 5);
        f.Run("element.update", new JsonObject
        {
            ["ids"] = new JsonArray(b, b), ["id"] = a,
            ["attrs"] = new JsonObject { ["baseOffset"] = 0.25 },
        });
        Assert.Equal([b, a], observer.Seen);
        foreach (var id in new[] { a, b }) Assert.Equal(0.25, f.Bounds(id).Min.Z, 9);
        f.Run("element.update", new JsonObject
        {
            ["ids"] = null, ["id"] = a, ["attrs"] = new JsonObject { ["baseOffset"] = null },
        });
        Assert.False(f.Model.Get(a)!.Attrs.ContainsKey("baseOffset"));
        Assert.Equal(0, f.Bounds(a).Min.Z, 9);
        Assert.Equal(0.25, f.Bounds(b).Min.Z, 9);
        f.Session.Undo();
        Assert.Equal(0.25, f.Bounds(a).Min.Z, 9);
        f.Session.Redo();
        Assert.Equal(0, f.Bounds(a).Min.Z, 9);
    }
}
