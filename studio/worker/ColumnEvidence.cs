using System.Numerics;

namespace Studio;

internal sealed partial class Worker
{
    sealed class ColumnEvidence
    {
        // Fixed physical bands compare competing shapes independently of a user relaxing QA tolerances.
        const double Band = .018, Margin = .065;
        const int Size = 48;
        readonly double radius, bottom, height, bin, pixel;
        readonly long[] inside = new long[8], total = new long[8], foot = new long[12], outside = new long[12];
        readonly long[] bodyGrid = new long[Size*Size], floorGrid = new long[Size*Size];
        readonly Dictionary<(int Layer, int X, int Y), (double X, double Y, int N)> cells = [];

        public ColumnEvidence(double radius, double bottom, double top)
        {
            this.radius = radius;
            this.bottom = bottom;
            height = top - bottom;
            bin = Math.Max(.006, radius / 80);
            // Keep some wall context beyond the evaluation circle. One millimetre
            // increments give an exact scale shared by the two square rasters.
            pixel = Math.Ceiling(2000 * (radius + Math.Clamp(.65*radius,.16,.26)) / Size) / 1000;
        }

        // Consume the entire native point stream once. Collapse each height band's XY cells
        // separately so a dense return from a single scanner position cannot dominate the fit.
        public void Add(double x, double y, double z)
        {
            double d = Math.Sqrt(x*x + y*y);
            bool floor = Math.Abs(z - bottom) <= .020;
            double h = (z - bottom) / height;
            bool body = h >= .05 && h <= .95;
            int col = (int)Math.Floor(x/pixel + Size/2), row = (int)Math.Floor(y/pixel + Size/2);
            if ((uint)col < Size && (uint)row < Size)
            {
                if (body) bodyGrid[row*Size+col]++;
                if (floor) floorGrid[row*Size+col]++;
            }
            if (floor)
            {
                int sector = Math.Min(11, (int)((Math.Atan2(y, x) + Math.PI) * 6 / Math.PI));
                if (d < radius - Math.Max(.025, radius * .15)) foot[sector]++;
                if (d > radius + .06 && d < radius + .30) outside[sector]++;
            }
            if (!body || d > radius + Margin) return;
            int i = (int)(h * 8);
            total[i]++;
            if (d < radius - Math.Max(.035, radius * .20)) inside[i]++;
            var key = (i, (int)Math.Floor(x/bin), (int)Math.Floor(y/bin));
            cells.TryGetValue(key, out var sum);
            cells[key] = (sum.X + x, sum.Y + y, sum.N + 1);
        }

        readonly record struct Sample(int Layer, double X, double Y);
        readonly record struct Pair(double C, double S, double U, double V)
        {
            public (double A, double B) Residual(Sample p)
                => (Math.Abs(C*p.X + S*p.Y - U), Math.Abs(C*p.Y - S*p.X - V));
            public double X => C*U - S*V;
            public double Y => S*U + C*V;
        }

        // Local density only: no world transform, point records, colour or exact
        // per-pixel counts. Rows increase along local +Y, columns along +X.
        static string Density(long[] grid) => string.Create(grid.Length, grid, (text, counts) =>
        {
            for (int i = 0; i < counts.Length; i++)
                text[i] = counts[i] == 0 ? '0' : (char)('1' + Math.Min(8, BitOperations.Log2((ulong)counts[i])));
        });

        Dictionary<string,object> Section()
        {
            var view = new Dictionary<string,object>
            {
                ["size"] = Size, ["step"] = pixel, ["radius"] = radius,
                ["low"] = .05*height, ["high"] = .95*height,
                ["samples"] = bodyGrid.Sum(), ["density"] = Density(bodyGrid),
            };
            long floorSamples = floorGrid.Sum();
            if (floorSamples > 0)
            {
                view["floorSamples"] = floorSamples;
                view["floorDensity"] = Density(floorGrid);
            }
            return view;
        }

        // For the overlay only, average the two validated intersections and
        // orientations modulo 90°. Neither validation score is refitted here.
        void Overlay(Dictionary<string,object> view, Pair first, Pair second, Sample[] samples)
        {
            double x = (first.X + second.X)/2, y = (first.Y + second.Y)/2;
            double a = 4*Math.Atan2(first.S,first.C), b = 4*Math.Atan2(second.S,second.C);
            double angle = Math.Atan2(Math.Sin(a)+Math.Sin(b),Math.Cos(a)+Math.Cos(b))/4;
            var (s,c) = Math.SinCos(angle);
            double[]? Arm(double tx, double ty)
            {
                // The visible segment must be supported by a contiguous run
                // of returns starting near the elbow, not an infinite line.
                uint[] bins = new uint[Size*2];
                foreach (var p in samples)
                {
                    double dx = p.X-x, dy = p.Y-y;
                    if (Math.Abs(dx*ty - dy*tx) > Band) continue;
                    int k = (int)Math.Floor((dx*tx + dy*ty)/pixel) + Size;
                    if ((uint)k < bins.Length) bins[k] |= 1U << p.Layer;
                }
                int Reach(int direction)
                {
                    int last = 0;
                    for (int j = 1; j <= Size; j++)
                    {
                        int i = direction > 0 ? Size+j-1 : Size-j;
                        if (BitOperations.PopCount(bins[i]) >= 3) last = j;
                        if ((j-last)*pixel > (last == 0 ? .055 : .032)) break;
                    }
                    return last;
                }
                int pos = Reach(1), neg = Reach(-1);
                double length = (Math.Max(pos,neg)-.5)*pixel;
                if (length < Math.Max(.045,4*pixel)) return null;
                if (pos < neg) length = -length;
                return [x,y,x+tx*length,y+ty*length];
            }
            if (Arm(c,s) is { } u && Arm(-s,c) is { } v)
                view["arms"] = new[] {u,v};
        }

        // Search one quarter-turn: exchanging the two plane normals is the same corner.
        // In each projection, slide a 24 mm window and take the centroid of its densest interval.
        Pair Fit(Sample[] sample)
        {
            double step = Math.Max(.004, (radius + Margin) / 512);
            int half = 2 + (int)Math.Ceiling((radius + Margin) / step);
            int width = Math.Max(1, (int)Math.Round(.024 / step));
            int[] u = new int[half*2], v = new int[half*2];
            double Peak(int[] hist)
            {
                int best = 0, count = 0, sum = 0;
                double at = 0;
                for (int i = 0; i < hist.Length; i++)
                {
                    count += hist[i];
                    sum += (i-half)*hist[i];
                    if (i >= width)
                    {
                        count -= hist[i-width];
                        sum -= (i-width-half)*hist[i-width];
                    }
                    if (count > best) { best = count; at = step * sum / count; }
                }
                return at;
            }

            Pair result = default;
            double best = -1;
            for (int i = 0; i < 45; i++)
            {
                var (s, c) = Math.SinCos(i * Math.PI / 90);
                Array.Clear(u);
                Array.Clear(v);
                foreach (var p in sample)
                {
                    u[half + (int)Math.Round((c*p.X + s*p.Y) / step)]++;
                    v[half + (int)Math.Round((c*p.Y - s*p.X) / step)]++;
                }
                var pair = new Pair(c, s, Peak(u), Peak(v));
                double score = 0;
                foreach (var p in sample)
                {
                    var (a, b) = pair.Residual(p);
                    var d = Math.Min(a, b);
                    if (d < Band) score += 1 - .5 * d / Band;
                }
                if (score > best) { best = score; result = pair; }
            }
            return result;
        }

        public bool Report(ProbeObservation r)
        {
            var view = Section();
            r.metrics["section"] = view;
            int footSectors = foot.Count(n => n >= 3), surround = outside.Count(n => n >= 3);
            int coreBands = Enumerable.Range(0, 8).Count(i => inside[i] >= 5 && inside[i] > total[i] * .08);
            bool footprint = footSectors >= 8 && surround >= 6;
            r.metrics["footInteriorSectors"] = footSectors;
            r.metrics["footOutsideSectors"] = surround;
            r.metrics["corePoints"] = inside.Sum();
            r.metrics["coreBands"] = coreBands;
            r.metrics["sectionCells"] = cells.Count;
            r.metrics["columnContradiction"] = false;
            // Lack of returns is not evidence against the column.
            if (height < .45 || radius < .05 || bin > .012 || cells.Count < 120) return false;
            var samples = cells.Select(x => new Sample(x.Key.Layer, x.Value.X / x.Value.N, x.Value.Y / x.Value.N)).ToArray();
            var even = samples.Where(p => p.Layer % 2 == 0).ToArray();
            var odd = samples.Where(p => p.Layer % 2 != 0).ToArray();
            if (even.Length < 40 || odd.Length < 40) return false;
            var p0 = Fit(even);
            var p1 = Fit(odd);
            double turn = Math.Abs(p0.C*p1.S - p1.C*p0.S);
            double angle = Math.Asin(Math.Min(1, turn)) * 180 / Math.PI;
            double disagreement = Math.Min(angle, 90-angle);
            double drift = Math.Sqrt(Math.Pow(p0.X-p1.X, 2) + Math.Pow(p0.Y-p1.Y, 2));
            int[] corner = new int[2], round = new int[2];
            int twoArms = 0;
            int[] sideA = new int[8], sideB = new int[8];
            uint[] separate = new uint[24];
            // Hold out every other height interval, then exchange training and validation.
            foreach (var p in samples)
            {
                int fold = p.Layer % 2;
                var (a, b) = (fold == 0 ? p1 : p0).Residual(p);
                if (a <= Band || b <= Band) corner[fold]++;
                if (a <= Band && b > Band) sideA[p.Layer]++;
                if (b <= Band && a > Band) sideB[p.Layer]++;
                if (Math.Abs(Math.Sqrt(p.X*p.X + p.Y*p.Y) - radius) > Band) continue;
                round[fold]++;
                if (Math.Min(a,b) > .025)
                {
                    int sector = Math.Min(23, (int)((Math.Atan2(p.Y, p.X) + Math.PI) * 12 / Math.PI));
                    separate[sector] |= 1U << p.Layer;
                }
            }
            for (int i = 0; i < 8; i++) if (sideA[i] >= 4 && sideB[i] >= 4) twoArms++;
            int independent = separate.Count(mask => BitOperations.PopCount(mask) >= 5);
            // Give both test folds equal weight even when one group of heights
            // is sampled much more densely. Each must favour the corner.
            double pEven = (double)corner[0]/even.Length, pOdd = (double)corner[1]/odd.Length;
            double cEven = (double)round[0]/even.Length, cOdd = (double)round[1]/odd.Length;
            double planeSupport = (pEven+pOdd)/2, roundSupport = (cEven+cOdd)/2;
            double weakestGain = Math.Min(pEven-cEven,pOdd-cOdd);
            bool coherent = disagreement <= 8 && drift <= .045 && twoArms >= 5;
            // Preserve genuine arcs standing near unrelated walls. Conversely, a floor visible
            // across the footprint independently contradicts a solid, floor-standing member.
            bool cornerRisk = coherent && planeSupport >= .72 && planeSupport - roundSupport >= .15
                && Math.Min(pEven,pOdd) >= .60 && weakestGain > 0
                && (independent <= 3 || (footprint && roundSupport < .60));
            bool solidRisk = footprint && coreBands >= 5 && roundSupport < .70;
            r.Value("planeSupport", planeSupport);
            r.Value("roundSupport", roundSupport);
            r.Value("minFoldPlaneGain", weakestGain);
            r.Value("cornerAngleDelta", disagreement);
            r.Value("cornerDrift", drift);
            r.metrics["cornerBands"] = twoArms;
            r.metrics["independentArcSectors"] = independent;
            r.metrics["cornerRisk"] = cornerRisk;
            r.metrics["solidRisk"] = solidRisk;
            r.metrics["columnContradiction"] = cornerRisk || solidRisk;
            if (cornerRisk)
            {
                Overlay(view,p0,p1,samples);
                r.summary += $" 分层验证中，直角折面支持率 {planeSupport:P0}，圆面 {roundSupport:P0}，需排查墙角或门垛。";
            }
            if (solidRisk) r.summary += $" 柱脚内部 12 个扇区有 {footSectors} 个与周围同高，{coreBands} 个高度段出现柱芯内点，需核实是否实心落地。";
            return cornerRisk || solidRisk;
        }
    }
}
