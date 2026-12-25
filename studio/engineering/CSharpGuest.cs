using System.Text;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace Lapin.Engineering;

internal static class CSharpGuest
{
    public static void Run()
    {
        Container.RequireGuest();
        using var ms = new MemoryStream();
        Console.OpenStandardInput().CopyTo(ms);
        var bytes = ms.ToArray();
        var end = Array.IndexOf(bytes,(byte)'\n');
        using var data = JsonDocument.Parse(bytes.AsMemory(0,end));
        var points = new float[(bytes.Length-end-1)/4];
        Buffer.BlockCopy(bytes,end+1,points,0,points.Length*4);
        const string prelude = """
            using System;
            using System.Collections.Generic;
            using System.Linq;
            using System.Text.Json;
            using static System.Math;
            public static class Proposal
            {
                public static object Calculate(JsonElement input, float[] points)
                {
            """;
        var source = prelude + "\n" + data.RootElement.GetProperty("code").GetString() + "\n}}";
        var tree = CSharpSyntaxTree.ParseText(source);
        var options = new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, optimizationLevel:OptimizationLevel.Release,
            concurrentBuild:false, allowUnsafe:false);
        var sdk = System.Runtime.InteropServices.RuntimeEnvironment.GetRuntimeDirectory();
        string[] names = ["System.Private.CoreLib", "System.Runtime", "System.Collections", "System.Text.Json",
            "System.Linq", "System.Memory", "System.Numerics.Vectors", "System.Runtime.Numerics", "System.Text.RegularExpressions"];
        var compiler = CSharpCompilation.Create("Calculation", [tree],
            names.Select(n=>MetadataReference.CreateFromFile(Path.Combine(sdk,n+".dll"))), options);
        using var assembly = new MemoryStream();
        var emitted = compiler.Emit(assembly);
        if(!emitted.Success)
        {
            var d = emitted.Diagnostics.First(x=>x.Severity == DiagnosticSeverity.Error);
            Console.Write(JsonSerializer.Serialize(new {guestError=d.Id,
                line=Math.Max(0, d.Location.GetLineSpan().StartLinePosition.Line - prelude.Count(c=>c=='\n'))}));
            return;
        }
        try
        {
            var m = System.Reflection.Assembly.Load(assembly.ToArray()).GetType("Proposal")!.GetMethod("Calculate")!;
            var result = m.Invoke(null,[data.RootElement.GetProperty("input"),points]);
            Console.Write(JsonSerializer.Serialize(result));
        }
        catch (Exception e)
        {
            Console.Write(JsonSerializer.Serialize(new {guestError=(e.InnerException??e).GetType().Name,line=0}));
        }
    }
}
