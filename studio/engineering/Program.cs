using System.Text.Json;
using System.Runtime.InteropServices;
using System.IO.Compression;
using Lapin.Engineering;

static void Copy(string from,string to)
{
    Directory.CreateDirectory(Path.GetDirectoryName(to)!);
    using var source = File.OpenRead(from);
    using var dest = File.Open(to, FileMode.CreateNew, FileAccess.Write);
    source.CopyTo(dest);
}

static void StageDotNet(string dir)
{
    var runtime = new DirectoryInfo(RuntimeEnvironment.GetRuntimeDirectory());
    var root = runtime.Parent!.Parent!.Parent!.FullName;
    var fxr = Path.Combine("host","fxr",runtime.Name,"hostfxr.dll");
    Copy(Path.Combine(root,"dotnet.exe"),Path.Combine(dir,"dotnet.exe"));
    Copy(Path.Combine(root,fxr),Path.Combine(dir,fxr));
    foreach(var file in runtime.EnumerateFiles())
        Copy(file.FullName,Path.Combine(dir,"shared","Microsoft.NETCore.App",runtime.Name,file.Name));
    foreach(var name in new[] {"Lapin.Engineering.dll","Lapin.Engineering.deps.json","Lapin.Engineering.runtimeconfig.json",
        "Microsoft.CodeAnalysis.dll","Microsoft.CodeAnalysis.CSharp.dll"})
        Copy(Path.Combine(AppContext.BaseDirectory,name),Path.Combine(dir,name));
}

static void StagePython(string python,string dir)
{
    var dll = Directory.EnumerateFiles(python,"python3??.dll").Single(f => Path.GetFileName(f).Length==13);
    var name = Path.GetFileNameWithoutExtension(dll);
    foreach(var file in new[]{"python.exe",Path.GetFileName(dll),"vcruntime140.dll","vcruntime140_1.dll","msvcp140.dll"})
        if(File.Exists(Path.Combine(python,file)))Copy(Path.Combine(python,file),Path.Combine(dir,file));
    Copy(Path.Combine(AppContext.BaseDirectory,"PythonGuest.py"),Path.Combine(dir,"PythonGuest.py"));
    var lib = Path.Combine(python,"Lib");
    using var archive = ZipFile.Open(Path.Combine(dir,name+".zip"),ZipArchiveMode.Create);
    foreach(var path in new[]{"","collections","encodings","importlib","json","re","statistics","urllib"})
    {
        var folder = Path.Combine(lib,path);
        if(!Directory.Exists(folder))continue;
        foreach(var file in Directory.EnumerateFiles(folder,"*.py"))
            archive.CreateEntryFromFile(file, Path.GetRelativePath(lib,file).Replace('\\','/'),CompressionLevel.NoCompression);
    }
    File.WriteAllText(Path.Combine(dir,name+"._pth"),name+".zip\n");
}

if(args is ["guest"]) { CSharpGuest.Run(); return; }
try
{
    using var ms = new MemoryStream();
    Console.OpenStandardInput().CopyTo(ms);
    var request = ms.ToArray();
    if(request.Length > 12*1024*1024)throw new InvalidOperationException("size");
    var root = Path.Combine(Environment.CurrentDirectory,".artifacts","isolated");
    using var container = new Container(root);
    string result;
    if(args is ["python",var python])
    {
        StagePython(python,container.Folder);
        result = container.Run("python.exe","-I -B -S -X utf8 PythonGuest.py",request);
    }
    else if(args is ["csharp"])
    {
        StageDotNet(container.Folder);
        result = container.Run("dotnet.exe","Lapin.Engineering.dll guest",request);
    }
    else throw new InvalidOperationException("args");
    Console.Write(result);
}
catch(Exception e)
{
    Console.Error.Write(e is InvalidOperationException? e.Message : e.GetType().Name);
    Environment.ExitCode=1;
}
