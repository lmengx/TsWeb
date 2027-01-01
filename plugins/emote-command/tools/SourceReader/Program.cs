using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text.Json;
using System.Diagnostics;
using System.Reflection;

if (args.Length == 4 && args[0] == "--texture")
{
    var data = File.ReadAllBytes(args[1]);
    if (data.Length < 10 || data[0] != 'X' || data[1] != 'N' || data[2] != 'B') throw new InvalidDataException("Not an XNB");
    if (BitConverter.ToInt32(data, 6) != data.Length) throw new InvalidDataException("Truncated XNB");
    if ((data[5] & 0xC0) == 0) { File.WriteAllBytes(args[2], data[10..]); return; }
    if ((data[5] & 0xC0) != 0x80) throw new InvalidDataException("Only XNB LZX compression is supported");
    var assembly = Assembly.LoadFrom(Path.GetFullPath(args[3]));
    var type = assembly.GetType("Microsoft.Xna.Framework.Content.LzxDecoder", throwOnError: true)!;
    var decoder = Activator.CreateInstance(type, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
        binder: null, args: new object[] { 16 }, culture: null)!;
    var decompress = type.GetMethod("Decompress", BindingFlags.Instance | BindingFlags.Public)!;
    using var input = new MemoryStream(data[14..]);
    using var output = new MemoryStream();
    while (input.Position < input.Length)
    {
        int Byte() { var b = input.ReadByte(); return b < 0 ? throw new EndOfStreamException() : b; }
        var first = Byte();
        var second = Byte();
        var frameSize = 32768;
        var blockSize = (first << 8) | second;
        if (first == 255) { frameSize = (second << 8) | Byte(); blockSize = (Byte() << 8) | Byte(); }
        if (frameSize == 0 || blockSize == 0) break;
        var next = input.Position + blockSize;
        if (next > input.Length) throw new InvalidDataException("Truncated LZX block");
        var result = (int)decompress.Invoke(decoder, new object[] { input, blockSize, output, frameSize })!;
        if (result != 0) throw new InvalidDataException("LZX decompression failed");
        input.Position = next;
    }
    if (output.Length != BitConverter.ToInt32(data, 10)) throw new InvalidDataException("Wrong decoded XNB length");
    File.WriteAllBytes(args[2], output.ToArray());
    return;
}

// Reads metadata/resources without loading or executing the game assembly.
if (args.Length != 2) throw new ArgumentException("SourceReader <Terraria.exe> <output-directory>");
Directory.CreateDirectory(args[1]);
File.WriteAllText(Path.Combine(args[1], "version.json"), JsonSerializer.Serialize(FileVersionInfo.GetVersionInfo(args[0]).FileVersion));
using var stream = File.OpenRead(args[0]);
using var pe = new PEReader(stream);
var metadata = pe.GetMetadataReader();
var fields = new Dictionary<string, int>();
foreach (var handle in metadata.TypeDefinitions)
{
    var type = metadata.GetTypeDefinition(handle);
    if (metadata.GetString(type.Namespace) != "Terraria.GameContent.UI" || metadata.GetString(type.Name) != "EmoteID") continue;
    foreach (var fieldHandle in type.GetFields())
    {
        var field = metadata.GetFieldDefinition(fieldHandle);
        var constantHandle = field.GetDefaultValue();
        if (constantHandle.IsNil) continue;
        var constant = metadata.GetConstant(constantHandle);
        if (constant.TypeCode == ConstantTypeCode.Int32)
            fields[metadata.GetString(field.Name)] = metadata.GetBlobReader(constant.Value).ReadInt32();
    }
}
File.WriteAllText(Path.Combine(args[1], "ids.json"), JsonSerializer.Serialize(fields));
var resourceSection = pe.GetSectionData(pe.PEHeaders.CorHeader!.ResourcesDirectory.RelativeVirtualAddress);
var resources = new List<string>();
foreach (var handle in metadata.ManifestResources)
{
    var resource = metadata.GetManifestResource(handle);
    var name = metadata.GetString(resource.Name);
    resources.Add(name);
    if (!resource.Implementation.IsNil || !name.EndsWith(".json") ||
        !(name.Contains("zh-Hans") || name.Contains("en-US"))) continue;
    var reader = resourceSection.GetReader(checked((int)resource.Offset), resourceSection.Length - checked((int)resource.Offset));
    var length = reader.ReadInt32();
    File.WriteAllBytes(Path.Combine(args[1], name), reader.ReadBytes(length));
}
File.WriteAllText(Path.Combine(args[1], "resources.json"), JsonSerializer.Serialize(resources));
Console.WriteLine(JsonSerializer.Serialize(new { constants = fields.Count, resources = resources.Count }));
