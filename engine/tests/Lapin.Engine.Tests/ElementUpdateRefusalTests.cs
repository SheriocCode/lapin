using System.Text.Json.Nodes;
using Lapin.Platform;

namespace Lapin.Engine.Tests;

public class ElementUpdateRefusalTests
{
    [Theory]
    [InlineData("height", "5000")]
    [InlineData("name", "\"Not a field\"")]
    [InlineData("cutPriority", "\"high\"")]
    [InlineData("roofTop", "42")]
    [InlineData("roofTop", "\"invalid\"")]
    [InlineData("color", "true")]
    [InlineData("category", "{}")]
    public void A_bad_field_or_value_is_a_coded_refusal(string key, string json)
    {
        var f = new Fixture();
        var wall = f.Wall(0, 0, 4, 0);
        var id = key switch
        {
            "color" or "category" => Materials.Find(f.Model, "Brick")!.Id,
            "height" => f.Storey,
            _ => wall,
        };
        var before = f.Model.Get(id)!.Attrs.ToJsonString();
        var error = Assert.Throws<CommandException>(() => f.Run("element.update", new JsonObject
        {
            ["id"] = id, ["attrs"] = new JsonObject { [key] = JsonNode.Parse(json) },
        }));
        Assert.Equal(Refusal.InvalidArgument, error.Code);
        Assert.Equal(before, f.Model.Get(id)!.Attrs.ToJsonString());
    }

    [Fact]
    public void A_missing_element_is_not_an_invalid_field()
    {
        var f = new Fixture();
        var error = Assert.Throws<CommandException>(() => f.Run("element.update", new JsonObject
        {
            ["ids"] = new JsonArray(f.Storey, "missing"), ["attrs"] = new JsonObject { ["height"] = 4 },
        }));
        Assert.Equal(Refusal.NotFound, error.Code);
        Assert.Equal(3, f.Model.Get(f.Storey)!.Num("height"));
    }
}
