using System.Diagnostics;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Newtonsoft.Json;
using Terraria;
using Terraria.Net.Sockets;
using TShockAPI;

namespace AntiAngel;

public sealed class AntiAngelConfig
{
    [JsonProperty("enabled")] public bool Enabled { get; set; } = true;
    [JsonProperty("kick")] public bool Kick { get; set; } = true;
    [JsonProperty("kickText")] public string KickText { get; set; } = "检测到 TerraAngel 隐藏存在感指纹，已被踢出";
    [JsonProperty("broadcast")] public bool Broadcast { get; set; } = true;
}

internal sealed class Detector : IDisposable
{
    internal AntiAngelConfig Config { get; private set; } = new();
    private string ConfigPath => Path.Combine(TShock.SavePath, "antiangel", "config.json");
    private Hook? _hook;
    private volatile bool _active;
    private readonly object _sync = new();
    private readonly Dictionary<int, (ISocket Socket, long At)> _reported = new();
    private delegate void OrigGetData2(MessageBuffer self, int start, int length);
    private delegate void GetData2(OrigGetData2 orig, MessageBuffer self, int start, int length);
    private delegate void OrigGetData3(MessageBuffer self, int start, int length, out int messageType);
    private delegate void GetData3(OrigGetData3 orig, MessageBuffer self, int start, int length, out int messageType);

    internal void Initialize()
    {
        if (_active) return;
        if (!LoadConfig()) throw new InvalidOperationException("antiangel 配置读取失败，已取消加载");
        var flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        var method3 = typeof(MessageBuffer).GetMethod("GetData", flags, null,
            new[] { typeof(int), typeof(int), typeof(int).MakeByRefType() }, null);
        var method2 = typeof(MessageBuffer).GetMethod("GetData", flags, null,
            new[] { typeof(int), typeof(int) }, null);
        // Installation failures propagate to the host; never advertise an inactive detector as ready.
        if (method3 != null) _hook = new Hook(method3, new GetData3(OnGetData3));
        else if (method2 != null) _hook = new Hook(method2, new GetData2(OnGetData2));
        else throw new MissingMethodException("MessageBuffer.GetData");
        _active = true;
        TShock.Log.ConsoleInfo("[antiangel] 检测已启用；仅识别已知隐藏存在感指纹");
    }

    private void OnGetData2(OrigGetData2 orig, MessageBuffer self, int start, int length)
    {
        if (!TryCheck(self, start, length)) orig(self, start, length);
    }

    private void OnGetData3(OrigGetData3 orig, MessageBuffer self, int start, int length, out int messageType)
    {
        if (TryCheck(self, start, length)) { messageType = 13; return; }
        orig(self, start, length, out messageType);
    }

    private bool TryCheck(MessageBuffer self, int start, int length)
    {
        try { return Check(self, start, length); }
        catch { return false; } // Detection failures must preserve the normal receive pipeline.
    }

    // true only when a confirmed fingerprint was handled by a successful kick.
    internal bool Check(MessageBuffer self, int start, int length)
    {
        if (!_active || !Config.Enabled || Main.netMode != 2 || self == null ||
            (uint)self.whoAmI >= 255 || (uint)self.whoAmI >= Netplay.Clients.Length ||
            (uint)self.whoAmI >= TShock.Players.Length ||
            !PacketFingerprint.HasHiddenPresence(self.readBuffer, start, length, self.whoAmI)) return false;
        int slot = self.whoAmI;
        var client = Netplay.Clients[slot];
        var player = TShock.Players[slot];
        var socket = client?.Socket;
        if (client == null || socket == null || client.State < 10 || client.PendingTermination ||
            player == null || !player.Active) return false;
        try { if (!socket.IsConnected()) return false; }
        catch { return false; }
        long now = Stopwatch.GetTimestamp();
        lock (_sync)
        {
            if (!_active) return false;
            if (_reported.TryGetValue(slot, out var last) && ReferenceEquals(last.Socket, socket) &&
                Stopwatch.GetElapsedTime(last.At, now).TotalSeconds < 5) return false;
            _reported[slot] = (socket, now);
        }
        var config = Config;
        string text = $"[antiangel] 玩家 {player.Name} 命中 TerraAngel 隐藏存在感指纹";
        TShock.Log.ConsoleWarn(text);
        if (config.Broadcast) TShock.Utils.Broadcast(text, Microsoft.Xna.Framework.Color.Red);
        if (!config.Kick) return false;
        try { return player.Kick(config.KickText, true); }
        catch (Exception ex) { TShock.Log.ConsoleError($"[antiangel] 踢出失败: {ex.Message}"); return false; }
    }

    internal bool LoadConfig()
    {
        try
        {
            if (!File.Exists(ConfigPath)) return SaveConfig();
            var next = JsonConvert.DeserializeObject<AntiAngelConfig>(File.ReadAllText(ConfigPath))
                       ?? throw new InvalidDataException("配置不能为 null");
            if (string.IsNullOrWhiteSpace(next.KickText)) throw new InvalidDataException("kickText 不能为空");
            Config = next;
            return true;
        }
        catch (Exception ex) { TShock.Log.ConsoleError($"[antiangel] 读取配置失败，保留当前配置: {ex.Message}"); return false; }
    }

    internal bool SaveConfig()
    {
        string? temp = null;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
            temp = ConfigPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(temp, JsonConvert.SerializeObject(Config, Formatting.Indented));
            File.Move(temp, ConfigPath, true);
            return true;
        }
        catch (Exception ex) { TShock.Log.ConsoleError($"[antiangel] 保存配置失败: {ex.Message}"); return false; }
        finally { if (temp != null && File.Exists(temp)) File.Delete(temp); }
    }

    public void Dispose()
    {
        lock (_sync) { _active = false; _reported.Clear(); }
        _hook?.Dispose();
        _hook = null;
    }
}
