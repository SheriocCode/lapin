using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;

namespace Studio;

internal sealed partial class Worker
{
    // Compare the column against the modelled openings, even when the probe only named the column.
    // Geometry and point evidence must remain distinguishable: proximity is a reason to investigate,
    // never authority to delete a column or merge it into the opening.
    bool ProbeJamb(ProbeObservation r, Vec2 centre, double radius, double bottom, double top)
    {
        var model = session.Model;
        string? key = null;
        double nearest = double.PositiveInfinity, gap = 0, across = 0, headGap = 0, depth = 0;
        foreach (var opening in model.OfClass(IfcClass.OpeningElement))
        {
            if (Openings.WallOf(model, opening.Id) is not { Class: IfcClass.Wall } wall) continue;
            var p = Openings.Place(model, opening);
            var frame = Openings.FrameOf(model, wall, p.Along);
            double sill = frame.Base + p.Sill, head = sill + p.Height;
            if (top < sill || bottom > head) continue;
            var d = centre - frame.Start;
            double localX = d.X * frame.Dir.X + d.Y * frame.Dir.Y;
            double localY = d.X * frame.Left.X + d.Y * frame.Left.Y;
            double along = Math.Abs(Math.Abs(localX - p.Along) - p.Width / 2);
            double normal = Math.Max(0, Math.Max(frame.YMin - localY, localY - frame.YMax));
            double distance = Math.Sqrt(along * along + normal * normal);
            if (distance > radius + .10 || distance >= nearest) continue;
            var element = p.Fill ?? opening;
            var row = made.Find(x => Text(x, "id") == element.Id);
            var name = row != null ? Text(row, "key") : (string?)element.Attrs[Evidence]?["key"];
            if (name == null) continue;
            int anchor = ProbeAnchor(wall, frame.Dir);
            double fromLeft = frame.YMax - localY, fromRight = localY - frame.YMin;
            nearest = distance;
            key = name;
            gap = along;
            across = anchor == 0 ? Math.Min(fromLeft, fromRight) : anchor > 0 ? fromLeft : fromRight;
            depth = frame.YMax - frame.YMin;
            headGap = top - head;
        }
        if (key == null) return false;
        r.metrics["relatedOpening"] = key;
        r.Value("jambGap", gap);
        r.Value("headGap", headGap);
        r.Value("revealDepth", across);
        bool risk = gap <= radius + .025 && across >= -.025 && across <= depth + .025 && Math.Abs(headGap) <= .05;
        r.metrics["jambRisk"] = risk;
        if (risk) r.summary += $" 柱心沿墙距 {key} 洞端 {gap * 1000:F0} mm，柱顶与洞顶高差 {headGap * 1000:+0;-0;0} mm，可能为门窗侧壁回波。";
        return risk;
    }
}
