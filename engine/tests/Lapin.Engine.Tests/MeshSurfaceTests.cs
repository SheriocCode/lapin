using Lapin.Geometry;

namespace Lapin.Engine.Tests;

public class MeshSurfaceTests
{
    static TriMesh Mesh(float[] points, params int[] indices) => new(points, [], indices, []);
    static readonly float[] Square = [0,0,0, 2,0,0, 2,2,0, 0,2,0];

    [Fact]
    public void Diagonals_indices_and_subdivisions_do_not_change_a_surface()
    {
        var a = Mesh(Square, 0,1,2, 0,2,3);
        Assert.True(MeshSurface.Same(a, Mesh(Square, 1,2,3, 3,0,1)));
        Assert.True(MeshSurface.Same(a, Mesh([..Square, 1,1,0, 1,0,0],
            0,5,4, 5,1,4, 1,2,4, 2,3,4, 3,0,4)));
        var sloped = new float[] { 1,1,3, 2,1,4, 2,3,8, 1,3,7 };
        Assert.True(MeshSurface.Same(Mesh(sloped, 0,1,2, 0,2,3), Mesh(sloped, 0,1,3, 1,2,3)));
    }

    [Fact]
    public void A_fold_as_small_as_one_float_step_is_still_a_fold()
    {
        var points = (float[])Square.Clone();
        points[8] = float.BitIncrement(0);
        var folded = Mesh(points, 0,1,2, 0,2,3);
        Assert.False(MeshSurface.Same(folded, Mesh(Square, 0,1,2, 0,2,3)));
        Assert.False(MeshSurface.Same(folded, Mesh(points, 1,2,3, 3,0,1)));
    }

    [Fact]
    public void A_hole_orientation_and_coverage_are_significant_even_with_the_same_vertices()
    {
        float[] pts = [..Square, .5f,.5f,0, 1.5f,.5f,0, 1.5f,1.5f,0, .5f,1.5f,0];
        int[] ring = [0,1,5, 0,5,4, 1,2,6, 1,6,5, 2,3,7, 2,7,6, 3,0,4, 3,4,7];
        var open = Mesh(pts, ring);
        var filled = Mesh(pts, [..ring, 4,5,6, 4,6,7]);
        Assert.False(MeshSurface.Same(open, filled));
        Assert.True(MeshSurface.Same(filled, Mesh(Square, 0,1,2, 0,2,3)));
        Assert.False(MeshSurface.Same(filled, Mesh(Square, 0,2,1, 0,3,2)));
        Assert.False(MeshSurface.Same(filled, Mesh(pts, [..ring, 4,5,6, 4,5,6])));
        Assert.False(MeshSurface.Same(open, Mesh(pts, [..ring, 4,5,6, 4,6,5])));
    }
}
