using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Drafting;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;
using Lapin.Protocol;
using Lapin.Studio;

namespace Lapin.Engine.Tests;

public sealed class PartDefinitionRoundTripTests
{
    static Fixture F() => new(new ArchitectureModule(), new DraftingModule(), new StudioModule());
    static JsonArray J(params JsonNode?[] v) => new(v);

    // A shelf: W and D the instance's, T and the tilt A the type's, N a count, a finish, a lip when HasLip; Area derived.
    static JsonObject Shelf() => new()
    {
        ["ifcClass"] = "IfcFurnishingElement",
        ["params"] = J(
            new JsonObject { ["key"] = "W", ["default"] = 0.6, ["description"] = "The width" },
            new JsonObject { ["key"] = "D", ["default"] = 0.3 },
            new JsonObject { ["key"] = "T", ["default"] = 0.02, ["instance"] = false },
            new JsonObject { ["key"] = "A", ["kind"] = "angle", ["default"] = 90, ["instance"] = false },
            new JsonObject { ["key"] = "N", ["kind"] = "integer", ["default"] = 2 },
            new JsonObject { ["key"] = "Finish", ["kind"] = "text", ["default"] = "Oak" },
            new JsonObject { ["key"] = "HasLip", ["kind"] = "bool", ["default"] = 0 },
            new JsonObject { ["key"] = "Area", ["kind"] = "number", ["formula"] = "W * D" }),
        ["bodies"] = J(
            new JsonObject { ["name"] = "Board", ["plane"] = "xy", ["points"] = J(J(0, 0), J("W", 0), J("W", "D"), J(0, "D")), ["depth"] = "T" },
            new JsonObject { ["name"] = "Lip", ["plane"] = "xz", ["when"] = "HasLip", ["points"] = J(J(0, 0), J("W", 0), J("W", 0.05), J(0, 0.05)), ["depth"] = "T" }),
    };

    static JsonObject Args(JsonObject def, bool? constrain, string? id = null)
    {
        var args = new JsonObject { ["def"] = def };
        if (id == null) args["name"] = "Shelf";
        else args["id"] = id;
        if (constrain.HasValue) args["constrain"] = constrain.Value;
        return args;
    }

    static string Create(Fixture f, bool? constrain) =>
        (string)f.Run("studio.createPart", Args(Shelf(), constrain))!["id"]!;

    static JsonObject Def(Fixture f, string type) => Parts.DefOf(f.Model.Get(type))!;

    // Freeze values before the next write/load/edit. Compare the persisted model and doc.nodes
    // independently: a RelationDto does not carry relation attributes.
    static JsonObject Graph(IEnumerable<Entity> entities, IEnumerable<Relation> relations, string type)
    {
        var nodes = entities.OrderBy(e => e.Id, StringComparer.Ordinal).ToArray();
        return new JsonObject
        {
            ["entities"] = JsonSerializer.SerializeToNode(nodes),
            ["relations"] = JsonSerializer.SerializeToNode(relations.OrderBy(r => r.Id, StringComparer.Ordinal)),
            ["def"] = Parts.DefOf(nodes.Single(e => e.Id == type))!.DeepClone(),
        };
    }

    static JsonObject Capture(Fixture f, string type, string[] ids)
    {
        var state = Graph(f.Model.Entities, f.Model.Relations, type);
        var dto = f.Session.Nodes();
        state["doc.nodes"] = JsonSerializer.SerializeToNode(dto.Nodes.OrderBy(n => n.Id, StringComparer.Ordinal));
        state["doc.relations"] = JsonSerializer.SerializeToNode(dto.Relations.OrderBy(r => r.Id, StringComparer.Ordinal));
        var snap = f.Session.Snapshot();
        foreach (var (id, i) in ids.Select((id, i) => (id, i)))
        {
            var render = snap.Render.Single(r => r.NodeId == id).Instance!;
            var mesh = snap.Meshes!.Single(m => m.Id == render.Mesh);
            var geometry = f.Session.Geometry(id)!;
            Assert.Equal(geometry.Instance!.Body, render.Mesh);
            Assert.NotEmpty(mesh.Parts);
            Assert.All(mesh.Parts, p =>
            {
                Assert.NotEmpty(p.Positions);
                Assert.NotEmpty(p.Indices);
            });
            state[$"key{i}"] = render.Mesh;
            state[$"mesh{i}"] = JsonSerializer.SerializeToNode(new { mesh.Parts, mesh.Box });
            state[$"matrix{i}"] = JsonSerializer.SerializeToNode(render.Matrix);
            state[$"solids{i}"] = JsonSerializer.SerializeToNode(geometry.Parts.Select(p => new
            {
                p.Solid.Tag,
                Vertices = p.Solid.Vertices.Select(v => new { v.X, v.Y, v.Z }),
                Faces = p.Solid.Faces.Select(face => new { face.Outer, face.Holes, face.Tag, face.Normal.X, face.Normal.Y, face.Normal.Z }),
            }));
            state[$"values{i}"] = JsonSerializer.SerializeToNode(Parts.ValuesIn(f.Model, Def(f, type), f.Model.Get(id)!));
            state[$"quantities{i}"] = JsonSerializer.SerializeToNode(f.Session.Quantities(id));
        }
        return state;
    }

    static byte[] Save(Fixture f)
    {
        using var stream = new MemoryStream();
        ProjectPackage.Write(f.Session, stream);
        return stream.ToArray();
    }

    static void CheckDimensions(Fixture f, string type, string[] ids, double firstWidth, double thickness)
    {
        for (var i = 0; i < ids.Length; i++)
        {
            var width = i == 0 ? firstWidth : i % 2 == 1 ? 0.9 : 0.6;
            var values = Parts.ValuesIn(f.Model, Def(f, type), f.Model.Get(ids[i])!);
            Assert.Equal(width, values["W"]);
            Assert.Equal(thickness, values["T"]);
            Assert.Equal(width * 0.3, values["Area"], 12);
            var quantities = f.Session.Quantities(ids[i]).SelectMany(q => q.Quantities);
            Assert.Equal(width * 0.3 * thickness, quantities.Single(q => q.Name == "NetVolume").Value, 9);
        }
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(null, true)]
    [InlineData(true, true)]
    [InlineData(false, true)]
    public void Formula_corners_survive_first_load_and_resave(bool? constrain, bool update)
    {
        var f = F();
        var type = Create(f, update ? true : constrain);
        var ids = new string[4];
        for (var i = 0; i < ids.Length; i++)
        {
            var args = new JsonObject { ["typeId"] = type, ["storeyId"] = f.Storey, ["at"] = J(i * 1.5, 0), ["rotation"] = i * 30 };
            if (i % 2 == 1) args["values"] = new JsonObject { ["W"] = 0.9 };
            ids[i] = (string)f.Run("studio.placePart", args)!["id"]!;
        }
        if (update)
        {
            var replacement = Shelf();
            replacement["params"]![0]!["description"] = "Updated width";
            f.Run("studio.updatePart", Args(replacement, constrain, type));
            Assert.Equal("Updated width", (string?)Def(f, type)["params"]![0]!["description"]);
        }
        // Collect all differences so a changed definition cannot hide an independent mesh or edit failure.
        var failures = new List<string>();
        if (constrain == true && (Def(f, type)["sketches"] as JsonArray)?.Count != 2)
            failures.Add("constrain: true did not produce both sketches before save");

        void Compare(string stage, JsonObject expected, JsonObject actual)
        {
            var changed = expected.Select(p => p.Key).Union(actual.Select(p => p.Key))
                .Where(k => !expected.ContainsKey(k) || !actual.ContainsKey(k) || !JsonNode.DeepEquals(expected[k], actual[k])).ToArray();
            if (changed.Length > 0) failures.Add($"{stage}: {string.Join(", ", changed)}");
        }

        Fixture RoundTrip(Fixture source, string stage)
        {
            var graph = Graph(source.Model.Entities, source.Model.Relations, type);
            var before = Capture(source, type, ids);
            var bytes = Save(source);
            Compare(stage + " after save", before, Capture(source, type, ids));
            var raw = LapinPackage.Read(new MemoryStream(bytes));
            Compare(stage + " package", graph, Graph(raw.Entities, raw.Relations, type));
            var opened = F();
            opened.Session.Load(raw.Entities, raw.Relations, null, raw.Classes);
            Compare(stage + " load", before, Capture(opened, type, ids));
            return opened;
        }

        var first = RoundTrip(f, "first");
        var second = RoundTrip(first, "second");
        var sessions = new[] { f, first, second };
        foreach (var session in sessions)
        {
            CheckDimensions(session, type, ids, 0.6, 0.02);
            session.Run("studio.setPartValues", new JsonObject { ["ids"] = J(ids[0]), ["values"] = new JsonObject { ["W"] = 0.75 } });
            CheckDimensions(session, type, ids, 0.75, 0.02);
        }
        Compare("first instance edit", Capture(f, type, ids), Capture(first, type, ids));
        Compare("second instance edit", Capture(f, type, ids), Capture(second, type, ids));
        foreach (var session in sessions)
        {
            session.Run("studio.updatePartParam", new JsonObject { ["partId"] = type, ["key"] = "T", ["changes"] = new JsonObject { ["default"] = 0.04 } });
            CheckDimensions(session, type, ids, 0.75, 0.04);
        }
        Compare("first type edit", Capture(f, type, ids), Capture(first, type, ids));
        Compare("second type edit", Capture(f, type, ids), Capture(second, type, ids));
        Assert.True(failures.Count == 0, string.Join(Environment.NewLine, failures));
    }

    [Fact]
    public void Existing_sketches_survive_update_without_duplication()
    {
        var f = F();
        var type = Create(f, true);
        var original = (JsonObject)Def(f, type).DeepClone();
        Assert.Equal(2, original["sketches"]!.AsArray().Count);
        f.Run("studio.updatePart", Args((JsonObject)original.DeepClone(), true, type));
        Assert.True(JsonNode.DeepEquals(original, Def(f, type)));
        var raw = LapinPackage.Read(new MemoryStream(Save(f)));
        var opened = F();
        opened.Session.Load(raw.Entities, raw.Relations, null, raw.Classes);
        Assert.True(JsonNode.DeepEquals(original, Def(opened, type)));
    }

    [Theory]
    [InlineData(null)]
    [InlineData(true)]
    [InlineData(false)]
    public void Literal_corners_without_parameters_survive_first_load(bool? constrain)
    {
        var f = F();
        var def = new JsonObject
        {
            ["params"] = new JsonArray(),
            ["bodies"] = J(new JsonObject { ["points"] = J(J(0, 0), J(1, 0), J(1, 1), J(0, 1)), ["depth"] = 1 }),
        };
        var type = (string)f.Run("studio.createPart", Args(def, constrain))!["id"]!;
        var before = Graph(f.Model.Entities, f.Model.Relations, type);
        var raw = LapinPackage.Read(new MemoryStream(Save(f)));
        Assert.True(JsonNode.DeepEquals(before, Graph(raw.Entities, raw.Relations, type)));
        var opened = F();
        opened.Session.Load(raw.Entities, raw.Relations, null, raw.Classes);
        Assert.True(JsonNode.DeepEquals(before, Graph(opened.Model.Entities, opened.Model.Relations, type)));
    }

    [Theory]
    [InlineData(null)]
    [InlineData(false)]
    public void Reopened_corners_can_be_constrained_undone_redone_and_edited(bool? constrain)
    {
        var f = F();
        var type = Create(f, constrain);
        var id = (string)f.Run("studio.placePart", new JsonObject { ["typeId"] = type, ["storeyId"] = f.Storey, ["at"] = J(0, 0) })!["id"]!;

        Fixture Reopen(Fixture source)
        {
            var before = Capture(source, type, [id]);
            var raw = LapinPackage.Read(new MemoryStream(Save(source)));
            var opened = F();
            opened.Session.Load(raw.Entities, raw.Relations, null, raw.Classes);
            Assert.True(JsonNode.DeepEquals(before, Capture(opened, type, [id])));
            return opened;
        }

        var opened = Reopen(f);
        Assert.Equal("W", (string?)Def(opened, type)["bodies"]![0]!["points"]![1]![0]);
        var corners = Capture(opened, type, [id]);
        opened.Run("studio.constrainPart", new JsonObject { ["id"] = id });
        var constrained = Capture(opened, type, [id]);
        Assert.Equal(2, Def(opened, type)["sketches"]!.AsArray().Count);
        CheckDimensions(opened, type, [id], 0.6, 0.02);
        opened.Session.Undo();
        Assert.True(JsonNode.DeepEquals(corners, Capture(opened, type, [id])));
        opened.Session.Redo();
        Assert.True(JsonNode.DeepEquals(constrained, Capture(opened, type, [id])));

        // Halve one corner's x coordinate to make the board a trapezoid.
        var sketch = Def(opened, type)["sketches"]![0]!;
        var width = sketch["constraints"]!.AsArray().First(c => (string?)c!["formula"] == "W")!;
        opened.Run("studio.partSketchUpdateConstraint", new JsonObject
        {
            ["partId"] = type, ["sketchId"] = (string)sketch["id"]!, ["id"] = (string)width["id"]!, ["formula"] = "W / 2",
        });
        var edited = Reopen(opened);
        var volume = edited.Session.Quantities(id).SelectMany(q => q.Quantities).Single(q => q.Name == "NetVolume");
        Assert.Equal(0.75 * 0.6 * 0.3 * 0.02, volume.Value, 9);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(true)]
    [InlineData(false)]
    public void Invalid_default_cannot_create_or_replace_a_part(bool? constrain)
    {
        var f = F();
        var type = Create(f, true);
        var before = Graph(f.Model.Entities, f.Model.Relations, type);
        var invalid = Shelf();
        invalid["params"]![0]!["default"] = -1;
        invalid["params"]![0]!["min"] = 0.1;
        Assert.Throws<CommandException>(() => f.Run("studio.createPart", Args((JsonObject)invalid.DeepClone(), constrain)));
        Assert.Throws<CommandException>(() => f.Run("studio.updatePart", Args(invalid, constrain, type)));
        Assert.True(JsonNode.DeepEquals(before, Graph(f.Model.Entities, f.Model.Relations, type)));
    }
}
