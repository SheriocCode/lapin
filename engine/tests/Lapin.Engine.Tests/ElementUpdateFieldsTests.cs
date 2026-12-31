using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Model;
using Lapin.Platform;
using Lapin.Protocol;
using Lapin.Structure;

namespace Lapin.Engine.Tests;

public class ElementUpdateFieldsTests
{
    static JsonNode Rules(Fixture f, string id) =>
        f.Session.Query("fields.available", new JsonObject { ["id"] = id, ["forUpdate"] = true })!;

    static JsonNode Field(JsonNode rules, string key) =>
        rules["fields"]!.AsArray().Single(row => (string?)row!["key"] == key)!;

    [Fact]
    public void Update_rules_describe_class_fields_without_reading_back_user_values()
    {
        var f = new Fixture();
        var wall = f.Wall(0, 0, 4, 0);
        var before = Rules(f, wall);
        Assert.Null(before["groups"]);
        Assert.Equal("declared", (string?)before["scope"]);
        Assert.NotEmpty(Field(before, "roofTop")["choices"]!.AsArray());
        Assert.Equal("length", (string?)Field(before, "baseOffset")["kind"]);
        Assert.DoesNotContain(before["fields"]!.AsArray(), item => (string?)item!["key"] == "name");
        f.Run("element.rename", new JsonObject { ["id"] = wall, ["name"] = "SyntheticPrivateName" });
        f.Run("element.update", new JsonObject { ["id"] = wall, ["attrs"] = new JsonObject { ["baseOffset"] = 0.125 } });
        Assert.True(JsonNode.DeepEquals(before, Rules(f, wall)));
        Assert.DoesNotContain("SyntheticPrivateName", before.ToJsonString());
        Assert.NotNull(f.Session.Query("fields.available", new JsonObject { ["id"] = wall })!["groups"]);
        var height = Field(Rules(f, f.Storey), "height");
        Assert.Equal(0.1, (double)height["min"]!);
        Assert.True((double)height["max"]! < 5000);
        Assert.True((bool)height["canClear"]!);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("\"yes\"")]
    [InlineData("\"false\"")]
    [InlineData("\"true\"")]
    [InlineData("0")]
    [InlineData("1")]
    [InlineData("{}")]
    public void Malformed_update_requests_do_not_fall_back_to_values(string invalid)
    {
        var f = new Fixture();
        var args = new JsonObject { ["id"] = f.Storey, ["forUpdate"] = JsonNode.Parse(invalid) };
        var wire = CommandCatalogue.Coerce(f.Session, "fields.available", args, query: true);
        var error = Assert.Throws<CommandException>(() => f.Session.Query("fields.available", wire));
        Assert.Equal(Refusal.InvalidArgument, error.Code);
    }

    [Theory]
    [InlineData("ForUpdate")]
    [InlineData("for_update")]
    [InlineData("forUpdate ")]
    public void Misspelled_modes_do_not_return_tag_values(string key)
    {
        var f = new Fixture();
        var args = new JsonObject { ["id"] = f.Storey, [key] = true };
        var wire = CommandCatalogue.Coerce(f.Session, "fields.available", args, query: true);
        var error = Assert.Throws<CommandException>(() => f.Session.Query("fields.available", wire));
        Assert.Equal(Refusal.InvalidArgument, error.Code);
    }

    [Fact]
    public void Explicit_boolean_modes_reach_the_handler_unchanged()
    {
        var f = new Fixture();
        foreach (var mode in new[] { true, false })
        {
            var args = new JsonObject { ["id"] = f.Storey, ["forUpdate"] = mode };
            var wire = CommandCatalogue.Coerce(f.Session, "fields.available", args, query: true);
            var result = f.Session.Query("fields.available", wire)!;
            Assert.Equal(mode, result["fields"] is JsonArray);
            Assert.Equal(!mode, result["groups"] is JsonArray);
        }
    }

    [Fact]
    public void Pin_only_blocks_placement_fields()
    {
        var f = new Fixture(new ArchitectureModule(), new StructureModule());
        var id = (string)f.Run("structure.addColumn", new JsonObject { ["storeyId"] = f.Storey, ["x"] = 0, ["y"] = 0 })!["id"]!;
        Assert.False((bool)Field(Rules(f, id), "rotation")["readOnly"]!);
        f.Run("element.pin", new JsonObject { ["id"] = id });
        var rules = Rules(f, id);
        Assert.True((bool)Field(rules, "rotation")["readOnly"]!);
        Assert.False((bool)Field(rules, "rotation")["canClear"]!);
        Assert.False((bool)Field(rules, "height")["readOnly"]!);
    }

    [Fact]
    public void A_module_can_take_over_an_ordinary_class()
    {
        var f = new Fixture(new Managed());
        var rules = Rules(f, f.Storey);
        Assert.Equal("module", (string?)rules["scope"]);
        Assert.Empty(rules["fields"]!.AsArray());
    }

    sealed class Managed : ILapinModule, IDrivenElements
    {
        public string Id => "managed";
        public string Name => "Managed";
        public void Register(IModuleRegistry r) => r.Service<IDrivenElements>(this);
        public bool Drives(IModelView m, Entity e) => true;
        public void Before(ICommandContext ctx, DrivenEdit edit, DrivenOutcome outcome) => throw new InvalidOperationException();
    }
}
