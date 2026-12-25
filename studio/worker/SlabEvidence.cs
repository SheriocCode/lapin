using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // The least-squares line is centred on the old boundary. Look at the
    // actual slab-face returns around that line, so a supported portion of a
    // tooth is not lost merely because the averaged line fell inside it.
    Vec2[] SupportSlabEdges(Entity slab, Vec2[] fitted, Vec2 origin, Vec2 axis, double voxel)
    {
        var m = session.Model;
        var scan = MeasurementOf(slab);
        var task = scan?["box"] is JsonArray { Count: 6 } box ? box.Select(Number).ToArray() : null;
        double top = Slabs.Top(m, slab);
        double thickness = Number(Shape(m, slab)["thickness"]);
        double z = scan?["top"] == null && scan?["bottom"] != null ? top - thickness : top;
        double cell = Math.Clamp(3 * voxel, .05, .15);
        double band = 2 * cell;
        double halfX = fitted.Max(p => Math.Abs(p.X)) + band;
        double halfY = fitted.Max(p => Math.Abs(p.Y)) + band;
        var directions = fitted.Select((p,i) => (fitted[(i+1)%fitted.Length]-p).Normalized()).ToArray();
        var lengths = fitted.Select((p,i) => (fitted[(i+1)%fitted.Length]-p).Length).ToArray();
        var density = fitted.Select(_ => new int[201]).ToArray();

        ProbeRead(new ProbeObservation(refineKeys[slab.Id], "slab"), slab, origin, axis, halfX, halfY,
            z-.03, z+.03, (x,y,height) =>
            {
                if (task != null)
                {
                    var world = origin + axis * x + axis.Perp * y;
                    if (world.X < task[0] || world.X > task[3] || world.Y < task[1] ||
                        world.Y > task[4] || height < task[2] || height > task[5]) return;
                }
                int nearest = -1;
                double best = band, inward = 0;
                var p = new Vec2(x,y);
                for (int i=0; i<fitted.Length; ++i)
                {
                    var offset = p - fitted[i];
                    var distance = Vec2.Dot(offset, directions[i].Perp);
                    if (Math.Abs(distance) >= best) continue;
                    double along = Vec2.Dot(offset, directions[i]);
                    if (along < 0 || along > lengths[i]) continue;
                    nearest = i;
                    best = Math.Abs(distance);
                    inward = distance;
                }
                if (nearest >= 0)
                    density[nearest][(int)Math.Round((1 + inward / band) * 100)]++;
            });
        var shifts = new double[fitted.Length];
        for (int i=0; i<fitted.Length; ++i)
        {
            var hits = density[i];
            var count = hits.Sum();
            if (count < 100) continue;
            // Ignore isolated returns beyond the perimeter. In a four-cell
            // strip use the outer eighth of the measured face's half-strip,
            // never extending farther than one source cell.
            int edge = 0, total = hits[0];
            while (total * 16L < count && edge < 100) total += hits[++edge];
            shifts[i] = Math.Max(-cell, (edge - 100) * band / 100);
        }
        double amount = shifts.Select((s,i) => -s * lengths[i]).Sum();
        double budget = Slabs.Area(slab) * .025;
        if (amount > budget) for (int i=0; i<shifts.Length; ++i) shifts[i] *= budget / amount;

        // Preserve a wall footing that extends into the vertical span of the
        // slab. Do not introduce a native cut merely by straightening a floor.
        Vec2 Local(Vec2 p) => new(Vec2.Dot(p-origin, axis), Vec2.Dot(p-origin, axis.Perp));
        foreach (var wall in m.OfClass(IfcClass.Wall))
        {
            var frame = Openings.FrameOf(m, wall);
            if (frame.Base >= top - 1e-6 || frame.Base + Walls.HeightOf(m,wall) <= top - thickness + 1e-6 ||
                PathCurve.Of(wall).IsArc) continue;
            var corners = new[] { Walls.Start(wall), Walls.End(wall) }
                .SelectMany(p => new[] { Local(p + frame.Left * frame.YMin), Local(p + frame.Left * frame.YMax) }).ToArray();
            var dir = Local(Walls.End(wall)) - Local(Walls.Start(wall));
            for (int i=0; i<fitted.Length; ++i)
            {
                if (Math.Abs(Vec2.Dot(dir.Normalized(), directions[i])) < .99) continue;
                var along = corners.Select(p => Vec2.Dot(p - fitted[i], directions[i])).ToArray();
                if (Math.Min(lengths[i],along.Max()) - Math.Max(0,along.Min()) < cell) continue;
                var offsets = corners.Select(p => Vec2.Dot(p - fitted[i], directions[i].Perp)).ToArray();
                var stop = offsets.Max();
                if (offsets.Average() < 0 && stop < band && stop > shifts[i])
                    shifts[i] = stop + .001;
            }
        }
        return fitted.Select((p,i) =>
        {
            var last = (i+fitted.Length-1)%fitted.Length;
            return p + directions[last].Perp * shifts[last] + directions[i].Perp * shifts[i];
        }).ToArray();
    }
}
