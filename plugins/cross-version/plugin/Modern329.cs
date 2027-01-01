// Adapted from TsWeb/plugin-son/Compat146/Main.cs; admission delegated to CrossVersion.
using System.Buffers.Binary;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.ID;
using Terraria.Localization;
using TerrariaApi.Server;
using TShockAPI;

namespace Compat146;


internal sealed class Compat146Plugin : TerrariaPlugin
{
    public override string Name => "Compat146";
    public override string Author => "TSWeb";
    public override string Description => "1.4.6(329) 客户端进入 1.4.5.8(326) 服务端，原生 326 不翻译";
    public override Version Version => new(1, 0, 0);

    private readonly ConnectionProfiles _profiles = new();
    private readonly long[] _lastWarnings = new long[255];
    private Hook? _receiveHook, _sendHook, _rawHook;
    private Action<byte[], int>? _sendPacket;
    private volatile bool _initialized;
    private static Compat146Plugin? _active;

    [ThreadStatic] private static bool _hasIncomingAnimation;
    [ThreadStatic] private static int _incomingPlayer;
    [ThreadStatic] private static short _incomingAnimationMaximum;

    private delegate void OrigGetData(MessageBuffer self, int start, int length, out int messageType);
    private delegate void OrigSendPacket(byte[] data, int remoteClient);
    private delegate void OrigSendRaw(TSPlayer self, byte[] data);

    public Compat146Plugin(Main game) : base(game) { }

    public override void Initialize()
    {
        if (_initialized) return;
        int release = (int)(typeof(Main).GetField("curRelease", BindingFlags.Public | BindingFlags.Static)?.GetRawConstantValue()
            ?? throw new MissingFieldException("Main.curRelease"));
        if (release != 326)
            throw new InvalidOperationException($"Compat146 只支持协议 326 的 1.4.5.8 服务端，当前为 {release}。");
        if (Interlocked.CompareExchange(ref _active, this, null) != null)
            throw new InvalidOperationException("Compat146 已经加载，不能重复安装。");
        try
        {
            const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
            MethodInfo send = typeof(NetMessage).GetMethod("SendPacket", flags, null, [typeof(byte[]), typeof(int)], null)
                ?? throw new MissingMethodException("NetMessage.SendPacket");
            MethodInfo receive = typeof(MessageBuffer).GetMethod("GetData", BindingFlags.Public | BindingFlags.Instance,
                null, [typeof(int), typeof(int), typeof(int).MakeByRefType()], null)
                ?? throw new MissingMethodException("MessageBuffer.GetData");
            MethodInfo raw = typeof(TSPlayer).GetMethod("SendRawData", [typeof(byte[])])
                ?? throw new MissingMethodException("TSPlayer.SendRawData");
            _sendHook = new Hook(send, new Action<OrigSendPacket, byte[], int>(OnSendPacket));
            _rawHook = new Hook(raw, new Action<OrigSendRaw, TSPlayer, byte[]>(OnSendRaw));
            _sendPacket = send.CreateDelegate<Action<byte[], int>>();
            _receiveHook = new Hook(receive, new GetDataDetour(OnGetData));
            ServerApi.Hooks.ServerLeave.Register(this, OnLeave);
            _initialized = true;
            TShock.Log.ConsoleInfo("[Compat146] 329 转换器已就绪；是否放行由跨版本联机的兼容包与准入规则决定。");
        }
        catch
        {
            ReleaseHooks();
            Interlocked.CompareExchange(ref _active, null, this);
            throw;
        }
    }

    private delegate void GetDataDetour(OrigGetData orig, MessageBuffer self, int start, int length, out int messageType);

    private void OnGetData(OrigGetData orig, MessageBuffer self, int start, int length, out int messageType)
    {
        if (!_initialized || Main.netMode != 2 || (uint)self.whoAmI >= 255)
        {
            orig(self, start, length, out messageType);
            return;
        }
        int player = self.whoAmI;
        messageType = 0;
        if (start < 0 || length < 1 || self.readBuffer == null || start > self.readBuffer.Length - length)
        {
            Reject(player, "网络消息长度无效。");
            return;
        }
        ReadOnlySpan<byte> message = self.readBuffer.AsSpan(start, length);
        byte type = (byte)(messageType = message[0]);
        var client = Netplay.Clients[player];
        if (client?.Socket == null) return;

        if (type == 1 && client.State == 0)
        {
            _profiles.Clear(player);
            string? version = ProtocolCodec.ReadHello(message);
            if (version is not (ProtocolCodec.ServerVersion or ProtocolCodec.ClientVersion))
            {
                orig(self, start, length, out messageType); // Admission is owned by the outer CrossVersion gate.
                return;
            }
            bool compatible = version == ProtocolCodec.ClientVersion;
            _profiles.Set(player, client.Socket, compatible);
            if (compatible)
            {
                // 临时改写且在 finally 恢复，包头、后续粘包及接收缓冲区长度都不改变。
                self.readBuffer[start + 12] = (byte)'6';
                try
                {
                    SendServerInfo(player);
                    orig(self, start, length, out messageType);
                }
                finally { self.readBuffer[start + 12] = (byte)'9'; }
                TShock.Log.ConsoleInfo($"[Compat146] 客户端 #{player}：329 -> 326。");
                return;
            }
        }

        if (!IsCompatible(player))
        {
            orig(self, start, length, out messageType);
            return;
        }
        switch (type)
        {
            case 41:
                if (!ProtocolCodec.TryReadAnimation(message, out short maximum))
                {
                    Reject(player, "持物动画数据无效。");
                    return;
                }
                bool previous = _hasIncomingAnimation;
                int previousPlayer = _incomingPlayer;
                short previousMaximum = _incomingAnimationMaximum;
                _hasIncomingAnimation = true;
                _incomingPlayer = player;
                _incomingAnimationMaximum = maximum;
                try
                {
                    // 原 326 解析器与 TShock 仍处理这条消息，只隐藏新添的两个尾字节。
                    orig(self, start, length - 2, out messageType);
                }
                finally
                {
                    _hasIncomingAnimation = previous;
                    _incomingPlayer = previousPlayer;
                    _incomingAnimationMaximum = previousMaximum;
                }
                return;
            case 27:
                if (!ProtocolCodec.TryReadProjectile(message, out short projectileType, out int key))
                {
                    Reject(player, "弹幕数据不完整。");
                    return;
                }
                if (projectileType == 1136 && (key & 255) == player && ((key >> 8) & 1023) < 1000)
                {
                    _sendPacket!(ProtocolCodec.CancelProjectile(message), player);
                    Warn(player, "已取消旧引擎不支持的 TrapBomb(1136)，其他弹幕正常经过原校验。");
                    return;
                }
                if (projectileType < 0 || projectileType >= ProjectileID.Count)
                {
                    Reject(player, "服务端不支持此弹幕类型。");
                    return;
                }
                break;
            case 163:
                if (message.Length != 1) Reject(player, "服务器信息请求无效。");
                else if (client.State > 0) SendServerInfo(player);
                return;
            case 164:
                // 平台身份仅作线格式兼容，不赋予任何游戏账号、房主或管理权限。
                if (!ProtocolCodec.IsPlatformInfo(message, player)) Reject(player, "平台信息无效。");
                return;
            case 165:
                if (!ProtocolCodec.IsAcknowledgement(message)) Reject(player, "确认消息无效。");
                return;
            case > 165:
                Reject(player, "不支持的网络消息。");
                return;
        }
        orig(self, start, length, out messageType);
    }

    private void OnSendPacket(OrigSendPacket orig, byte[] data, int remoteClient)
    {
        if (!_initialized || !IsCompatible(remoteClient) || data.Length < 3 || data[2] is not (41 or 88 or 91))
        {
            orig(data, remoteClient);
            return;
        }
        try
        {
            int length = BinaryPrimitives.ReadUInt16LittleEndian(data);
            if (length < 3 || length > data.Length) throw new InvalidDataException("出站帧长度无效。");
            short maximum = data[2] == 41 && length > 3 ? AnimationMaximum(data[3]) : (short)0;
            byte[] translated = ProtocolCodec.TranslateOutbound(data.AsSpan(0, length), maximum, ProjectileKey);
            orig(translated, remoteClient);
        }
        catch (MissingEmoteAnchorException) { }
        catch (InvalidDataException error) { Warn(remoteClient, $"已阻止格式错误的出站消息：{error.Message}"); }
    }

    private void OnSendRaw(OrigSendRaw orig, TSPlayer self, byte[] data)
    {
        if (!_initialized || !IsCompatible(self.Index))
        {
            orig(self, data);
            return;
        }
        try
        {
            byte[]? translated = ProtocolCodec.TranslateBatch(data, AnimationMaximum, ProjectileKey);
            if (translated == null) orig(self, data);
            else if (translated.Length != 0) orig(self, translated);
        }
        catch (InvalidDataException error) { Warn(self.Index, $"已阻止格式错误的原始发包：{error.Message}"); }
    }

    private bool IsCompatible(int player) => (uint)player < 255 &&
        _profiles.IsCompatible(player, Netplay.Clients[player]?.Socket);

    private static short AnimationMaximum(byte player)
    {
        if (_hasIncomingAnimation && _incomingPlayer == player) return _incomingAnimationMaximum;
        if (player >= 255 || Main.player[player] is not { } character) return 0;
        return (short)Math.Clamp(Math.Max(character.itemAnimationMax, character.itemAnimation), 0, short.MaxValue);
    }

    private static int? ProjectileKey(ushort index) => index < Main.projectile.Length &&
        Main.projectile[index] is { active: true } projectile ? (int)projectile.key : null;

    private void SendServerInfo(int player)
    {
        int count = Main.player.Count(character => character != null && character.active);
        _sendPacket!(ProtocolCodec.ServerInfo(Netplay.ListenPort, Main.worldName ?? string.Empty, "TShock",
            Main.maxTilesX, WorldGen.crimson, Main.GameMode, TShock.Config.Settings.MaxSlots, count), player);
    }

    private static void Reject(int player, string reason) => NetMessage.BootPlayer(player, NetworkText.FromLiteral(reason));

    private void Warn(int player, string reason)
    {
        if ((uint)player >= _lastWarnings.Length) return;
        long now = Environment.TickCount64;
        long previous = Volatile.Read(ref _lastWarnings[player]);
        if ((previous != 0 && now - previous < 10_000) ||
            Interlocked.CompareExchange(ref _lastWarnings[player], now, previous) != previous) return;
        TShock.Log.ConsoleWarn($"[Compat146] 客户端 #{player}：{reason}");
    }

    private void OnLeave(LeaveEventArgs args)
    {
        _profiles.Clear(args.Who);
        if ((uint)args.Who < _lastWarnings.Length) Volatile.Write(ref _lastWarnings[args.Who], 0);
    }

    private void ReleaseHooks()
    {
        Hook?[] hooks = [_receiveHook, _rawHook, _sendHook];
        _receiveHook = _rawHook = _sendHook = null;
        _sendPacket = null;
        foreach (Hook? hook in hooks)
        {
            try { hook?.Dispose(); }
            catch (Exception error) { TShock.Log.ConsoleError($"[Compat146] 钩子释放失败：{error.Message}"); }
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && ReferenceEquals(_active, this))
        {
            // 329 连接卸载后不能继续收 326 格式；只断开这些连接，原生玩家不受影响。
            for (int player = 0; player < 255; player++)
                if (IsCompatible(player)) Reject(player, "跨版本插件正在重载，请重新连接服务器。");
            _initialized = false;
            ServerApi.Hooks.ServerLeave.Deregister(this, OnLeave);
            ReleaseHooks();
            _profiles.ClearAll();
            Interlocked.CompareExchange(ref _active, null, this);
            TShock.Log.ConsoleInfo("[Compat146] 已卸载。");
        }
        base.Dispose(disposing);
    }
}
