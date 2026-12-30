using System.Text.Json.Nodes;
using Lapin.Mep;
using Lapin.Package;
using Lapin.Platform;
using Lapin.Protocol;

namespace Lapin.Engine.Tests;

public class MepSystemBuildingTests
{
    static string Link(MepFixture f, string system, string building)
    {
        var link = Assert.Single(f.Model.Relations, r => r.Class == Systems.Serves && r.Relating == system);
        Assert.Equal(building, Assert.Single(link.Related));
        Assert.False(string.IsNullOrWhiteSpace(link.Id));
        return link.Id;
    }

    static void Check(MepFixture f, string building, params (string System, string Link)[] expected)
    {
        Assert.Equal(building, Spatial.Building(f.Model)!.Id);
        Assert.Equal(expected.Select(x => x.System).Order(), Systems.All(f.Model).Select(s => s.Id).Order());
        Assert.Equal(expected.Length, f.Model.Relations.Count(r => r.Class == Systems.Serves));
        Assert.Equal(expected.Length, expected.Select(x => x.Link).Distinct().Count());
        foreach (var (system, link) in expected)
            Assert.Equal(link, Link(f, system, building));
    }

    [Theory]
    [InlineData(Services.ColdWater, "A")]
    [InlineData(Services.ColdWater, "B")]
    [InlineData(Services.Heating, "B")]
    public void Adding_and_deleting_a_system_preserves_the_existing_system_and_run(string service, string name)
    {
        var f = new MepFixture();
        var a = f.Id("mep.createSystem", new() { ["service"] = Services.ColdWater, ["name"] = "A" });
        var building = Spatial.Building(f.Model)!.Id;
        var first = (a, Link(f, a, building));
        Check(f, building, first);
        var run = f.Draw(a, MepFixture.Pts((0, 0), (4, 0)));
        var other = f.Model.Relations.Where(r => r.Class != Systems.Serves).ToArray();
        Assert.NotEmpty(other);

        void Verify()
        {
            Assert.Equal(run, Assert.Single(Runs.Of(f.Model, a)).Id);
            Assert.Equal(other, f.Model.Relations.Where(r => r.Class != Systems.Serves));
        }

        var b = f.Id("mep.createSystem", new() { ["service"] = service, ["name"] = name });
        Assert.NotEqual(a, b);
        var second = (b, Link(f, b, building));
        Check(f, building, first, second);
        Assert.Empty(Runs.Of(f.Model, b));
        Verify();
        f.Session.Undo();
        Check(f, building, first);
        f.Session.Redo();
        Check(f, building, first, second);
        f.Run("element.delete", new() { ["ids"] = new JsonArray(b) });
        Check(f, building, first);
        Verify();
        f.Session.Undo();
        Check(f, building, first, second);
        f.Session.Redo();
        Check(f, building, first);
        Verify();
    }

    [Fact]
    public void Three_systems_in_one_batch_keep_their_links_after_redo_and_reopen()
    {
        var f = new MepFixture();
        static JsonObject Step(string name) => new()
        {
            ["command"] = "mep.createSystem",
            ["args"] = new JsonObject { ["service"] = Services.ColdWater, ["name"] = name }
        };
        f.Run("edit.batch", new() { ["steps"] = new JsonArray(Step("A"), Step("B"), Step("C")) });
        var building = Spatial.Building(f.Model)!.Id;
        var systems = Systems.All(f.Model).ToArray();
        Assert.Equal(3, systems.Length);
        var links = systems.Select(s => (s.Id, Link(f, s.Id, building))).ToArray();
        Check(f, building, links);
        f.Session.Undo();
        Assert.Empty(Systems.All(f.Model));
        Assert.DoesNotContain(f.Model.Relations, r => r.Class == Systems.Serves);
        f.Session.Redo();
        Check(f, building, links);

        using var stream = new MemoryStream();
        ProjectPackage.Write(f.Session, stream);
        stream.Position = 0;
        var content = LapinPackage.Read(stream);
        var reopened = new MepFixture();
        reopened.Session.Load(content.Entities, content.Relations, null, content.Classes);
        Check(reopened, building, links);
    }
}
