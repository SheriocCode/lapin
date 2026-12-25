using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Geometry;
using Lapin.Model;
using Lapin.Platform;
using Lapin.Scan;

namespace Studio;

internal sealed partial class Worker
{
    // Read the current wall, not the detector's original wall axis. Trimming,
    // joining and refinement can all change the station of an opening.
    object Discover(JsonObject request)
    {
        if (!built) throw new InvalidOperationException("请先打开可复测草稿或完成建模。");
        if (request.Any(field => field.Key is not ("op" or "keys" or "tolerance")))
            throw new ArgumentException("查漏仅接受墙编号和复测容差。");
        if (request["keys"] is not JsonArray { Count: > 0 } input)
            throw new ArgumentException("请指定待查漏的墙编号。");
        double tolerance = request["tolerance"] == null ? ScanSettings.Tolerance(session.Model) : Number(request["tolerance"]);
        if (!(tolerance >= .001 && tolerance <= .5)) throw new ArgumentException("复测容差应在 1 至 500 mm 之间。");
        var ids = made.ToDictionary(row => Text(row, "key"), row => Text(row, "id"));
        var keys = input.Select(k => (string?)k ?? "").Distinct().ToArray();
        var walls = keys.Select(key => ids.TryGetValue(key, out var id) && session.Model.Get(id) is { Class: IfcClass.Wall } wall
            ? wall : throw new ArgumentException($"当前草稿找不到墙 {key}。")).ToArray();
        var discoveries = new List<object>();
        for (int i = 0; i < walls.Length; i++)
        {
            Progress((double)i / walls.Length, $"沿 {keys[i]} 原生墙轴检查墙面、洞壁与门楣");
            var axis = PathCurve.Of(walls[i]);
            if (axis.IsArc || axis.Length < .9) continue;
            // Bound the amount of cloud held in memory for long walls. Each
            // candidate belongs to the window containing its centre.
            for (double at = 0; at < axis.Length; at += 12)
                DiscoverWindow(walls[i], keys[i], axis.Length, at, tolerance, discoveries);
        }
        Progress(1, $"发现 {discoveries.Count} 处有边界支撑的疑似漏建洞口");
        return new { discoveries };
    }

    readonly record struct DiscoveryPoint(double U, double V, double Z);

    void DiscoverWindow(Entity wall, string hostKey, double length, double at, double tolerance, List<object> discoveries)
    {
        var frame = Openings.FrameOf(session.Model, wall, length / 2);
        if (WallLean.Shaped(session.Model, wall) || frame.KMin != 0 || frame.KMax != 0) return;
        double bottom = frame.Base, top = bottom + Walls.HeightOf(session.Model, wall);
        double half = (frame.YMax - frame.YMin) / 2;
        if (top - bottom < 1.85 || half < .035) return;
        double from = Math.Max(0, at - 3), to = Math.Min(length, at + 15), mid = (from + to) / 2;
        var origin = frame.Start + frame.Left * frame.Centre;
        int n = (int)Math.Ceiling((to - from) / .06);
        double step = (to - from) / n;
        int Index(double station) => Math.Clamp((int)Math.Floor((station - from) / step), 0, n - 1);
        var strips = Enumerable.Range(0,n).Select(_ => new List<DiscoveryPoint>()).ToArray();
        var faces = new ProbeSlice(-half - .14, half + .14);
        var observation = new ProbeObservation(hostKey, "wall");
        ProbeRead(observation, wall, origin + frame.Dir * mid, frame.Dir, (to - from) / 2, half + .14,
            bottom - .06, Math.Min(top, bottom + 4.10), (u,v,z) =>
        {
            double along = u + mid;
            strips[Index(along)].Add(new(along, v, z));
            if (z > bottom + .12 && z < top - .07)
                faces.Add(v, (along - from) / (to - from), (z - bottom) / (top - bottom));
        });
        // Small modelling offsets must not create a gap over the entire wall.
        var plus = faces.Peak(Math.Max(.02, half - .10), half + .10);
        var minus = faces.Peak(-half - .10, Math.Min(-.02, -half + .10));
        bool left = plus.N >= 50 && plus.Columns(2) >= 2;
        bool right = minus.N >= 50 && minus.Columns(2) >= 2;
        if (!left && !right) return;
        double front = left ? plus.At : half, back = right ? minus.At : -half;
        double depth = front - back, band = Math.Clamp(.75 * tolerance, .014, .027);
        if (depth < .07 || Math.Abs(2 * half - depth) > .16) return;
        double inset = Math.Min(.035, depth * .20);
        bool Surface(double v) => (left && Math.Abs(v-front) < band) || (right && Math.Abs(v-back) < band);
        bool Inner(double v) => v > back + inset && v < front - inset;
        double low = bottom + .12, high = bottom + 1.52;
        static int Bin(double fraction) => Math.Clamp((int)(fraction * 8),0,7);
        bool[] present = new bool[n];
        for (int i = 0; i < n; i++)
        {
            int[] hits = new int[8];
            foreach (var p in strips[i])
                if (p.Z > low && p.Z < high && Surface(p.V)) hits[Bin((p.Z-low)/(high-low))]++;
            present[i] = hits.Count(k => k >= 2) >= 3 || hits.Count(k => k > 0) >= 5;
        }
        // Require a continuing wall shoulder on each side, not just an edge of
        // the scan. Ignore a lone occupied strip inside an otherwise clear void.
        bool Solid(int i) => present[i] && ((i > 0 && present[i-1]) || (i+1 < n && present[i+1]));
        var cuts = Openings.PlacedOn(session.Model, wall.Id);
        for (int i = 0; i < n;)
        {
            if (Solid(i)) { i++; continue; }
            int first = i;
            while (i < n && !Solid(i)) i++;
            if ((i-first)*step is < .48 or > 4.25 || first < 3 || i+3 > n) continue;
            if (!Solid(first-3) || !Solid(i+2)) continue;
            double a = from + first*step, b = from + i*step;
            if (cuts.Any(c => c.Along + c.Width/2 > a-.04 && c.Along - c.Width/2 < b+.04)) continue;
            var local = strips[Index(a-.5)..(Index(b+.5)+1)].SelectMany(s => s).ToArray();

            // The centre of a stepped jamb is not the unobstructed edge.
            // Find a repeatable face, then use the inward quantile of its returns.
            (double Edge, long Count, int Bands)? Jamb(double edge, bool start)
            {
                var slice = new ProbeSlice(edge-.16,edge+.16);
                double Height(double z) => (z-low)/(high-low);
                foreach (var p in local)
                    if (Inner(p.V) && p.Z > low && p.Z < high)
                        slice.Add(p.U, (p.V-back-inset)/(depth-2*inset), Height(p.Z));
                var peak = slice.Peak(edge-.135,edge+.135,.018);
                var spread = slice.Range(peak.At-.055,peak.At+.055);
                if (peak.N < 16 || spread.N < 36 || spread.Columns(3) < 3 || spread.Rows(2) < 5) return null;
                var stations = local.Where(p => Inner(p.V) && p.Z > low && p.Z < high && Math.Abs(p.U-peak.At)<.055)
                    .Select(p => p.U).Order().ToArray();
                if (stations.Length < 24) return null;
                double u = stations[(int)((stations.Length-1)*(start ? .95 : .05))];
                return (u + (start ? .006 : -.006), spread.N, spread.Rows(2));
            }
            if (Jamb(a,true) is not { } lo || Jamb(b,false) is not { } hi) continue;
            double along = (lo.Edge+hi.Edge)/2, width = hi.Edge-lo.Edge;
            if (along < at || along >= at+12 || width is < .50 or > 4.2 || lo.Edge < .10 || hi.Edge > length-.10) continue;
            if (cuts.Any(c => Math.Abs(c.Along-along) <= (c.Width+width)/2+.04)) continue;
            var soffit = new ProbeSlice(bottom+1.60,Math.Min(top-.10,bottom+3.70),.004);
            var ground = new ProbeSlice(bottom-.06,bottom+.06,.004);
            double WidthFraction(double u) => (u-lo.Edge-.055)/(width-.11);
            foreach (var p in local)
            {
                double w = WidthFraction(p.U);
                if (w is < 0 or > 1 || !Inner(p.V)) continue;
                double t = (p.V-back-inset)/(depth-2*inset);
                soffit.Add(p.Z,w,t);
                ground.Add(p.Z,w,t);
            }
            var lintel = soffit.Peak(bottom+1.62,Math.Min(top-.13,bottom+3.65),.018);
            int lintelStrips = lintel.Columns(2);
            if (lintel.N < 36 || lintelStrips < 5 || lintel.Rows(3) < 3) continue;
            double head = lintel.At;
            var floor = ground.Peak(bottom-.045,bottom+.045,.017);
            int floorStrips = floor.Columns(1);
            // A closed panel or a hidden wall is not a through-opening. Even
            // a convincing rectangular shadow needs a soffit and two side reveals.
            int[] body = new int[64], header = new int[8];
            foreach (var p in local)
            {
                double w = WidthFraction(p.U);
                if (w is < 0 or > 1) continue;
                if (p.Z > bottom+.07 && p.Z < head-.065 && p.V >= back-band && p.V <= front+band)
                    body[8*Bin((p.Z-bottom-.07)/(head-bottom-.135)) + Bin(w)]++;
                if (p.Z > head+.055 && p.Z < Math.Min(top-.025,head+.385) && Surface(p.V)) header[Bin(w)]++;
            }
            int emptyCells = body.Count(k => k < 2), headerStrips = header.Count(k => k >= 3);
            if (emptyCells < 59 || headerStrips < 6 || floorStrips < 4) continue;
            var relatedKeys = new List<string>();
            foreach (var row in made)
            {
                if (Text(row,"kind") != "column" || session.Model.Get(Text(row,"id")) is not { } column) continue;
                var shape = Shape(session.Model,column);
                var xy = shape["at"]!;
                double dx = Number(xy[0])-origin.X, dy = Number(xy[1])-origin.Y;
                double edge = Math.Abs(Math.Abs(dx*frame.Dir.X + dy*frame.Dir.Y - along) - width/2);
                double lateral = dx*frame.Left.X + dy*frame.Left.Y;
                double radius = Math.Max(Number(shape["width"]),Number(shape["depth"]))/2;
                if (edge <= radius+.065 && lateral >= back-radius && lateral <= front+radius &&
                    Number(shape["top"]) > bottom && Number(shape["base"]) < head)
                    relatedKeys.Add(Text(row,"key"));
            }
            double start = Math.Max(0,lo.Edge-.30), end = Math.Min(length,hi.Edge+.30), upper = Math.Min(top,head+.38);
            int cols = Math.Min(48,(int)Math.Ceiling((end-start)/.055)), rows = Math.Min(32,(int)Math.Ceiling((upper-bottom)/.075));
            double stepX = (end-start)/cols, stepZ = (upper-bottom)/rows;
            var counts = new int[cols*rows];
            foreach (var p in local)
            {
                if (!Surface(p.V) || p.U < start || p.U >= end || p.Z < bottom || p.Z >= upper) continue;
                int col = Math.Min(cols-1,(int)((p.U-start)/stepX)), row = Math.Min(rows-1,(int)((p.Z-bottom)/stepZ));
                counts[row*cols+col]++;
            }
            var centre = origin + frame.Dir * ((start+end)/2) + frame.Left * ((front+back)/2);
            double ex = Math.Abs(frame.Dir.X)*(end-start)/2 + Math.Abs(frame.Left.X)*(depth/2+.09);
            double ey = Math.Abs(frame.Dir.Y)*(end-start)/2 + Math.Abs(frame.Left.Y)*(depth/2+.09);
            double[] box = [centre.X-ex,centre.Y-ey,bottom-.05,centre.X+ex,centre.Y+ey,upper];
            double strength = Math.Round(.40 + .15*lintelStrips/8 + .10*headerStrips/8 + .10*floorStrips/8 +
                .15*Math.Min(lo.Bands,hi.Bands)/8 + (left && right ? .06 : 0),3);
            var summary = $"{hostKey} 沿墙 {along:F2} m 处疑似漏建落地洞口，净宽约 {width:F2} m、高约 {head-bottom:F2} m。"
                + $"洞内 {emptyCells}/64 格无连续回波，左右洞壁分别在 {lo.Bands}/8、{hi.Bands}/8 个高度段有支撑，洞顶下表面覆盖 {lintelStrips}/8 段。";
            discoveries.Add(new {
                hostKey, along, width, bottom, head, summary, strength, relatedKeys, box,
                metrics = new {
                    emptyCells, totalCells = 64, lintelPoints = lintel.N, lintelStrips,
                    leftJambPoints = lo.Count, rightJambPoints = hi.Count, leftJambBands = lo.Bands, rightJambBands = hi.Bands,
                    headerStrips, floorStrips, floorPoints = floor.N, pairedFaces = left && right,
                },
                profile = new {cols, rows, counts, start, bottom, stepX, stepZ},
            });
        }
    }
}
