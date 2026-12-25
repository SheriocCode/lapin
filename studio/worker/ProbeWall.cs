using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // scan.accept fixes a singly observed wall's left face. A manual reversal swaps that face.
    static int ProbeAnchor(Entity wall, Vec2 direction)
    {
        var scan = ProbeOrigin(wall);
        if ((bool?)scan?["single"] != true) return 0;
        if (scan["start"] is JsonArray a && scan["end"] is JsonArray b &&
            (Number(b[0]) - Number(a[0])) * direction.X + (Number(b[1]) - Number(a[1])) * direction.Y < 0) return -1;
        return 1;
    }

    void ProbeWall(ProbeObservation r, Entity wall, JsonObject shape, double tolerance)
    {
        var model = session.Model;
        var axis = PathCurve.Of(wall);
        var f = Openings.FrameOf(model, wall, axis.Length / 2);
        var centre = f.Start + f.Dir * (axis.Length / 2) + f.Left * f.Centre;
        double half = (f.YMax - f.YMin) / 2, span = axis.Length / 2, z0 = Number(shape["base"]), z1 = Number(shape["top"]);
        var cuts = Openings.PlacedOn(model, wall.Id);
        var face = new ProbeSlice(-half - .34, half + .34);
        var horizontal = new ProbeSlice(z0 - .85, z1 + .85, .004);
        var skin = new ProbeSlice(z0 - .85, z1 + .85, .012);
        int anchor = ProbeAnchor(wall, f.Dir);
        var margin = Math.Min(.11, span * .16);
        long acrossCuts = 0, beyondEnds = 0;
        ProbeRead(r, wall, centre, f.Dir, span + .43, half + .52, z0 - .85, z1 + .85, (u, v, z) =>
        {
            double x = (u + span) / (2 * span), h = (z - z0) / (z1 - z0);
            double distance = anchor == 0 ? Math.Abs(Math.Abs(v) - half) : Math.Abs(v - anchor * half);
            if (Math.Abs(u) > span - margin)
            {
                if (Math.Abs(u) > span + .04 && distance < .021 && h > .1 && h < .9) beyondEnds++;
                return;
            }
            if (Math.Abs(v) > half + .06)
                horizontal.Add(z, x, (v / (half + .52) + 1) / 2);
            for (int i = 0; i < cuts.Count; i++)
            {
                var cut = cuts[i];
                if (Math.Abs(u + span - cut.Along) <= cut.Width / 2 + .06 &&
                    z >= z0 + cut.Sill - .05 && z <= z0 + cut.Sill + cut.Height + .06)
                { acrossCuts++; return; }
            }
            if (distance < .026) skin.Add(z, x, v > 0 ? .8 : .2);
            if (h > .07 && h < .93) face.Add(v, x, (h - .07) / .86);
        });
        r.profile = face.Chart("lateral");
        r.metrics["openingPointsExcluded"] = acrossCuts;
        r.metrics["beyondEnds"] = beyondEnds;
        r.Value("modelThickness", half * 2);
        if (axis.IsArc)
        {
            r.summary = "弧墙仅在中点切向查看截面，直墙双面估计不适用。";
            return;
        }
        // Search about both expected sides; for a thin wall do not let the dominant peak
        // become its own opposite face. A second pass follows the first plane's displacement.
        var strongest = face.Peak(-half - .13, half + .13);
        int side = anchor != 0 ? anchor : strongest.At >= 0 ? 1 : -1;
        var near = face.Peak(side * half - .13, side * half + .13);
        var opposite = side == 1
            ? face.Peak(-half - .19, Math.Min(-half + .13, near.At - Math.Max(.036, half)))
            : face.Peak(Math.Max(half - .13, near.At + Math.Max(.036, half)), half + .19);
        var (left, right) = side == 1 ? (near, opposite) : (opposite, near);
        void Stats(string name, ProbePeak peak)
        {
            r.metrics[name + "Points"] = peak.N;
            r.metrics[name + "Strips"] = peak.Columns();
            if (peak.N > 0) r.Value(name + "Peak", peak.At);
        }
        Stats("left", left);
        Stats("right", right);
        var paired = new ProbePeak(0, 0, left.Mask & right.Mask);
        r.metrics["pairedStrips"] = paired.Columns();
        r.metrics["pairedRows"] = paired.Rows();
        double width = left.At - right.At;
        bool dual = left.Plane && right.Plane && paired.Columns() >= (anchor == 0 ? 2 : 4) &&
            (anchor == 0 || paired.Rows() >= 4) &&
            width is >= .035 and <= 1.5 && Math.Abs(width - 2 * half) <= .19;
        r.metrics["pairedFaces"] = dual;
        double shift = anchor == 0 && dual ? (left.At + right.At) / 2 : near.At - side * half;
        double threshold = ProbeMinimum(tolerance);
        if (near.Plane) r.Value("shift", shift);
        if (dual)
        {
            r.Value("measuredThickness", width);
            r.summary = $"剔除洞口后，8 段墙身中有 {paired.Columns()} 段两面重合观测。局部左、右峰位 {left.At * 1000:F0} / {right.At * 1000:F0} mm，面距 {width * 1000:F0} mm。";
            if (Math.Abs(width - 2 * half) > Math.Max(.009, threshold))
            {
                var changes = new List<(string, string, double)> { (r.key, "thickness", width) };
                if (Math.Abs(shift) > .0015) changes.Add((r.key, "shift", shift));
                r.Suggest("依双侧截面试配墙厚与轴位",
                    $"两面峰带各有 {left.N} / {right.N} 点，墙厚由 {2 * half * 1000:F0} 调为 {width * 1000:F0} mm，沿左法线补偿 {shift * 1000:F0} mm。需复测墙身和宿主开口。",
                    .67 + .30 * paired.Columns() / 8, [.. changes]);
            }
        }
        else if (near.Plane)
        {
            r.summary = $"沿墙分 8 段，{near.Columns()} 段有连续观测，主峰偏离模型面 {shift * 1000:+0;-0;0} mm。背面与主面重叠不足，无法由此确定墙厚。";
        }
        else r.summary = "扩大墙身两侧和上下邻域后，仍缺少跨长度、跨高度重复出现的立面，需核对断点或局部遮挡。";
        if (!dual && anchor != 0 && cuts.Count > 0)
            r.summary += $" 排除开口后，候选背面峰带仅 {opposite.N} 点，与实测面共有 {paired.Cells}/64 个重复网格。洞口进深不能代替墙厚。";
        if (r.options.Count == 0 && near.Plane && near.Columns() >= 4 && Math.Abs(shift) > threshold && Math.Abs(shift) <= .12 &&
            (anchor != 0 || dual || opposite.N < near.N * .08))
            r.Suggest("保持墙厚试移轴线",
                $"主立面峰带有 {near.N} 点，沿局部左法线试移 {shift * 1000:+0;-0;0} mm，并检查相交墙和洞口。",
                .65 + .24 * near.Columns() / 8, (r.key, "shift", shift));

        ProbeEnd(r, horizontal, skin, z1, z0, true, tolerance, near.Plane);
        ProbeEnd(r, horizontal, skin, z0, z1, false, tolerance, near.Plane);
        var above = skin.Range(z1 + .05, z1 + .81);
        var below = skin.Range(z0 - .81, z0 - .05);
        r.metrics["aboveTop"] = above.N;
        r.metrics["belowBase"] = below.N;
        if (!r.metrics.ContainsKey("topPlane") && above.N >= 20 && above.Columns(1) >= 2)
            r.summary += $" 高于墙顶 50–810 mm 范围仍有 {above.N} 个近面点，未见可靠收口，暂不推定顶标高。";
        if (beyondEnds >= 60) r.summary += $" 端点以外仍有 {beyondEnds} 个近面点，需核实延伸。";
    }
}
