using Lapin.PointClouds;
using System.Runtime.InteropServices;

namespace Studio;

internal static class PointSamples
{
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    readonly record struct Sample(float X, float Y, float Z, byte R, byte G, byte B, byte Intensity);

    // Reservoir sampling avoids over-representing the coarse nodes at the top of the octree.
    public static (long Points, int Samples) Write(PointStore store, string file, int capacity, double[]? box, Action<double> progress)
    {
        var random = new Random(702);
        var data = new Sample[(int)Math.Min(store.Points, capacity)];
        long seen = 0, read = 0;
        var intensityRange = Math.Max(1, store.IntensityMax - store.IntensityMin);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        foreach (var node in store.Nodes)
        {
            read += node.Count;
            if (box != null)
            {
                var (x, y, z, edge) = store.CubeOf(node.Name);
                if (x + edge < box[0] || x > box[3] || y + edge < box[1] || y > box[4] || z + edge < box[2] || z > box[5]) continue;
            }
            var tile = store.Read(node.Name);
            for (var i = 0; i < tile.Count; ++i)
            {
                var x = tile.X(i);
                var y = tile.Y(i);
                var z = tile.Z(i);
                if (box != null && (x < box[0] || x > box[3] || y < box[1] || y > box[4] || z < box[2] || z > box[5])) continue;
                ++seen;
                var index = seen <= data.Length ? seen - 1 : random.NextInt64(seen);
                if (index >= data.Length) continue;
                byte intensity = store.HasIntensity
                    ? (byte)Math.Clamp((tile.Intensity(i) - store.IntensityMin) * 255 / intensityRange, 0, 255)
                    : (byte)128;
                data[index] = new Sample((float)x, (float)y, (float)z, tile.R(i), tile.G(i), tile.B(i), intensity);
            }
            if (clock.ElapsedMilliseconds >= 400) { progress((double)read / store.Points); clock.Restart(); }
        }
        var count = (int)Math.Min(seen, data.Length);
        using var output = File.Create(file);
        output.Write(MemoryMarshal.AsBytes(data.AsSpan(0, count)));
        return (seen, count);
    }
}
