using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Lapin.Protocol;
using Lapin.Package;
using Lapin.Platform;

namespace Studio;

internal sealed partial class Worker
{
    // Both snapshots use the editor's product and modules, including its boolean
    // engine. A changed neighbouring wall can trim stairs with identical attributes.
    static object DirectDiff(JsonObject request)
    {
        var product = ModuleLoader.ReadProduct(Text(request, "product"));
        var catalog = ModuleCatalog.Create(ModuleLoader.Load(Text(request, "modules"), product.Modules));
        Views.UseProduct(product);
        Session Snapshot(string key)
        {
            var file = Text(request, key);
            using var input = File.OpenRead(file);
            var digest = Convert.ToHexStringLower(SHA256.HashData(input));
            if (digest != Text(request, key + "Hash")) throw new IOException("比对期间工程已变化。");
            input.Position = 0;
            var contents = LapinPackage.Read(input);
            var session = new Session(catalog, product);
            session.Load(contents.Entities, contents.Relations, file, contents.Classes, contents.Extensions);
            return session;
        }

        var before = Snapshot("before");
        var after = Snapshot("after");
        return ModelPreview.Compare(before, after, request["preview"]?.GetValue<bool>() == true);
    }
}
