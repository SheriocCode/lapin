using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // A reveal runs normal to the wall. First locate its lateral (or head)
    // plane without seeing the panel. Then follow that plane in depth. A
    // shoulder, trim or leaf can end this run, never establish a rear face.
    sealed class ReturnTrace
    {
        readonly ProbeSlice offset = new(-.10, .10);
        readonly List<(double Across, double Depth, double Along)> points = [];

        public void Add(double across, double depth, double along)
        {
            if (Math.Abs(across) >= .10 || depth is < .02 or >= .60) return;
            if (depth < .12) offset.Add(across, along, (depth - .02) / .10);
            points.Add((across, depth, along));
        }

        public double Measure(ProbeObservation r, string side)
        {
            var plane = offset.Peak(-.10, .10, .012);
            if (!plane.Plane || plane.Columns() < 4) return 0;
            r.Value(side + "ReturnOffset", plane.At);
            var trace = new ProbeSlice(0, .60);
            foreach (var (across, depth, along) in points)
                if (Math.Abs(across - plane.At) <= .012)
                    trace.Add(depth, along, .5);
            // A minimum of four independent height (or width) bands must
            // support every successive 20 mm step, starting off the wall skin.
            int bands = 0;
            double reach = 0;
            for (int i = 1; i < 30; i++)
            {
                // The panel itself can graze the jamb. A stack of points
                // at one depth does not establish a continuous return.
                var a = i * .02;
                var part = trace.Range(a + 1e-8, a + .02 - 1e-8);
                if (part.N < 10 || part.Columns(1) < 4 ||
                    trace.Range(a + 1e-8, a + .01 - 1e-8).N < 3 ||
                    trace.Range(a + .01 + 1e-8, a + .02 - 1e-8).N < 3) break;
                bands++;
                reach = part.At;
            }
            r.metrics[side + "ReturnBands"] = bands;
            if (bands > 0) r.Value(side + "ReturnReach", reach);
            return reach;
        }
    }

    // Seek a second wall plane OUTSIDE the reveals. Clip the flanks to the
    // actual wall ends and remove every other opening. A return wall around
    // a corner can otherwise look very convincing in a depth histogram.
    string ProbeReturns(ProbeObservation r, Entity e, Entity wall, Openings.WallFrame frame,
        Vec2 centre, double along, double span, double bottom, double head, double tolerance,
        double nearPlane, double side, double sign, double frameOffset, double frameDepth, double originalReach)
    {
        var axis = PathCurve.Of(wall);
        if (axis.IsArc || WallLean.Shaped(session.Model, wall) || frame.KMin != 0 || frame.KMax != 0) return "";
        double thickness = frame.YMax - frame.YMin;
        double modelBack = thickness / 2 - sign * nearPlane;
        double minimum = Math.Clamp(.3 * thickness, .025, .06);
        double maximum = Math.Max(.60, thickness + .20);
        const double inset = .12, wing = 1.8;
        double trim = Math.Clamp(tolerance * 2, .05, .12);
        double[] extent = [along - span - trim, axis.Length - along - span - trim];
        var openings = Openings.PlacedOn(session.Model, wall.Id);
        var flanks = new[] { new ProbeSlice(-.08, maximum), new ProbeSlice(-.08, maximum) };
        var sides = new[] { new ReturnTrace(), new ReturnTrace(), new ReturnTrace() };
        var counts = new long[2];
        long outside = 0, excluded = 0, unmatched = 0;
        double halfDepth = Math.Max(originalReach, Math.Abs(nearPlane) + maximum + .01);
        ProbeRead(r, e, centre, frame.Dir, span + wing, halfDepth, bottom - .25, head + .25, (u, v, z) =>
        {
            double depth = sign * (v * side - nearPlane);
            double q = Math.Abs(u) - span, h = (z - bottom) / (head - bottom);
            int index = u < 0 ? 0 : 1;
            if (q < -inset && span > inset)
                sides[2].Add(z - head, depth, (u / (span - inset) + 1) / 2);
            if (h < .10 || h > .90) return;
            double elevation = (h - .10) / .80;
            sides[index].Add(q, depth, elevation);
            if (q < inset || depth < -.08 || depth >= maximum) return;
            if (q > extent[index])
            {
                if (depth >= minimum) outside++;
                return;
            }
            foreach (var cut in openings)
                if (Math.Abs(u + along - cut.Along) <= cut.Width / 2 + inset &&
                    z >= frame.Base + cut.Sill - trim && z <= frame.Base + cut.Sill + cut.Height + trim)
                {
                    if (depth >= minimum) excluded++;
                    return;
                }
            double width = Math.Min(wing, extent[index]) - inset;
            if (width <= 0) return;
            flanks[index].Add(depth, (q - inset) / width, elevation);
            if (depth >= minimum)
            {
                counts[index]++;
                if (Math.Abs(depth - modelBack) > tolerance) unmatched++;
            }
        });

        string[] names = ["left", "right", "head"];
        var reach = sides.Select((s,i) => s.Measure(r, names[i])).ToArray();
        var depths = new double[2];
        bool both = true;
        for (int i = 0; i < 2; i++)
        {
            var slice = flanks[i];
            var front = slice.Peak(-.04, .04, .012);
            var rear = slice.Peak(minimum, maximum, .012);
            var paired = new ProbePeak(0, 0, front.Mask & rear.Mask);
            double length = Math.Max(0, Math.Min(wing, extent[i]) - inset);
            r.Value(names[i] + "FlankLength", length);
            r.metrics[names[i] + "RearPoints"] = counts[i];
            r.metrics[names[i] + "RearPairedCells"] = paired.Cells;
            bool supported = length >= .18 && front.Plane && rear.Plane && paired.Columns() >= 2 && paired.Rows() >= 4;
            depths[i] = rear.At - front.At;
            if (supported) r.Value(names[i] + "RearDepth", depths[i]);
            both &= supported;
        }
        double agreement = Math.Clamp(tolerance, .012, .03);
        bool confirmed = both && Math.Abs(depths[0] - depths[1]) <= agreement;
        r.metrics["rearConfirmed"] = confirmed;
        r.metrics["rearOutsideEnds"] = outside;
        r.metrics["rearOtherOpenings"] = excluded;
        r.metrics["rearOutsideTolerance"] = unmatched;
        r.Value("rearSearchMin", minimum);
        r.Value("rearSearchMax", maximum);
        r.Value("rearTolerance", tolerance);
        r.Value("flankStart", inset);
        r.Value("modelWallBackDepth", modelBack);
        r.Value("modelFarFrameDepth", sign * (frameOffset - nearPlane) + frameDepth / 2);
        var extension = Math.Max(0, Math.Abs(frameOffset) + (frameDepth - thickness) / 2);
        r.Value("modelFrameExtension", extension);
        string Trace(double d) => d == 0 ? "不足" : $"{1000*d:F0}";
        var result = $" 两侧洞壁及洞顶连续回波可追至 {Trace(reach[0])} / {Trace(reach[1])} / {Trace(reach[2])} mm。";
        result += $" 距近面 {minimum*1000:F0}–{maximum*1000:F0} mm，两侧墙身有 {counts[0]} / {counts[1]} 点，其中 {unmatched} 点偏离模型背面逾 {tolerance*1000:F0} mm。";
        if (outside > 0) result += $" 已排除墙端及外侧 {outside} 点。";
        if (extension > tolerance) result += $" 模型框外伸 {extension*1000:F1} mm，实物待核。";
        return result + (confirmed
            ? " 两侧墙身均有前后面重叠观测，需对照整墙断面。"
            : " 未见一致背面，不能按洞壁或扇面补厚。请从墙背补扫两侧墙面、框边接缝和洞顶。");
    }
}
