using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Geometry;
using Lapin.Mep;
using Lapin.Package;
using Lapin.Platform;
using Lapin.Protocol;

namespace Lapin.Engine.Tests;

public class MepConnectionTargetTests
{
    readonly MepFixture f = new();
    readonly string system, source, first, second, node;

    public MepConnectionTargetTests()
    {
        system = f.System();
        first = f.Draw(system, MepFixture.Pts((0, 6), (8, 6)));
        second = f.Draw(system, MepFixture.Pts((0, 0), (8, 0)));
        source = f.Draw(system, MepFixture.Pts((4, 10), (4, 7)));
        node = f.Node(system, "boiler", 4, 12);
    }

    JsonNode Snapshot(MepFixture fixture) => JsonSerializer.SerializeToNode(new
    {
        fixture.Model.Entities,
        fixture.Model.Relations,
        Network = fixture.Session.Query("mep.network", new JsonObject { ["systemId"] = system }),
        Open = fixture.Open(system),
        Runs = new[] { source, first, second }.Select(id => new
        {
            Mesh = fixture.Session.Geometry(id)!.Parts.Select(p => SolidHash.Of(p.Solid)).Select(h => new { h.Item1, h.Item2 }),
            Amounts = fixture.Session.Quantities(id)
        })
    })!;

    JsonObject Target(string id) => new() { ["runId"] = source, ["to"] = new JsonObject { ["runId"] = id } };

    [Fact]
    public void Rejected_replacement_preserves_graph_mesh_quantities_and_history()
    {
        var original = Snapshot(f);
        f.Run("mep.connect", Target(first));
        var connected = Snapshot(f);
        Assert.Equal(4, f.Session.Quantities(source).Single().Quantities.Single(q => q.Name == "Length").Value, 6);

        void Reject(JsonObject args)
        {
            var error = Assert.Throws<CommandException>(() => f.Run("mep.connect", args));
            Assert.DoesNotContain("PRIVATE", error.Message);
            Assert.True(JsonNode.DeepEquals(connected, Snapshot(f)));
        }

        void RejectTarget(JsonNode? target) => Reject(new() { ["runId"] = source, ["to"] = target });
        Reject(new() { ["runId"] = source });
        RejectTarget(new JsonObject());
        RejectTarget(null);
        RejectTarget("PRIVATE");
        RejectTarget(new JsonArray());
        RejectTarget(new JsonObject { ["nodeId"] = node, ["runId"] = second });
        RejectTarget(new JsonObject { ["nodeId"] = node, ["station"] = 0 });
        RejectTarget(new JsonObject { ["runId"] = second, ["port"] = "in" });
        RejectTarget(new JsonObject { ["runId"] = second, ["end"] = "start" });
        RejectTarget(new JsonObject { ["runId"] = second, ["PRIVATE"] = 3 });
        RejectTarget(new JsonObject { ["nodeId"] = node, ["port"] = "PRIVATE" });
        foreach (var bad in new JsonNode?[] { null, " ", 2, true, new JsonObject() })
        {
            RejectTarget(new JsonObject { ["runId"] = bad?.DeepClone() });
            RejectTarget(new JsonObject { ["nodeId"] = bad?.DeepClone() });
            RejectTarget(new JsonObject { ["nodeId"] = node, ["port"] = bad?.DeepClone() });
            Reject(new() { ["runId"] = bad?.DeepClone(), ["nodeId"] = node });
        }
        foreach (var key in new[] { "nodeId", "port", "station", "at", "PRIVATE" })
        {
            var args = Target(second);
            args[key] = node;
            Reject(args);
        }
        Reject(new() { ["runId"] = source, ["nodeId"] = node, ["to"] = null });

        RejectTarget(new JsonObject { ["runId"] = second, ["station"] = 3, ["at"] = new JsonArray(3, 0) });
        foreach (var bad in new JsonNode?[] { null, true, "PRIVATE", "NaN", "Infinity", "1e999", double.NaN, new JsonObject(), new JsonArray() })
        {
            RejectTarget(new JsonObject { ["runId"] = second, ["station"] = bad?.DeepClone() });
            RejectTarget(new JsonObject { ["runId"] = second, ["at"] = bad?.DeepClone() });
            RejectTarget(new JsonObject { ["runId"] = second, ["at"] = new JsonArray(1, bad?.DeepClone()) });
        }
        RejectTarget(new JsonObject { ["runId"] = second, ["at"] = new JsonArray(3) });

        f.Session.Undo();
        Assert.True(JsonNode.DeepEquals(original, Snapshot(f)));
        f.Session.Redo();
        Assert.True(JsonNode.DeepEquals(connected, Snapshot(f)));
        using var stream = new MemoryStream();
        ProjectPackage.Write(f.Session, stream);
        stream.Position = 0;
        var content = LapinPackage.Read(stream);
        var reopened = new MepFixture();
        reopened.Session.Load(content.Entities, content.Relations, null, content.Classes);
        Assert.True(JsonNode.DeepEquals(connected, Snapshot(reopened)));
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"station\":\"bad\"}")]
    [InlineData("{\"station\":2}")]
    public void Batch_keeps_first_step_only_if_second_succeeds(string spec)
    {
        var before = Snapshot(f);
        var target = JsonNode.Parse(spec)!.AsObject();
        if (target.Count > 0) target["runId"] = second;
        JsonObject Step(JsonObject args) => new() { ["command"] = "mep.connect", ["args"] = args };
        var batch = new JsonObject { ["steps"] = new JsonArray(Step(Target(first)), Step(new() { ["runId"] = source, ["to"] = target })) };
        if (target["station"] is JsonValue v && v.TryGetValue<int>(out _))
        {
            f.Run("edit.batch", batch);
            Assert.Equal(new RunEnd(null, null, second, 2), Runs.EndOf(f.Model, f.Model.Get(source)!, "end"));
            f.Session.Undo();
        }
        else Assert.Throws<CommandException>(() => f.Run("edit.batch", batch));
        Assert.True(JsonNode.DeepEquals(before, Snapshot(f)));
    }

    [Theory]
    [InlineData("{}", 4)]
    [InlineData("{\"station\":\"2.5e0\"}", 2.5)]
    [InlineData("{\"station\":-1}", 0)]
    [InlineData("{\"station\":1e3}", 8)]
    [InlineData("{\"at\":[6,1]}", 6)]
    [InlineData("{\"at\":[\"3e0\",1,5]}", 3)]
    public void Run_location(string spec, double expected)
    {
        var target = JsonNode.Parse(spec)!.AsObject();
        target["runId"] = second;
        f.Run("mep.connect", new() { ["runId"] = source, ["to"] = target, ["storeyId"] = f.Storey });
        Assert.Equal(new RunEnd(null, null, second, expected), Runs.EndOf(f.Model, f.Model.Get(source)!, "end"));
    }

    [Theory]
    [InlineData(1e200, 0, 12)]
    [InlineData(3, 1e200, 3)]
    public void Distant_plan_point_does_not_replace_an_existing_branch_with_station_zero(double x, double y, double expected)
    {
        var trunk = f.Draw(system, MepFixture.Pts((0, 0), (12, 0)));
        f.Run("mep.connect", Target(first));
        var before = Snapshot(f);
        var args = Target(trunk);
        args["to"]!["at"] = new JsonArray(x, y);
        f.Run("mep.connect", args);
        Assert.Equal(new RunEnd(null, null, trunk, expected), Runs.EndOf(f.Model, f.Model.Get(source)!, "end"));
        f.Session.Undo();
        Assert.True(JsonNode.DeepEquals(before, Snapshot(f)));
    }

    [Theory]
    [InlineData(1e200, 0, 12)]
    [InlineData(9, 1e200, 9)]
    [InlineData(9, 1e12, 9)]
    public void Distant_point_can_project_to_a_later_segment(double x, double y, double expected)
    {
        var (station, distance) = Pipes.Nearest([new(0, 0), new(6, 0), new(12, 0)], new(x, y));
        Assert.Equal(expected, station);
        Assert.Equal(Math.Max(x, y), distance);
    }

    [Fact]
    public void Projection_handles_overflowing_dot_products_and_keeps_the_first_exact_tie()
    {
        var diagonal = Pipes.Nearest([new(0, 0), new(12, 12)], new(1e308, -9e307));
        Assert.Equal(Math.Sqrt(288), diagonal.Station);
        Assert.True(double.IsFinite(diagonal.Distance));
        var parallel = Pipes.Nearest([new(0, 0), new(12, 0), new(12, 2), new(0, 2)], new(3, 1));
        Assert.Equal((3d, 1d), parallel);
    }

    [Fact]
    public void Flat_node_with_automatic_or_named_port()
    {
        var args = new JsonObject { ["runId"] = source, ["end"] = "start", ["nodeId"] = node };
        f.Run("mep.connect", args);
        var connection = Runs.EndOf(f.Model, f.Model.Get(source)!, "start")!;
        Assert.Equal(node, connection.NodeId);
        args["port"] = connection.Port;
        f.Run("mep.connect", args);
        Assert.Equal(connection, Runs.EndOf(f.Model, f.Model.Get(source)!, "start"));
    }
}
