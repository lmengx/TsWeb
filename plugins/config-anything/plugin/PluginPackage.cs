using System.Reflection.Metadata;
using System.Reflection;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;

namespace TsWeb.ConfigAnything;

// Metadata inspection never executes downloaded assemblies.
public sealed record PluginPackage(string AssemblyName, string Version, string Key, string Hash, JArray Files, string[] Assemblies)
{
    public static string ExternalKey(string name) => "external-" + Hex(Encoding.UTF8.GetBytes(name))[..20];
    private static string Hex(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    public static PluginPackage Parse(string mainFile, string json)
    {
        var files = JArray.Parse(json);
        if (files.Count is < 1 or > 21) throw new ArgumentException("插件包 DLL 数量无效");
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var identities = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var fingerprints = new List<string>();
        string? mainName = null, version = null;
        long total = 0;
        foreach (var token in files)
        {
            var file = (string?)token["fileName"] ?? "";
            if (file.Length == 0 || file.IndexOfAny(['/', '\\', ':', '\0', '\r', '\n']) >= 0 || file.Any(char.IsControl) ||
                !file.EndsWith(".dll", StringComparison.OrdinalIgnoreCase) || file != file.Trim() || !names.Add(file))
                throw new ArgumentException("插件包 DLL 文件名无效或重复");
            var encoded = (string?)token["base64"] ?? "";
            if (encoded.Length > 28 * 1024 * 1024) throw new ArgumentException("DLL 过大");
            byte[] bytes;
            try { bytes = Convert.FromBase64String(encoded); }
            catch (FormatException) { throw new ArgumentException("DLL 编码无效"); }
            if (bytes.Length is 0 or > 20 * 1024 * 1024 || (total += bytes.Length) > 50 * 1024 * 1024)
                throw new ArgumentException("插件包过大");
            var sha = Hex(bytes);
            if ((string?)token["sha256"] != sha) throw new ArgumentException("DLL SHA-256 校验失败");
            using var stream = new MemoryStream(bytes, false);
            using var pe = new PEReader(stream);
            if (!pe.HasMetadata) throw new ArgumentException("请选择托管插件 DLL");
            var metadata = pe.GetMetadataReader();
            if (!metadata.IsAssembly) throw new ArgumentException("DLL 缺少程序集元数据");
            var assembly = metadata.GetAssemblyDefinition();
            var identity = metadata.GetString(assembly.Name);
            if (!identity.Equals(Path.GetFileNameWithoutExtension(file), StringComparison.OrdinalIgnoreCase) || !identities.Add(identity))
                throw new ArgumentException("DLL 名称与程序集身份不一致或重复");
            if (file == mainFile)
            {
                var plugin = metadata.TypeDefinitions.Any(handle => {
                    var type = metadata.GetTypeDefinition(handle);
                    if ((type.Attributes & TypeAttributes.Public) == 0 || (type.Attributes & TypeAttributes.Abstract) != 0) return false;
                    return type.GetCustomAttributes().Any(attributeHandle => {
                        var constructor = metadata.GetCustomAttribute(attributeHandle).Constructor;
                        var owner = constructor.Kind == HandleKind.MemberReference
                            ? metadata.GetMemberReference((MemberReferenceHandle)constructor).Parent
                            : constructor.Kind == HandleKind.MethodDefinition
                                ? metadata.GetMethodDefinition((MethodDefinitionHandle)constructor).GetDeclaringType() : default(EntityHandle);
                        return owner.Kind == HandleKind.TypeReference
                            ? metadata.GetString(metadata.GetTypeReference((TypeReferenceHandle)owner).Name) == "ApiVersionAttribute"
                            : owner.Kind == HandleKind.TypeDefinition && metadata.GetString(metadata.GetTypeDefinition((TypeDefinitionHandle)owner).Name) == "ApiVersionAttribute";
                    });
                });
                if (!plugin) throw new ArgumentException("主 DLL 没有公开的 TShock 插件入口");
                mainName = identity; version = assembly.Version.ToString();
            }
            fingerprints.Add(file + ":" + sha + "\n");
        }
        if (mainName == null) throw new ArgumentException("插件包缺少主 DLL");
        return new(mainName, version!, ExternalKey(mainName),
            Hex(Encoding.UTF8.GetBytes(string.Concat(fingerprints.Order(StringComparer.Ordinal)))), files, identities.ToArray());
    }
}
