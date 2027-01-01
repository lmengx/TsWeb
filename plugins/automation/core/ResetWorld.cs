using System.Buffers.Binary;
namespace TSWeb.Automation;

internal static class ResetWorld
{
    const int V1458 = 326, V1462 = 329;

    internal static J Preview(string source, int serverVersion)
    {
        var target = World(source);
        var version = target.Num("version");
        if (version <= serverVersion) return target;
        Require(version == V1462 && serverVersion == V1458,
            $"世界版本高于服务端（地图 {version}，服务端 {serverVersion}）");
        using var input = File.OpenRead(Plain(source));
        Read329Header(input);
        target["installVersion"] = V1458;
        return target;
    }

    // The last 329 world flag (noSpidersSeed) precedes the length-prefixed
    // generation manifest. The tile data and all subsequent sections move back one byte.
    static (byte[] Header, int Flag) Read329Header(Stream input)
    {
        const string error = "无法识别 329 世界头，已停止换图";
        const int table = 26, sections = 11, first = 167;
        Span<byte> prefix = stackalloc byte[first];
        input.ReadExactly(prefix);
        int end = BinaryPrimitives.ReadInt32LittleEndian(prefix[30..]);
        Require(BinaryPrimitives.ReadInt32LittleEndian(prefix) == V1462 &&
            BinaryPrimitives.ReadInt16LittleEndian(prefix[24..]) == sections &&
            BinaryPrimitives.ReadInt32LittleEndian(prefix[table..]) == first &&
            BinaryPrimitives.ReadInt16LittleEndian(prefix[70..]) == 754 &&
            end > first && end <= 4 * 1024 * 1024 && end < input.Length, error);
        var header = new byte[end];
        prefix.CopyTo(header);
        input.ReadExactly(header.AsSpan(first));
        try
        {
            return (header, LocateFlag(header, first));
        }
        catch (Exception e) when (e is EndOfStreamException or FormatException or JsonException)
        {
            throw new InvalidOperationException(error, e);
        }
    }

    // Walk the variable-size fields of the 329 header. An empty manifest is
    // encoded as a single zero. Searching backwards for zeros would also
    // accept truncated headers and could remove the wrong world flag.
    static int LocateFlag(byte[] header, int first)
    {
        const string error = "无法识别 329 世界头，已停止换图";
        using var stream = new MemoryStream(header, false);
        using var reader = new BinaryReader(stream);
        stream.Position = first;
        void Skip(int count, int width = 1)
        {
            Require(count >= 0 && count <= (stream.Length - stream.Position) / width, error);
            stream.Position += (long)count * width;
        }
        Skip(reader.Read7BitEncodedInt()); // world name
        Skip(reader.Read7BitEncodedInt()); // seed
        Skip(52); // generator, UUID, ID, bounds and dimensions
        Skip(30 + 76 + 24); // mode, seeds, timestamps, backgrounds, spawn and time
        Skip(7 + 8 + 22 + 4 + 2); // lunar state, dungeon, progression and altars
        Skip(28 + 2 + 8 + 12 + 8 + 10); // invasion, rain, ores, biome styles and wind
        int anglers = reader.ReadInt32();
        Require(anglers >= 0 && anglers <= stream.Length - stream.Position, error);
        for (int i = 0; i < anglers; i++) Skip(reader.Read7BitEncodedInt());
        Skip(16); // quest, rescued NPCs, invasion size and cultist delay
        Skip(reader.ReadInt16(), 4); // NPC kill counters
        Skip(reader.ReadInt16(), 2); // unclaimed banners
        Skip(21 + 4); // events, party flags and cooldown
        Skip(reader.ReadInt32(), 4); // party NPCs
        Skip(13 + 4 + 6 + 7); // sandstorm, DD2, backgrounds, book and lantern night
        Skip(reader.ReadInt32(), 4); // tree variations
        Skip(2 + 16 + 30 + 8 + 1); // holidays, ores, unlocks, weather and team spawns
        Skip(reader.ReadByte(), 4); // extra spawn points
        for (int i = 0; i < 3; i++) Require(reader.ReadByte() <= 1, error);
        int flag = (int)stream.Position;
        Require(reader.ReadByte() <= 1, error);
        int size = reader.Read7BitEncodedInt();
        Require(size == stream.Length - stream.Position &&
            stream.Position == flag + 1 + (size < 128 ? 1 : size < 16384 ? 2 : 3), error);
        if (size > 0)
        {
            using var manifest = JsonDocument.Parse(header.AsMemory((int)stream.Position));
            Require(manifest.RootElement.ValueKind == JsonValueKind.Object &&
                manifest.RootElement.TryGetProperty("GenPassResults", out var results) &&
                results.ValueKind == JsonValueKind.Array, error);
        }
        return flag;
    }

    internal static void Stage(string source, string tmp, string sha, JsonNode target)
    {
        if (target["installVersion"] == null)
        {
            File.Copy(source, tmp);
            Require(Sha(tmp) == sha, "新世界摘要已变化");
            return;
        }
        Require(target.Num("version") == V1462 && target.Num("installVersion") == V1458, "换图版本不匹配");
        using var input = File.OpenRead(Plain(source));
        Require(Convert.ToHexStringLower(SHA256.HashData(input)) == sha, "新世界摘要已变化");
        input.Position = 0;
        var (header, flag) = Read329Header(input);
        BinaryPrimitives.WriteInt32LittleEndian(header, V1458);
        for (int section = 1; section < 11; section++)
        {
            var field = header.AsSpan(26 + section * 4, 4);
            BinaryPrimitives.WriteInt32LittleEndian(field, BinaryPrimitives.ReadInt32LittleEndian(field) - 1);
        }
        using (var output = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            output.Write(header.AsSpan(0, flag));
            output.Write(header.AsSpan(flag + 1));
            input.CopyTo(output);
            output.Flush(true);
        }
        var installed = World(tmp);
        Require(installed.Num("version") == V1458 && installed.Num("worldId") == target.Num("worldId") &&
            installed.Str("worldName") == target.Str("worldName"), "329 地图转换后校验失败");
    }
}
