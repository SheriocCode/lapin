using System.Text.Json.Nodes;
using Lapin.Model;
using Lapin.Package;

namespace Lapin.Engine.Tests;

public sealed class ReviewDiffTests
{
    static Entity Wall(double end, string name = "Wall") =>
        new("wall", IfcClass.Wall, name, new JsonObject { ["end"] = new JsonArray(4.0, end) });

    [Fact]
    public void Review_reports_even_tiny_wall_axis_changes_and_keeps_the_deleted_column()
    {
        var column = new Entity("column", IfcClass.Column, "Column", new JsonObject());
        var wall = Wall(5);
        var restored = Wall(5 + 8e-8);
        Assert.False(ModelCompare.Same(wall, restored));
        Assert.True(ModelCompare.Compare([wall], [], [restored], []).Any);
        var review = ModelCompare.Compare([wall, column], [], [restored], [], review: true);
        Assert.Equal(column.Id, Assert.Single(review.Removed).Id);
        Assert.Equal("end", Assert.Single(Assert.Single(review.Changed).Fields));
        var renamed = ModelCompare.Compare([wall], [], [Wall(5 + 8e-8, "East")], [], review: true);
        Assert.Equal(new[] { "name", "end" }, Assert.Single(renamed.Changed).Fields);
        var moved = ModelCompare.Compare([wall], [], [Wall(5 + 2e-6)], [], review: true);
        Assert.Equal("end", Assert.Single(Assert.Single(moved.Changed).Fields));
    }

    [Fact]
    public void Only_identical_rebuilt_joins_are_reported_as_id_changes()
    {
        var join = new Relation("old", IfcClass.RelConnectsPathElements, "wall", ["next"], new JsonObject { ["kind"] = "T" });
        var rebuilt = join with { Id = "rebuilt" };
        ModelDiff Review(params Relation[] after) => ModelCompare.Compare([], [join], [], after, review: true);
        var diff = Review(rebuilt);
        Assert.True(diff.Any);
        Assert.Equal(1, diff.RelationsRekeyed);
        Assert.Equal(0, diff.RelationsAdded + diff.RelationsRemoved + diff.RelationsChanged);
        Assert.Equal(0, Review(rebuilt with { Related = ["other"] }).RelationsRekeyed);
        Assert.Equal(0, Review(rebuilt with { Attrs = new JsonObject { ["kind"] = "L" } }).RelationsRekeyed);
        Assert.True(Review(rebuilt with { Related = ["other"] }).Any);
        Assert.True(Review(rebuilt with { Attrs = new JsonObject { ["kind"] = "L" } }).Any);
        Assert.Equal(1, Review(rebuilt, rebuilt with { Id = "extra" }).RelationsAdded);
    }

    [Fact]
    public void Review_pairs_each_rebuilt_connection_once_and_reports_both_sides_of_every_change()
    {
        var join = new Relation("old", IfcClass.RelConnectsPathElements, "wall", ["next"]);
        var space = new Relation("floor", IfcClass.RelContainedInSpatialStructure, "level", ["wall", "column"]);
        var type = new Relation("type", IfcClass.RelDefinesByType, "round", ["column"]);
        var details = new List<(string? Before, string? After)>();
        var diff = ModelCompare.Compare([], [space, type, join], [],
            [space with { Related = ["wall"] }, join with { Id = "new" }, join with { Id = "extra" }],
            review: true, onRelation: (a, b) => details.Add((a?.Id, b?.Id)));
        Assert.Equal((1, 1, 1, 1), (diff.RelationsChanged, diff.RelationsRemoved, diff.RelationsAdded, diff.RelationsRekeyed));
        Assert.Equal(4, details.Count);
        Assert.Contains(("floor", "floor"), details);
        Assert.Contains(("type", null), details);
        Assert.Contains(("old", "new"), details);
        Assert.Contains((null, "extra"), details);
    }
}
