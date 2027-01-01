using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
namespace TsWebCurfew;

public sealed record CurfewSnapshot(CurfewConfig Config, string Revision);

/// <summary>只读取本插件配置；旧版数据只能通过导入插件转换。</summary>
public sealed class CurfewConfigStore(string savePath)
{
    private readonly object gate = new();
    private CurfewSnapshot current = Snapshot(CurfewConfig.Empty);
    public string FilePath { get; } = Path.Combine(savePath, "TSWeb", "Curfew", "config.json");
    public CurfewSnapshot Current => Volatile.Read(ref current);
    private static CurfewSnapshot Snapshot(CurfewConfig config) => new(config,
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(config)))).ToLowerInvariant());
    public void Load()
    {
        lock (gate)
        {
            if (File.Exists(FilePath)) { Volatile.Write(ref current, Snapshot(CurfewConfig.Parse(File.ReadAllText(FilePath)))); return; }
            Persist(CurfewConfig.Empty);
        }
    }
    public CurfewSnapshot Save(string json, string expectedRevision)
    {
        var next = CurfewConfig.Parse(json);
        lock (gate)
        {
            // 手工编辑与 /reload 也参与冲突检查，禁止悄悄覆盖其他管理员的修改。
            if (File.Exists(FilePath)) Volatile.Write(ref current, Snapshot(CurfewConfig.Parse(File.ReadAllText(FilePath))));
            if (!string.Equals(expectedRevision, Current.Revision, StringComparison.Ordinal))
                throw new CurfewException(409, "配置已被修改，请重新读取后再保存；当前草稿仍保留");
            Persist(next); return Current;
        }
    }
    private void Persist(CurfewConfig config)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
        var temporary = FilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write))
            {
                var bytes = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(config, Formatting.Indented));
                stream.Write(bytes); stream.Flush(true);
            }
            File.Move(temporary, FilePath, true);
            Volatile.Write(ref current, Snapshot(config));
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}
