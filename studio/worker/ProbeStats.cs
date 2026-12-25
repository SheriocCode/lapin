using System.Numerics;

namespace Studio;

internal sealed partial class Worker
{
    // Occupancy in a plane's two tangent directions. A dense reflection at one location cannot
    // establish a face. Require repeat hits in each cell, then count how many columns span several rows.
    readonly record struct ProbePeak(double At, long N, ulong Mask)
    {
        public int Cells => BitOperations.PopCount(Mask);
        public int Columns(int rows = 3)
        {
            int n = 0;
            for (int c = 0; c < 8; c++)
                if (BitOperations.PopCount(Mask >> (8 * c) & 255) >= rows) n++;
            return n;
        }
        public int Rows(int columns = 2)
        {
            int n = 0;
            for (int r = 0; r < 8; r++)
                if (BitOperations.PopCount(Mask >> r & 0x0101010101010101UL) >= columns) n++;
            return n;
        }
        public bool Plane => N >= 40 && Columns() >= 2 && Rows() >= 4;
    }

    // Fine bins locate local maxima. Report the mean of the original coordinates inside the winning
    // interval, never its bin centre. The coarser 80-bin chart is not used to make decisions.
    sealed class ProbeSlice
    {
        readonly double start, step;
        readonly long[] counts;
        readonly double[] sums;
        readonly ulong[] hits, repeated;

        public ProbeSlice(double lo, double hi, double resolution = .002)
        {
            start = lo;
            step = Math.Max(resolution, (hi - lo) / 4096);
            int n = Math.Max(1, (int)Math.Ceiling((hi - lo) / step));
            counts = new long[n]; sums = new double[n]; hits = new ulong[n]; repeated = new ulong[n];
        }

        int Bin(double x) => (int)Math.Floor((x - start) / step);
        static int Cell(double unit) => Math.Clamp((int)(unit * 8), 0, 7);
        public void Add(double x, double a, double b)
        {
            int i = Bin(x);
            if ((uint)i >= (uint)counts.Length) return;
            counts[i]++;
            sums[i] += x;
            ulong bit = 1UL << (Cell(a) * 8 + Cell(b));
            repeated[i] |= hits[i] & bit;
            hits[i] |= bit;
        }

        public ProbePeak Range(double lo, double hi)
        {
            long n = 0;
            double sum = 0;
            ulong seen = 0, twice = 0;
            int last = Math.Min(Bin(hi), counts.Length - 1);
            for (int i = Math.Max(Bin(lo), 0); i <= last; i++)
            {
                n += counts[i];
                sum += sums[i];
                twice |= repeated[i] | (seen & hits[i]);
                seen |= hits[i];
            }
            return new(n == 0 ? 0 : sum / n, n, twice);
        }

        public ProbePeak Peak(double lo, double hi, double radius = .014)
        {
            int left = Math.Max(Bin(lo), 0), right = Math.Min(Bin(hi), counts.Length - 1);
            int width = Math.Max(1, (int)Math.Round(2 * radius / step));
            long n = 0, best = 0;
            int end = left;
            for (int i = left; i <= right; i++)
            {
                n += counts[i];
                if (i - width >= left) n -= counts[i - width];
                if (n > best) { best = n; end = i; }
            }
            if (best == 0) return default;
            var peak = Range(start + (Math.Max(end - width + 1, left) + .5) * step, start + (end + .5) * step);
            return Range(Math.Max(lo, peak.At - radius), Math.Min(hi, peak.At + radius));
        }

        public ProbeProfile Chart(string axis)
        {
            int stride = (counts.Length + 79) / 80;
            var coarse = new long[(counts.Length + stride - 1) / stride];
            for (int i = 0; i < counts.Length; i++) coarse[i / stride] += counts[i];
            return new(axis, Math.Round(start, 6), Math.Round(step * stride, 6), coarse);
        }
    }

    static double ProbeMinimum(double tolerance) => Math.Clamp(tolerance * .22, .004, .012);

    static void ProbeEnd(ProbeObservation r, ProbeSlice horizontal, ProbeSlice skin, double current, double other,
        bool upper, double tolerance, bool suggest)
    {
        string field = upper ? "top" : "base", side = upper ? "顶" : "底";
        var level = horizontal.Peak(upper ? Math.Max(other + .3, current - .50) : current - .78,
            upper ? current + .78 : Math.Min(other - .3, current + .5), .015);
        if (level.N < 60 || level.Columns(2) < 2 || level.Cells < 10) return;
        double z = level.At;
        var below = skin.Range(z - .30, z - .05);
        var above = skin.Range(z + .05, z + .30);
        var (inside, outside) = upper ? (below, above) : (above, below);
        r.Value(field + "Plane", z);
        r.Value(field + "Delta", z - current);
        r.metrics[field + "PlanePoints"] = level.N;
        r.metrics[field + "Inside"] = inside.N;
        r.metrics[field + "Outside"] = outside.N;
        // A horizontal surface alone may be furniture or a suspended ceiling. Look on both sides
        // for the vertical skin. A through-going wall must not be shortened to a nearby ceiling.
        if (!suggest || inside.N < 45 || inside.Columns(1) < 3 || outside.N > .17 * inside.N ||
            Math.Abs(z - current) < Math.Max(.014, ProbeMinimum(tolerance)) || Math.Abs(z - other) < .3) return;
        r.Suggest($"按实测交界试调{side}标高",
            $"邻近水平面 {z:F3} m 有 {level.N} 点，交界内侧 50–300 mm 有 {inside.N} 个贴面点，外侧 {outside.N} 个。试调后仍需核实结构连接。",
            .76 + .11 * level.Cells / 64, (r.key, field, z));
    }
}
