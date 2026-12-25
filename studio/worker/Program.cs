using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Lapin.Architecture;
using Lapin.Model;
using Lapin.Package;
using Lapin.Platform;
using Lapin.PointClouds;
using Lapin.Scan;
using Lapin.Structure;

namespace Studio;

internal sealed partial class Worker
{
    static readonly JsonSerializerOptions Wire = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    static void Emit(object message) => Console.WriteLine(JsonSerializer.Serialize(message, Wire));
    static void Progress(double n, string message) => Emit(new { progress = Math.Round(n, 3), message });

    public static void Main()
    {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        Worker? worker = null;
        while (Console.ReadLine() is { } line)
        {
            try
            {
                var request = JsonNode.Parse(line.TrimStart('\uFEFF'))!.AsObject();
                string op = Text(request, "op");
                if (op == "directDiff")
                {
                    Emit(new { ok = true, result = DirectDiff(request) });
                    continue;
                }
                if (op == "open")
                {
                    if (worker != null) throw new InvalidOperationException("每次任务只能打开一个项目。");
                    var next = new Worker();
                    var result = next.Open(request);
                    worker = next;
                    Emit(new { ok = true, result });
                    continue;
                }
                if (worker == null) throw new InvalidOperationException("请先打开点云。");
                object response = op switch
                {
                    "sample" => worker.Sample(Box(request)),
                    "probe" => worker.Probe(request),
                    "discover" => worker.Discover(request),
                    "detect" => worker.Detect(request),
                    "build" => worker.Build(request),
                    "repair" => worker.Repair(request),
                    "outline" => worker.TrialOutline(request),
                    "revise" => worker.Revise(request),
                    "proposeOpening" => worker.ProposeOpening(request),
                    "check" => worker.Check(request),
                    "save" => worker.Save(),
                    _ => throw new ArgumentException("不支持的操作。")
                };
                Emit(new { ok = true, result = response });
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                Emit(new { ok = false, error = error.Message });
            }
        }
    }

    static Session Create()
    {
        ILapinModule[] modules = [new ArchitectureModule(), new ScanModule(), new StructureModule()];
        return new Session(ModuleCatalog.Create(modules), new ProductManifest("lapin", "Lapin", ["core", .. modules.Select(m => m.Id)]));
    }

    static PackageContent Load(Session s, string file)
    {
        using var input = File.OpenRead(file);
        var content = LapinPackage.Read(input);
        s.Load(content.Entities, content.Relations, file, content.Classes, content.Extensions);
        return content;
    }

    readonly Session session = Create();
    JsonObject? document;
    string dir = "";
    string linkId = "";
    PointStore store = null!;
    static string Text(JsonNode obj, string key) => (string?)obj[key] ?? throw new ArgumentException($"缺少 {key}。");
    static JsonArray Strings(IEnumerable<string> values) => new([.. values.Select(x => (JsonNode)x)]);
    static double[] Box(JsonObject request)
    {
        if (request["box"] is not JsonArray { Count: 6 } b) throw new ArgumentException("需要六个范围坐标，单位为米。");
        var values = b.Select(n => (double)n!).ToArray();
        if (!values.All(double.IsFinite) || Enumerable.Range(0, 3).Any(i => values[i] >= values[i + 3]))
            throw new ArgumentException("范围必须有正的长、宽和高。");
        return values;
    }
    JsonObject Run(string command, JsonObject args)
    {
        session.Execute(command, args, out var result);
        return result?.AsObject() ?? new();
    }
    JsonObject Ask(string query, JsonObject args) => session.Query(query, args)!.AsObject();

    Session? LinkAndIndex(string source, string? editable, string? baseline)
    {
        Session? original = null;
        if ((editable ?? baseline) is { } file)
        {
            document = LoadStudio(session, file, source);
            linkId = session.Model.Entities.Single(PointCloudLinks.Is).Id;
            if (editable == null) ReadPrevious();
            else if (baseline != null)
            {
                original = Create();
                LoadStudio(original, baseline, source);
                if (Spatial.Project(original.Model)?.Id != Spatial.Project(session.Model)?.Id)
                    throw new InvalidDataException("编辑结果与正式基底来自不同工程。");
            }
        }
        else
        {
            var link = Run("pointcloud.link", new JsonObject
            {
                ["path"] = source,
                ["placement"] = new JsonObject { ["mode"] = "origin", ["units"] = "m" }
            });
            linkId = Text(link, "id");
        }

        while (true)
        {
            var status = Ask("pointcloud.status", new() { ["id"] = linkId });
            if ((string?)status["state"] == "ready") break;
            if ((string?)status["state"] != "indexing")
                throw new InvalidOperationException((string?)status["error"] ?? "点云无法索引，请核对源文件。");
            Progress(0.8 * ((double?)status["done"] ?? 0), "索引点云 · " + (string?)status["stage"]);
            Thread.Sleep(550);
        }
        session.TakeDeliveries();
        store = PointCloudLinks.StoreOf(session.Model.Get(linkId)!) ?? throw new InvalidOperationException("未找到点云索引。");
        if (store.Units is "ft" or "usft") throw new InvalidOperationException("点云以英尺计量。请先转换为米。");
        return original;
    }

    object Open(JsonObject a)
    {
        var source = Text(a, "source");
        dir = Text(a, "dir");
        if (!Path.IsPathFullyQualified(source) || !File.Exists(source) ||
            !Path.IsPathFullyQualified(dir) || !Directory.Exists(dir)) throw new ArgumentException("点云和任务目录需要已存在的绝对路径。");
        Progress(0, "读取点云头信息");
        var editable = (string?)a["editable"];
        var baseline = (string?)a["base"];
        var refine = (bool?)a["refine"] == true;
        if (refine && (editable == null || a["priorKeys"] is not JsonObject { Count: > 0 }))
            throw new ArgumentException("试修需要独立的 editable 草稿和 priorKeys 构件映射。");
        if (refine && new[] { editable, baseline }.Any(file => file != null &&
            string.Equals(Path.GetFullPath(file), Path.GetFullPath(Path.Combine(dir, "draft.lapin")), StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException("试修输出不能覆盖输入工程，请创建独立的试算目录。");
        Session? original;
        // Native indexing jobs are deduplicated only inside one .NET process. Two Studio
        // tasks must not both rebuild the same on-disk index after a cold start.
        using (var indexing = new Mutex(false, "LapinStudio.Index." + PointCloudLinks.KeyOfPath(source)))
        {
            try { while (!indexing.WaitOne(1500)) Progress(0, "等待另一任务完成同一份点云的索引"); }
            catch (AbandonedMutexException) { /* We acquired the mutex after an interrupted task. */ }
            try { original = LinkAndIndex(source, editable, baseline); }
            finally { indexing.ReleaseMutex(); }
        }
        Progress(0.82, "生成点云预览");
        var count = (bool?)a["sample"] != false
            ? PointSamples.Write(store, Path.Combine(dir, "cloud.bin"), 1_000_000, null, p => Progress(0.82 + p * 0.17, "抽取预览点")).Samples : 0;
        var (box, basis) = SuggestedRegion(store);
        if (refine) OpenRefinement(original, a["priorKeys"]!.AsObject());
        else if (editable != null) ReviewEditable(original, a["priorKeys"]?.AsObject());
        Progress(1, "点云已就绪");
        return new
        {
            bounds = store.Bounds, core = store.Core, box, basis, points = store.Points, samples = count,
            hasColor = store.HasColor, hasIntensity = store.HasIntensity, format = store.Format,
            units = "m", sourceUnits = store.Units, crs = store.Crs, previous = previous.Count, notes = store.Notes,
            changes = editChanges, candidates = editable != null ? candidates.Values.ToArray() : null
        };
    }

    static (double[] Box, string Basis) SuggestedRegion(PointStore cloud)
    {
        // Pick a populated XY tile, then look for a dominant horizontal surface in that tile.
        var box = cloud.Core;
        var histogram = new Dictionary<(int X, int Y, int Z), int>();
        long read = 0;
        foreach (var node in cloud.Nodes)
        {
            var tile = cloud.Read(node.Name);
            for (int i = 0; i < tile.Count; i++)
            {
                var key = ((int)Math.Floor((tile.X(i) - box[0]) / 12), (int)Math.Floor((tile.Y(i) - box[1]) / 12),
                    (int)Math.Round(tile.Z(i) / 0.10));
                histogram[key] = histogram.GetValueOrDefault(key) + 1;
            }
            if ((read += tile.Count) >= 500_000) break;
        }
        if (histogram.Count == 0) throw new InvalidDataException("点云中没有可用点。");
        var peak = histogram.MaxBy(pair => pair.Value).Key;
        var x = box[0] + peak.X * 12;
        var y = box[1] + peak.Y * 12;
        var z = peak.Z * 0.10;
        var below = 0;
        var above = 0;
        foreach (var (k, n) in histogram)
            if (k.X == peak.X && k.Y == peak.Y)
            {
                var dz = k.Z - peak.Z;
                if (dz is >= 3 and <= 40) above += n;
                if (dz is <= -3 and >= -40) below += n;
            }
        var bottom = z - (above >= below ? 0.30 : 3.7);
        return ([x, y, bottom, x + 12, y + 12, bottom + 4], "按点云索引中的局部高密度水平层建议，请核对任务边界和标高。");
    }

    object Sample(double[] box)
    {
        Progress(0, "提取局部点云");
        var (points, samples) = PointSamples.Write(store, Path.Combine(dir, "region.bin"), 700_000, box, p => Progress(p, "提取局部点云"));
        Progress(1, $"已提取 {samples} 个显示点");
        return new { points, samples };
    }
}
