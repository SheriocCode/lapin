using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Model;

namespace Studio;

internal sealed partial class Worker
{
    void ProbeOpening(ProbeObservation r, Entity e, JsonObject shape, double tolerance, Dictionary<string, string> ids)
    {
        var model = session.Model;
        var opening = r.kind == "opening" ? e : Openings.OpeningOf(model, e.Id)!;
        var p = Openings.Place(model, opening);
        var wall = model.Get(Text(shape, "host"))!;
        var frame = Openings.FrameOf(model, wall, p.Along);
        var centre = frame.Start + frame.Dir * p.Along + frame.Left * frame.Centre;
        var spec = r.kind == "opening" ? null : Openings.SpecOf(model, e.Id);
        var offset = spec?.Frame.Offset ?? 0;
        var depth = spec?.Frame.Depth ?? .1;
        double half = (frame.YMax - frame.YMin) / 2;
        double side = e.Bool("flipSide") ? 1 : -1;
        double reach = Math.Max(half + .35, Math.Abs(offset) + depth / 2 + .18);
        double z0 = Number(shape["bottom"]), z1 = Number(shape["head"]), span = p.Width / 2;
        var leaf = new ProbeSlice(-reach, reach);
        var jambs = new[] { new ProbeSlice(-reach, reach), new ProbeSlice(-reach, reach) };
        var backing = new ProbeSlice(-reach, reach);
        ProbeRead(r, e, centre, frame.Dir, span + .23, reach, z0 - .25, z1 + .25, (u, v, z) =>
        {
            double h = (z - z0) / (z1 - z0);
            if (h < .09 || h > .91) return;
            double inset = span - Math.Abs(u), d = v * side;
            if (inset > Math.Min(.115, span * .36)) leaf.Add(d, u / p.Width + .5, h);
            if (inset >= -.025 && inset <= .075) jambs[u < 0 ? 0 : 1].Add(d, (inset + .025) / .1, h);
            if (inset < -.065 && inset > -.205) backing.Add(d, u < 0 ? .1 : .9, h);
        });
        r.profile = leaf.Chart("frame");
        var panel = leaf.Peak(offset - .19, offset + .19, .012);
        var anchor = ProbeAnchor(wall, frame.Dir);
        double sign = anchor == 0 || anchor * side < 0 ? 1 : -1;
        var inside = backing.Peak(-sign * half - .065, -sign * half + .065);
        bool nearFace = inside.N >= 45 && inside.Rows(1) >= 5;
        if (nearFace) r.Value("wallFace", inside.At);
        r.Value("hostThickness", half * 2);
        r.metrics["panelPoints"] = panel.N;
        r.metrics["panelCells"] = panel.Cells;
        var independent = anchor != 0 && nearFace && spec is { NoFrame: not true, Frameless: null }
            ? ProbeReturns(r, e, wall, frame, centre, p.Along, span, z0, z1, tolerance,
                inside.At, side, sign, offset, depth, reach)
            : "";
        if (!panel.Plane || panel.Cells < 16)
        {
            r.summary = "扩查洞口两侧和扇面后，开口中部未形成跨高度连续的回波。无法判断贯通、玻璃或遮挡，保留原构件。" + independent;
            return;
        }
        r.Value("panelPlane", panel.At);
        var reveal = (panel.At - inside.At) * sign;
        if (nearFace) r.Value("measuredRecess", reveal);
        if (spec == null || spec.NoFrame == true || spec.Frameless != null)
        {
            r.summary = $"开口中部 {panel.N} 点形成连续平面，须核实封堵或遮挡。没有可独立调整的实体框。";
            return;
        }

        // Check both jambs at several depths. A recessed leaf alone does not establish wall thickness.
        int DepthSupport(ProbeSlice jamb)
        {
            int n = 0;
            if (!nearFace || reveal <= .06) return 0;
            for (int i = 0; i < 8; i++)
            {
                double a = inside.At + sign * reveal * (i + .05) / 8;
                double b = inside.At + sign * reveal * (i + .95) / 8;
                var part = jamb.Range(Math.Min(a, b), Math.Max(a, b));
                if (part.N >= 10 && part.Rows(1) >= 3) n++;
            }
            return n;
        }
        int d0 = DepthSupport(jambs[0]), d1 = DepthSupport(jambs[1]);
        r.metrics["leftDepthBands"] = d0;
        r.metrics["rightDepthBands"] = d1;
        r.Value("frameDepth", depth);
        r.Value("frameOffset", offset);
        var hostKey = ids.FirstOrDefault(x => x.Value == wall.Id).Key;
        if (hostKey != null) r.metrics["hostKey"] = hostKey;
        r.summary = $"扇面峰带 {panel.N} 点，相对墙中线 {1000 * panel.At:+0;-0;0} mm。";
        if (independent.Length != 0) r.summary += $" 距近侧墙面 {1000 * reveal:F0} mm。";
        else if (nearFace && reveal > .06)
            r.summary += $" 距近侧墙面 {1000 * reveal:F0} mm，两侧洞壁分别支持 {d0}/8、{d1}/8 个深度区间。";
        else r.summary += " 近侧墙面支持不足，无法从扇面单独确定进深。";
        if (independent.Length == 0 && anchor != 0 && nearFace && reveal > 2 * half + .012)
            r.summary += " 扇面进深超过墙厚，单面回波无法确定墙体背面。";
        r.summary += independent;

        // A leaf is a solid, not a zero-thickness slice through the frame centre. Compare the
        // relative step between the panel face and both shoulders. Only try combinations that
        // keep the near frame edge fixed. A recessed leaf gives no licence to thicken its wall.
        var panelBody = Joinery.Boxes(spec).Where(b => b.Role == (r.kind == "door" ? "leaf" : "glass"))
            .MaxBy(b => (b.Max.X - b.Min.X) * (b.Max.Z - b.Min.Z));
        if (panelBody == null || !nearFace || anchor == 0) return;
        double frameEdge = offset - sign * depth / 2;
        double panelEdge = sign > 0 ? panelBody.Min.Y : panelBody.Max.Y;
        double originalStep = sign * (panelEdge - frameEdge);
        if (originalStep <= .005) return;
        var shoulders = jambs.Select(j => sign > 0
            ? j.Peak(panel.At - .078, panel.At - .017, .007)
            : j.Peak(panel.At + .017, panel.At + .078, .007)).ToArray();
        if (!shoulders.All(q => q.N >= 28 && q.Rows(1) >= 5) || Math.Abs(shoulders[0].At - shoulders[1].At) > .012)
        {
            r.summary += " 两侧框肩未形成一致峰带，不推算框深。";
            return;
        }
        double shoulder = (shoulders[0].At + shoulders[1].At) / 2;
        double observedStep = sign * (panel.At - shoulder);
        double delta = observedStep - originalStep;
        double candidate = depth + 2 * delta;
        r.Value("frameShoulder", shoulder);
        r.Value("leftShoulder", shoulders[0].At);
        r.Value("rightShoulder", shoulders[1].At);
        r.Value("frameStep", observedStep);
        r.Value("modelFrameStep", originalStep);
        r.Value("nearFrameEdge", frameEdge);
        if (independent.Length != 0)
        {
            // Two or more independent traces must end close to the shoulder
            // plane. The 20 mm depth step sets the lower comparison limit.
            var shoulderDepth = sign * (shoulder - inside.At);
            int matching = new[] { "leftReturnReach", "rightReturnReach", "headReturnReach" }
                .Count(name => r.metrics.GetValueOrDefault(name) is double x &&
                    Math.Abs(x - shoulderDepth) <= Math.Clamp(tolerance, .020, .030));
            r.metrics["matchingReturns"] = matching;
            if (matching < 2)
            {
                r.summary += " 洞壁与洞顶的连续回波不足以交叉核对框肩，暂不试调框深。";
                return;
            }
        }
        if (candidate is >= .025 and <= .30 && Math.Abs(delta) is > .003 and <= .018 &&
            Math.Abs(offset) + depth / 2 - half > tolerance && panel.Cells >= 30)
            r.Suggest("保留近侧框边，按扇框阶差试配",
                $"两侧框肩与扇面阶差 {observedStep * 1000:F1} mm，模型 {originalStep * 1000:F1} mm。固定近侧框边，联动调整框深与偏移。背面未经实测，仍需核查外伸。",
                .72, (r.key, "frameDepth", candidate), (r.key, "frameOffset", offset + sign * delta));
    }
}
