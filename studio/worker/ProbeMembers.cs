using System.Numerics;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;

namespace Studio;

internal sealed partial class Worker
{
    void ProbeColumn(ProbeObservation r, Entity e, JsonObject s, double tolerance)
    {
        var at = s["at"]!;
        var centre = new Vec2(Number(at[0]), Number(at[1]));
        double angle = Number(s["rotation"]) * Math.PI / 180;
        double a = Number(s["width"]) / 2, b = Number(s["depth"]) / 2, z0 = Number(s["base"]), z1 = Number(s["top"]);
        bool round = (string?)s["shape"] == "round";
        var horizontal = new ProbeSlice(z0 - .9, z1 + .9, .004);
        var skin = new ProbeSlice(z0 - .9, z1 + .9, .012);
        var radial = new ProbeSlice(-.16, .16);
        var evidence = new ColumnEvidence(a, z0, z1);
        // 8 independent height intervals, each in 24 sectors. A parent wall touching the
        // cylinder along one generator must not masquerade as a well-observed round column.
        var cells = new int[8, 24];
        var extension = new int[9, 24];
        long shell = 0, close = 0, above = 0, below = 0;
        double band = Math.Clamp(tolerance * .62, .009, .022);
        ProbeRead(r, e, centre, new Vec2(Math.Cos(angle), Math.Sin(angle)), a + .57, b + .57, z0 - .9, z1 + .9, (x, y, z) =>
        {
            if (round) evidence.Add(x, y, z);
            double vx = Math.Abs(x) - a, vy = Math.Abs(y) - b;
            double d = round ? Math.Sqrt(x * x + y * y) - a : Math.Max(vx, vy);
            double theta = Math.Atan2(y, x) / (2 * Math.PI) + .5;
            int sector = Math.Min(23, (int)(theta * 24));
            if (d > .09 && d < .53) horizontal.Add(z, theta, (d - .09) / .44);
            if (Math.Abs(d) < band)
            {
                skin.Add(z, theta, .5);
                if (z > z1 + .06)
                {
                    above++;
                    extension[(int)((z - z1 - .06) / .1), sector]++;
                }
                if (z < z0 - .06) below++;
            }
            double h = (z - z0) / (z1 - z0);
            if (h < .05 || h > .95 || Math.Abs(d) > .10) return;
            close++;
            radial.Add(d, theta, h);
            if (Math.Abs(d) >= band) return;
            shell++;
            cells[(int)(8 * h), sector]++;
        });
        int bands = 0, stable = 0;
        uint supported = 0;
        for (int i = 0; i < 8; i++)
        {
            uint mask = 0;
            for (int k = 0; k < 24; k++) if (cells[i, k] >= 2) mask |= 1U << k;
            if (BitOperations.PopCount(mask) >= 5) bands++;
        }
        for (int k = 0; k < 24; k++)
        {
            int repeated = 0;
            for (int i = 0; i < 8; i++) if (cells[i, k] >= 2) repeated++;
            if (repeated >= 5) { stable++; supported |= 1U << k; }
        }
        double share = close == 0 ? 0 : (double)shell / close;
        bool suspect = stable < 6 || bands < 6 || share < .40;
        r.profile = skin.Chart("height");
        r.metrics["heightBands"] = bands;
        r.metrics["stableSectors"] = stable;
        r.metrics["stableArcDegrees"] = 15 * stable;
        r.metrics["shellPoints"] = shell;
        r.metrics["aboveTop"] = above;
        r.metrics["belowBase"] = below;
        r.Value("shellBand", band);
        r.Value("shellShare", share);
        var peak = radial.Peak(-.06, .06);
        if (peak.N > 0) r.Value("surfaceResidual", peak.At);
        r.summary = $"柱身 8 个高度区间中有 {bands} 个受支撑，24 个扇区中有 {stable} 个跨高度重复，近柱点的 {share:P0} 落在 ±{1000 * band:F0} mm 带内。";
        if (suspect) r.summary += " 截面支撑不足，需排查墙边、管线或遮挡，不据此删柱或延长。";
        bool contradiction = round && evidence.Report(r);
        bool jamb = ProbeJamb(r, centre, Math.Max(a, b), z0, z1);
        suspect |= contradiction || jamb;
        r.metrics["possibleFalsePositive"] = suspect;
        // A wall behind a short column can supply plenty of points at ceiling level. For an
        // extension require continuity in the same angles through the intervening 100 mm slices.
        var plane = horizontal.Peak(Math.Max(z0 + .3, z1 - .50), z1 + .78, .015);
        int layers = (int)Math.Floor((plane.At - z1 - .11) / .10);
        bool continuous = true;
        if (plane.N >= 60 && layers > 0)
        {
            int weakest = 24, covered = 0;
            for (int i = 0; i < layers; i++)
            {
                uint mask = 0;
                for (int k = 0; k < 24; k++) if (extension[i, k] >= 2) mask |= 1U << k;
                int overlap = BitOperations.PopCount(mask & supported);
                if (overlap >= Math.Max(5, stable * .55)) covered++;
                weakest = Math.Min(weakest, overlap);
            }
            continuous = covered >= layers * .8 && weakest >= 3;
            r.metrics["extensionBands"] = layers;
            r.metrics["supportedExtensionBands"] = covered;
            r.metrics["minSharedSectors"] = weakest;
            if (!continuous) r.summary += $" 柱顶至水平面仅 {covered}/{layers} 段保留原弧面支撑，暂不延长。";
        }
        ProbeEnd(r, horizontal, skin, z1, z0, true, tolerance, !suspect && continuous);
        ProbeEnd(r, horizontal, skin, z0, z1, false, tolerance, !suspect);
    }

    void ProbeSlab(ProbeObservation r, Entity e, JsonObject s, double tolerance)
    {
        var ring = Slabs.Corners(e).ToArray();
        double xmin = ring.Min(p => p.X), xmax = ring.Max(p => p.X), ymin = ring.Min(p => p.Y), ymax = ring.Max(p => p.Y);
        var centre = new Vec2((xmin + xmax) / 2, (ymin + ymax) / 2);
        double top = Number(s["top"]), thickness = Json.Number(s["thickness"]) ?? e.NumOrNull("thickness") ?? .2, bottom = top - thickness;
        var levels = new ProbeSlice(bottom - .4, top + .4);
        ProbeRead(r, e, centre, new Vec2(1, 0), (xmax - xmin) / 2 + .10, (ymax - ymin) / 2 + .10,
            bottom - .4, top + .4, (u, v, z) =>
        {
            double x = u + centre.X, y = v + centre.Y;
            bool inside = false;
            for (int i = 0, j = ring.Length - 1; i < ring.Length; j = i++)
            {
                var a = ring[i]; var b = ring[j];
                if ((a.Y > y) != (b.Y > y) && x < a.X + (b.X - a.X) * (y - a.Y) / (b.Y - a.Y)) inside = !inside;
            }
            if (inside) levels.Add(z, (x - xmin) / (xmax - xmin), (y - ymin) / (ymax - ymin));
        });
        r.profile = levels.Chart("height");
        var up = levels.Peak(top - Math.Min(.12, .44 * thickness), top + .14);
        var down = levels.Peak(bottom - .14, bottom + Math.Min(.12, .44 * thickness));
        bool upper = up.Plane && up.Cells >= 16, lower = down.Plane && down.Cells >= 16;
        r.metrics["upperCells"] = up.Cells;
        r.metrics["lowerCells"] = down.Cells;
        r.metrics["upperPoints"] = up.N;
        r.metrics["lowerPoints"] = down.N;
        if (upper) r.Value("observedTop", up.At);
        if (lower) r.Value("observedBottom", down.At);
        int paired = BitOperations.PopCount(up.Mask & down.Mask);
        r.metrics["pairedCells"] = paired;
        double width = up.At - down.At;
        bool both = upper && lower && paired >= 16 && width is >= .03 and <= 1.5;
        r.summary = $"按板轮廓复核，8×8 网格中上、下峰带分别占 {up.Cells}、{down.Cells} 格。";
        if (both)
        {
            r.Value("measuredThickness", width);
            r.summary += $" 同位置双面重复 {paired} 格，面距 {width * 1000:F0} mm。";
            if (Math.Abs(width - thickness) > Math.Max(.012, ProbeMinimum(tolerance)))
                r.summary += " 面距与板厚不符，需排除吊顶或饰面后人工核定。";
            else if (Math.Abs(up.At - top) > .010)
                r.Suggest("以双面实测位置试调板顶", $"板面标高 {up.At:F3} / {down.At:F3} m，重叠区域 {paired} 格。维持原板厚复测。", .82, (r.key, "top", up.At));
        }
        else r.summary += " 同位置的双面证据不足，不能推断板厚。";
        if (upper != lower)
        {
            double target = upper ? up.At : down.At + thickness;
            var observed = upper ? up : down;
            if (Math.Abs(target - top) > Math.Max(.010, ProbeMinimum(tolerance)) && observed.Cells >= 25)
                r.Suggest("保留板厚试调标高", $"实测{(upper ? "上" : "下")}表面 {observed.At:F3} m，{observed.Cells} 格重复观测，板厚仍需核实。", .77, (r.key, "top", target));
        }
    }

    void ProbeBeam(ProbeObservation r, Entity e, JsonObject s)
    {
        var a = s["start"]!; var b = s["end"]!;
        var from = new Vec2(Number(a[0]), Number(a[1]));
        var to = new Vec2(Number(b[0]), Number(b[1]));
        double length = (to - from).Length, width = Number(s["width"]), z0 = Number(s["bottom"]), z1 = Number(s["top"]);
        var z = new ProbeSlice(z0 - .35, z1 + .35);
        ProbeRead(r, e, (from + to) * .5, (to - from).Normalized(), length / 2 + .22, width / 2 + .2, z0 - .35, z1 + .35, (u, v, h) =>
        {
            if (Math.Abs(u) < length / 2 && Math.Abs(v) < width / 2) z.Add(h, u / length + .5, v / width + .5);
        });
        r.profile = z.Chart("height");
        var baseFace = z.Peak(z0 - .14, z0 + .14);
        if (baseFace.Plane) r.Value("soffit", baseFace.At);
        r.summary = baseFace.Plane ? $"梁底峰带 {baseFace.At:F3} m，有 {baseFace.N} 点。梁截面需单独核对。" : "梁底缺少连续的水平峰带，无法确认截面。";
    }
}
