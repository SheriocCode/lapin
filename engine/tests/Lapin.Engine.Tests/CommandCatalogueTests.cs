using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Civil;
using Lapin.Drafting;
using Lapin.Furniture;
using Lapin.Host;
using Lapin.Model;
using Lapin.Platform;
using Lapin.Protocol;
using Lapin.Steel;
using Lapin.Structure;
using Lapin.Studio;
using Lapin.Wood;

namespace Lapin.Engine.Tests;

/// <summary>
/// The command catalogue (decision 489, docs/python.md): what scripts/command-catalogue.mjs finds in the source, embedded and
/// served as session.catalogue; and edit.batch's own label, the name a script's batch gives its undo step.
/// </summary>
public class CommandCatalogueTests
{
    static ILapinModule[] Modules() =>
    [
        new ArchitectureModule(), new StructureModule(), new DraftingModule(), new CivilModule(), new Lapin.Phases.PhasesModule(), new StudioModule(),
        new WoodModule(), new SteelModule(), new FurnitureModule(), new Lapin.Mep.MepModule(), new Lapin.Rebar.RebarModule(), new Lapin.SiteWorks.SiteWorksModule(),
        new Lapin.Planning.PlanningModule(), new Lapin.Cost.CostModule(), new Lapin.Transport.TransportModule(), new Lapin.Clash.ClashModule(),
        new Lapin.Analysis.AnalysisModule(), new Lapin.Scripting.ScriptingModule(), new Lapin.Options.OptionsModule(),
    ];

    static JsonObject Reply(EngineDispatcher d, string method, JsonObject p, Caller caller)
    {
        var (reply, _) = d.Handle(new JsonObject { ["id"] = 1, ["method"] = method, ["params"] = p }.ToJsonString(), caller);
        return JsonNode.Parse(BinaryFrame.HeaderText(reply))!.AsObject();
    }

    [Fact]
    public void Mep_device_choices_match_registered_roles_and_kinds()
    {
        var f = new MepFixture();
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var entries = Reply(d, "session.catalogue", [], Caller.Local)["result"]!["commands"]!.AsArray();
        JsonNode Arg(string command, string key) => entries.Single(x => (string?)x!["name"] == command)!["args"]!
            .AsArray().Single(x => (string?)x!["name"] == key)!;
        string[] Values(string command, string key) => Arg(command, key)["values"]!.AsArray().Select(x => (string)x!).ToArray();
        Assert.Equal(Lapin.Mep.Roles.All.Select(r => r.Id).ToArray(), Values("mep.placeNode", "role"));
        Assert.Equal(Lapin.Mep.DeviceTypes.Kinds.Select(k => k.Key).ToArray(), Values("mep.createDeviceType", "kind"));
        Assert.Contains("except rise", (string?)Arg("mep.deviceTypeFromPart", "role")["doc"]);
        Assert.Contains("initial", (string?)Arg("mep.deviceTypeFromPart", "partId")["doc"]);
        Assert.Contains("mep.network", (string?)Arg("mep.placeNode", "typeId")["doc"]);
    }

    [Fact]
    public void Mep_device_type_catalogue_explains_custom_specs_and_shared_edits()
    {
        var f = new MepFixture();
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var entries = Reply(d, "session.catalogue", [], Caller.Local)["result"]!["commands"]!.AsArray();
        string Spec(string command)
        {
            var entry = entries.Single(x => (string?)x!["name"] == command)!;
            var arg = entry["args"]!.AsArray().Single(x => (string?)x!["name"] == "spec")!;
            Assert.Equal("dict", (string?)arg["type"]);
            return (string?)arg["doc"] ?? "";
        }
        var create = Spec("mep.createDeviceType");
        foreach (var field in new[] { "role", "panel", "ports", "service", "flow", "at [x, y, z]", "dir", "local metres" })
            Assert.Contains(field, create);
        var update = Spec("mep.updateDeviceType");
        Assert.Contains("shared", update);
        Assert.Contains("disconnect", update);
        Assert.Contains("mep.network", update);
    }

    [Fact]
    public void MepConnectionCatalogue_describes_targets_and_directed_queries()
    {
        var f = new MepFixture();
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var catalogue = Reply(d, "session.catalogue", [], Caller.Local)["result"]!;
        JsonNode Entry(string group, string name) =>
            catalogue[group]!.AsArray().Single(x => (string?)x!["name"] == "mep." + name)!;
        string Doc(string command, string key) =>
            (string?)Entry("commands", command)["args"]!.AsArray().Single(x => (string?)x!["name"] == key)!["doc"] ?? "";

        foreach (var target in new[] { Doc("drawRun", "start"), Doc("drawRun", "end"), Doc("connect", "to") })
            foreach (var field in new[] { "nodeId", "port", "runId", "station", "metres", "at: [x, y]" })
                Assert.Contains(field, target);
        Assert.Contains("plan polyline", Doc("connect", "to"));
        Assert.Contains("same system", Doc("connect", "to"));
        foreach (var command in new[] { "connect", "disconnect" })
            Assert.Contains("start", Doc(command, "end"));
        foreach (var query in new[] { "network", "openPorts" })
        {
            var entry = Entry("queries", query);
            Assert.Contains("all systems", (string?)entry["args"]![0]!["doc"]);
            Assert.Contains("target", (string?)entry["returns"]);
        }
    }

    [Fact]
    public void MepConnectionCatalogue_contact_join_disconnect_and_branch_match_the_network()
    {
        var f = new MepFixture();
        var s = f.System();
        var trunk = f.Draw(s, MepFixture.Pts((0, 0), (3, 0), (3, 2)));
        var source = f.Draw(s, MepFixture.Pts((3, 2), (5, 2)));
        JsonArray Query(string name) => f.Session.Query("mep." + name, new JsonObject { ["systemId"] = s })!.AsArray();
        JsonNode Run(string id) => Query("network")[0]!["runs"]!.AsArray().Single(x => (string?)x!["id"] == id)!;

        Assert.Null(Lapin.Mep.Runs.Connection(f.Model, source, "start"));
        Assert.Null(Run(source)["start"]);
        Assert.Equal(4, Query("openPorts").Count);

        f.Run("mep.connect", new JsonObject
        {
            ["runId"] = source, ["end"] = "start", ["to"] = new JsonObject { ["runId"] = trunk, ["station"] = 5 }
        });
        Assert.Equal(trunk, Assert.Single(Lapin.Mep.Runs.Connection(f.Model, source, "start")!.Related));
        Assert.Equal(trunk, (string?)Run(source)["start"]!["runId"]);
        Assert.Equal(5, (double)Run(source)["start"]!["station"]!);
        Assert.Null(Run(trunk)["end"]);
        var open = Query("openPorts");
        Assert.Equal(3, open.Count);
        Assert.Contains(open, x => (string?)x!["id"] == trunk && (string?)x["end"] == "end");

        f.Run("mep.disconnect", new JsonObject { ["runId"] = source, ["end"] = "start" });
        Assert.Null(Lapin.Mep.Runs.Connection(f.Model, source, "start"));
        Assert.Equal(4, Query("openPorts").Count);

        var node = f.Node(s, "radiator", 6, 1);
        var port = (string)Query("network")[0]!["nodes"]![0]!["ports"]![0]!["key"]!;
        var branch = f.Draw(s, MepFixture.Pts((3, 1), (6, 1)),
            new JsonObject { ["runId"] = trunk, ["at"] = new JsonArray(4, 1) },
            new JsonObject { ["nodeId"] = node, ["port"] = port });
        var result = Run(branch);
        Assert.Equal(trunk, (string?)result["start"]!["runId"]);
        Assert.Equal(4, (double)result["start"]!["station"]!);
        Assert.Equal(node, (string?)result["end"]!["nodeId"]);
        Assert.Equal(port, (string?)result["end"]!["port"]);
    }

    [Fact]
    public void Session_catalogue_exposes_system_choices_defaults_and_settings_requirements()
    {
        var f = new MepFixture();
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var catalogue = Reply(d, "session.catalogue", [], Caller.Local)["result"]!;
        var create = catalogue["commands"]!.AsArray().Single(x => (string?)x!["name"] == "mep.createSystem")!;
        var args = create["args"]!.AsArray().ToDictionary(x => (string)x!["name"]!, x => x!);
        var service = args["service"];
        Assert.Equal(Lapin.Mep.Services.All, service["values"]!.AsArray().Select(x => (string)x!).ToArray());
        Assert.Equal(Lapin.Mep.Services.Heating, (string?)service["default"]);
        Assert.Contains("case-sensitive", (string?)service["doc"]);
        Assert.Contains("label", (string?)args["name"]["doc"]);
        Assert.Equal("dict", (string?)args["defaults"]["type"]);
        var doc = (string)args["defaults"]["doc"]!;
        foreach (var key in Lapin.Mep.SystemDefaults.For(Lapin.Mep.Services.Gas).ToJson().Select(x => x.Key))
            Assert.Contains(key, doc);
        Assert.Contains("floor, ceiling or wall", doc);
        Assert.Contains("metres", doc);
        Assert.Contains("id: string", (string?)create["returns"]);

        foreach (var query in new[] { "mep.plumbingSettings", "mep.heatingSettings", "mep.ventilationSettings", "mep.electricalSettings" })
        {
            var entry = catalogue["queries"]!.AsArray().Single(x => (string?)x!["name"] == query)!;
            var arg = Assert.Single(entry["args"]!.AsArray())!;
            Assert.Equal("systemId", (string?)arg["name"]);
            Assert.Contains("Required", (string?)arg["doc"]);
            Assert.Throws<CommandException>(() => f.Session.Query(query, []));
        }
    }

    [Fact]
    public void System_creation_matches_the_catalogue_on_a_new_model()
    {
        var f = new MepFixture();
        Assert.Throws<CommandException>(() => f.System("ColdWater"));
        Assert.Empty(Lapin.Mep.Systems.All(f.Model));

        var cold = f.Id("mep.createSystem", new JsonObject
        {
            ["service"] = "coldWater", ["name"] = "Test water",
            ["defaults"] = new JsonObject { ["plane"] = "wall", ["size"] = 0.025 },
        });
        var water = f.Model.Get(cold)!;
        Assert.Equal("Test water", water.Name);
        Assert.Equal("wall", Lapin.Mep.Systems.Of(water).Plane);
        Assert.Equal(0.025, Lapin.Mep.Systems.Of(water).Size);
        var settings = f.Session.Query("mep.plumbingSettings", new JsonObject { ["systemId"] = cold });
        Assert.Equal("coldWater", (string?)settings!["service"]);

        var heating = f.Id("mep.createSystem", []);
        Assert.Equal("heating", Lapin.Mep.Systems.Service(f.Model.Get(heating)!));
        Assert.NotNull(f.Session.Query("mep.heatingSettings", new JsonObject { ["systemId"] = heating }));
    }

    [Fact]
    public void Every_command_and_query_of_the_open_modules_is_in_the_source_catalogue()
    {
        var f = new Fixture(Modules());
        // A command added without a build of Lapin.Protocol (which writes the catalogue) shows here.
        var missing = f.Session.Catalog.Commands.Select(c => c.Name).Where(n => !CommandCatalogue.SourceCommands.Contains(n)).ToList();
        Assert.True(missing.Count == 0, $"Not in catalogue.json (run node scripts/command-catalogue.mjs): {string.Join(", ", missing)}");
        var queries = f.Session.Catalog.QueryNames.Where(n => !CommandCatalogue.SourceQueries.Contains(n)).ToList();
        Assert.True(queries.Count == 0, $"Not in catalogue.json (run node scripts/command-catalogue.mjs): {string.Join(", ", queries)}");
    }

    [Fact]
    public void Session_catalogue_carries_the_typed_vocabulary_words()
    {
        // Decision 3807: the command words (vocabulary.json, written into catalogue.json by command-catalogue.mjs) are served too.
        var f = new Fixture(new ArchitectureModule());
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var r = Reply(d, "session.catalogue", [], Caller.Local);
        var words = r["result"]!["words"]!.AsArray().Select(x => x!.AsObject()).ToList();
        Assert.True(words.Count >= 29, $"{words.Count} words");
        var line = words.Single(w => (string?)w["command"] == "LINE");
        Assert.Contains("L", line["autocad"]!.AsArray().Select(x => (string?)x));
        Assert.Contains("Line", line["rhino"]!.AsArray().Select(x => (string?)x));
        var cplane = words.Single(w => (string?)w["command"] == "CPLANE");
        Assert.Contains("CPlane", cplane["rhino"]!.AsArray().Select(x => (string?)x));
    }

    [Fact]
    public void Session_catalogue_lists_the_products_commands_with_their_arguments_label_and_module()
    {
        var f = new Fixture(new ArchitectureModule());
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var r = Reply(d, "session.catalogue", [], Caller.Local);
        Assert.Null((string?)r["error"]);
        var c = r["result"]!.AsObject();
        Assert.Equal(1, (int)c["format"]!);
        var commands = c["commands"]!.AsArray().Select(x => x!.AsObject()).ToList();
        // The product's own commands only: architecture and the platform's, nothing of a module it lacks.
        Assert.Equal(f.Session.Catalog.Commands.Count(), commands.Count);
        Assert.DoesNotContain(commands, x => ((string)x["name"]!).StartsWith("structure.", StringComparison.Ordinal));
        var wall = commands.Single(x => (string?)x["name"] == "architecture.addWall");
        Assert.Equal("architecture", (string?)wall["module"]);
        Assert.Equal("Wall", (string?)wall["label"]);
        var args = wall["args"]!.AsArray().ToDictionary(x => (string)x!["name"]!, x => (string?)x!["type"]);
        foreach (var k in new[] { "x1", "y1", "x2", "y2", "height" }) Assert.Equal("float", args[k]);
        Assert.Equal("str", args["storeyId"]);
        Assert.Equal("bool", args["join"]);
        // Keys read by the helper a handler hands its arguments to (Args.Ids).
        var delete = commands.Single(x => (string?)x["name"] == "element.delete")["args"]!.AsArray().Select(x => (string?)x!["name"]).ToList();
        Assert.Contains("ids", delete);
        Assert.Contains("id", delete);
        var batch = commands.Single(x => (string?)x["name"] == "edit.batch")["args"]!.AsArray().Select(x => (string?)x!["name"]).ToList();
        Assert.Contains("steps", batch);
        Assert.Contains(c["queries"]!.AsArray(), x => (string?)x!["name"] == "params.standardSets");
        // Static, read-only: a guest of a shared session may read it as they read session.info.
        Assert.Null(EngineDispatcher.AllowedRemote("session.catalogue", [], "viewer"));
    }

    [Fact]
    public void Session_catalogue_says_what_the_scan_tools_take_and_return_for_python_and_mcp()
    {
        // Scan to BIM, S3: the same scan.* the assistant uses reach Python and the MCP bridge with their notes.
        var f = new Fixture(new ArchitectureModule(), new Lapin.Scan.ScanModule());
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var c = Reply(d, "session.catalogue", [], Caller.Local)["result"]!.AsObject();
        var entries = c["commands"]!.AsArray().Concat(c["queries"]!.AsArray()).Select(x => x!.AsObject())
            .Where(x => ((string)x["name"]!).StartsWith("scan.", StringComparison.Ordinal)).ToDictionary(x => (string)x["name"]!);
        foreach (var n in new[] { "scan.zones", "scan.detect", "scan.preview", "scan.accept", "scan.reject", "scan.deviation", "scan.options" })
            Assert.False(string.IsNullOrWhiteSpace((string?)entries[n]["returns"]), $"{n} says what it returns");
        var kinds = entries["scan.detect"]["args"]!.AsArray().Single(x => (string?)x!["name"] == "kinds")!;
        Assert.Contains("door", (string?)kinds["doc"]);
        Assert.Contains(entries["scan.accept"]["args"]!.AsArray(), x => (string?)x!["name"] == "exteriorThickness" && ((string?)x["doc"] ?? "").Contains("one side"));
        // A command whose source says nothing of it has no returns.
        Assert.Null(c["commands"]!.AsArray().Single(x => (string?)x!["name"] == "architecture.addWall")!["returns"]);
    }

    [Fact]
    public void A_batch_named_by_its_label_is_one_undo_step_of_that_name()
    {
        var f = new Fixture(new ArchitectureModule());
        JsonObject Step(double x) => new() { ["command"] = "architecture.addWall", ["args"] = new JsonObject { ["storeyId"] = f.Storey, ["x1"] = x, ["y1"] = 0, ["x2"] = x, ["y2"] = 3 } };
        var r = f.Run("edit.batch", new JsonObject { ["steps"] = new JsonArray(Step(0), Step(2)), ["label"] = "  Facades " })!.AsArray();
        Assert.Equal(2, r.Count);
        Assert.Equal("Facades", f.Session.History.UndoLabel);
        Assert.Equal(2, f.Model.OfClass(IfcClass.Wall).Count());
        f.Session.Undo();
        Assert.Empty(f.Model.OfClass(IfcClass.Wall));
        Assert.Equal("Facades", f.Session.History.RedoLabel);
        f.Session.Redo();
        // No label, or an empty one: the batch's own, "Edit"; a long one cut.
        f.Run("edit.batch", new JsonObject { ["steps"] = new JsonArray(Step(4)) });
        Assert.Equal("Edit", f.Session.History.UndoLabel);
        f.Run("edit.batch", new JsonObject { ["steps"] = new JsonArray(Step(6)), ["label"] = "   " });
        Assert.Equal("Edit", f.Session.History.UndoLabel);
        f.Run("edit.batch", new JsonObject { ["steps"] = new JsonArray(Step(8)), ["label"] = new string('x', 500) });
        Assert.Equal(Session.MaxBatchLabel, f.Session.History.UndoLabel!.Length);
        // A label that is not a text is refused, and nothing is made.
        var walls = f.Model.OfClass(IfcClass.Wall).Count();
        Assert.Throws<CommandException>(() => f.Run("edit.batch", new JsonObject { ["steps"] = new JsonArray(Step(10)), ["label"] = 3 }));
        Assert.Equal(walls, f.Model.OfClass(IfcClass.Wall).Count());
    }

    /// <summary>A module built in another repository: its commands' arguments from the catalogue its assembly carries.</summary>
    sealed class PremiumModule : ILapinModule
    {
        public string Id => "premium";
        public string Name => "Premium";
        public void Register(IModuleRegistry r)
        {
            r.Command("place", "Place", (ctx, a) => null);
            r.Query("report", (ctx, a) => null);
        }
    }

    [Fact]
    public void A_module_built_elsewhere_brings_its_own_catalogue_and_Lapins_own_entries_win()
    {
        var f = new Fixture(new ArchitectureModule(), new PremiumModule());
        var d = new EngineDispatcher(f.Session, PackageFiles.Create());
        var c = Reply(d, "session.catalogue", [], Caller.Local)["result"]!;
        var place = c["commands"]!.AsArray().Single(x => (string?)x!["name"] == "premium.place")!;
        Assert.Equal(["storeyId", "count"], place["args"]!.AsArray().Select(x => (string?)x!["name"]));
        var report = c["queries"]!.AsArray().Single(x => (string?)x!["name"] == "premium.report")!;
        Assert.Equal("premium", (string?)report["module"]);
        Assert.Equal(["id"], report["args"]!.AsArray().Select(x => (string?)x!["name"]));
        var wall = c["commands"]!.AsArray().Single(x => (string?)x!["name"] == "architecture.addWall")!;
        Assert.DoesNotContain("ignored", wall["args"]!.AsArray().Select(x => (string?)x!["name"]));
    }
}
