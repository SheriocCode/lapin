using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Geometry;
using Lapin.Mep;
using Lapin.Package;
using Lapin.Platform;
using Lapin.Protocol;

namespace Lapin.Engine.Tests;

public class MepRunEndValidationTests
{
    static (ulong, ulong)[] Shape(MepFixture f, string id) =>
        f.Session.Geometry(id)!.Parts.Select(p => SolidHash.Of(p.Solid)).ToArray();

    [Fact]
    public void Uppercase_end_cannot_create_an_invisible_branch()
    {
        var f = new MepFixture();
        var system = f.System();
        var trunk = f.Draw(system, MepFixture.Pts((0, 0), (8, 0)));
        var run = f.Draw(system, MepFixture.Pts((4, 5), (4, 3)));
        var before = Shape(f, trunk);
        var error = Record.Exception(() => f.Run("mep.connect", new()
        {
            ["runId"] = run, ["end"] = "END", ["to"] = new JsonObject { ["runId"] = trunk, ["station"] = 4 }
        }));
        var edges = f.Model.RelationsOf(run, Runs.Connects).Count();
        var open = f.Open(system).Count;
        var changed = !before.SequenceEqual(Shape(f, trunk));
        Assert.True(edges == 0 && open == 4 && !changed, $"Edges {edges}, open ends {open}, trunk changed {changed}");
        Assert.IsType<CommandException>(error);
    }

    [Fact]
    public void Native_writers_reject_invalid_ends_before_accessing_the_edit_context()
    {
        var f = new MepFixture();
        var system = f.System();
        var run = f.Model.Get(f.Draw(system, MepFixture.Pts((4, 5), (4, 3))))!;
        var trunk = f.Model.Get(f.Draw(system, MepFixture.Pts((0, 0), (8, 0))))!;
        var node = f.Model.Get(f.Node(system, "boiler", 4, 6))!;

        // No edit context is available to remove an edge or allocate an ID.
        Assert.Throws<CommandException>(() => Runs.ConnectToRun(null!, run, "END", trunk, 4));
        Assert.Throws<CommandException>(() => Runs.Connect(null!, run, "start ", node, null));
        Assert.Throws<CommandException>(() => Runs.Disconnect(null!, run, "Start"));
    }

    static JsonNode Snapshot(MepFixture f, string system, params string[] runs) =>
        JsonSerializer.SerializeToNode(new
        {
            f.Model.Entities,
            f.Model.Relations,
            Network = f.Session.Query("mep.network", new JsonObject { ["systemId"] = system }),
            Open = f.Open(system),
            Runs = runs.Select(id => new
            {
                Shape = Shape(f, id).Select(h => new { h.Item1, h.Item2 }),
                Quantities = f.Session.Quantities(id)
            })
        })!;

    [Theory]
    [InlineData("END")]
    [InlineData("Start")]
    [InlineData("start ")]
    [InlineData(" end")]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData(null)]
    public void Invalid_end_preserves_both_occupied_ends(string? end)
    {
        var f = new MepFixture();
        var system = f.System();
        var boiler = f.Node(system, "boiler", 4, 6);
        var radiator = f.Node(system, "radiator", 6, 3);
        var trunk = f.Draw(system, MepFixture.Pts((0, 0), (8, 0)));
        var other = f.Draw(f.System(), MepFixture.Pts((0, 1), (8, 1)));
        var run = f.Draw(system, MepFixture.Pts((4, 5), (4, 3)),
            new() { ["nodeId"] = boiler }, new() { ["runId"] = trunk, ["station"] = 4 });
        var before = Snapshot(f, system, run, trunk, other);

        void Reject(string command, JsonObject args)
        {
            args["runId"] = run;
            args["end"] = end;
            var error = Assert.Throws<CommandException>(() => f.Run(command, args));
            Assert.Contains("start", error.Message);
            Assert.True(JsonNode.DeepEquals(before, Snapshot(f, system, run, trunk, other)));
        }

        Reject("mep.connect", new() { ["to"] = new JsonObject { ["runId"] = trunk } });
        Reject("mep.connect", new() { ["to"] = new JsonObject { ["runId"] = other } });
        Reject("mep.connect", new() { ["to"] = new JsonObject { ["nodeId"] = radiator } });
        Reject("mep.disconnect", new());
    }

    [Theory]
    [InlineData(0)]
    [InlineData(4)]
    [InlineData(8)]
    public void Default_end_connects_and_disconnects_across_history_and_reopen(double station)
    {
        var f = new MepFixture();
        var system = f.System();
        var trunk = f.Draw(system, MepFixture.Pts((0, 0), (8, 0)));
        var run = f.Draw(system, MepFixture.Pts((station, 5), (station, 3)));
        var other = f.Draw(f.System(), MepFixture.Pts((0, 1), (8, 1)));
        var original = Snapshot(f, system, run, trunk);
        f.Run("mep.connect", new()
        {
            ["runId"] = run, ["to"] = new JsonObject { ["runId"] = trunk, ["station"] = station }
        });
        Assert.Equal(new RunEnd(null, null, trunk, station), Runs.EndOf(f.Model, f.Model.Get(run)!, "end"));
        Assert.Equal(5, f.Session.Quantities(run).Single().Quantities.Single(q => q.Name == "Length").Value, 6);
        var connected = Snapshot(f, system, run, trunk);
        var error = Assert.Throws<CommandException>(() => f.Run("mep.connect", new()
        {
            ["runId"] = run, ["end"] = "end", ["to"] = new JsonObject { ["runId"] = other }
        }));
        Assert.Contains("own system", error.Message);
        Assert.True(JsonNode.DeepEquals(connected, Snapshot(f, system, run, trunk)));
        f.Session.Undo();
        Assert.True(JsonNode.DeepEquals(original, Snapshot(f, system, run, trunk)));
        f.Session.Redo();
        Assert.True(JsonNode.DeepEquals(connected, Snapshot(f, system, run, trunk)));

        using var stream = new MemoryStream();
        ProjectPackage.Write(f.Session, stream);
        stream.Position = 0;
        var content = LapinPackage.Read(stream);
        var reopened = new MepFixture();
        reopened.Session.Load(content.Entities, content.Relations, null, content.Classes);
        Assert.True(JsonNode.DeepEquals(connected, Snapshot(reopened, system, run, trunk)));
        reopened.Run("mep.disconnect", new() { ["runId"] = run });
        Assert.True(JsonNode.DeepEquals(original, Snapshot(reopened, system, run, trunk)));
    }
}
