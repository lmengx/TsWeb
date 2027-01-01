using System.Collections;
using System.Reflection;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;
using TsWebBossLimit;

var checks = 0;
void Check(bool condition, string label)
{
    if (!condition) throw new Exception(label);
    checks++;
    Console.WriteLine("PASS " + label);
}
void Call(string method, params object?[] args) => typeof(BossGhostMode)
    .GetMethod(method, BindingFlags.NonPublic | BindingFlags.Static)!.Invoke(null, args);
IDictionary Records() => (IDictionary)typeof(BossGhostMode)
    .GetField("Ghosts", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
IDictionary Revivals() => (IDictionary)typeof(BossGhostMode)
    .GetField("PendingRevivals", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
object Record(string name = "tester") => Records()[name]!;
DateTime Expiry() => (DateTime)Record().GetType().GetField("ExpiresAtUtc")!.GetValue(Record())!;
void Expire() => Record().GetType().GetField("ExpiresAtUtc")!.SetValue(Record(), DateTime.UtcNow.AddSeconds(-1));
void Tick()
{
    for (var i = 0; i < 6; i++) Call("OnGameUpdate", EventArgs.Empty);
}
TSPlayer NewPlayer(string name = "tester", int index = 0)
{
    var p = new TSPlayer { Name = name, Index = index };
    TShock.Players[index] = p;
    return p;
}
bool Die(TSPlayer p)
{
    var e = new GetDataHandlers.KillMeEventArgs { Player = p };
    Call("OnKillMe", null, e);
    return e.Handled;
}
bool Spawn(TSPlayer p)
{
    var e = new GetDataHandlers.SpawnEventArgs { Player = p, PlayerId = (byte)p.Index };
    Call("OnPlayerSpawn", null, e);
    return e.Handled;
}
bool Hurt(TSPlayer sender, TSPlayer target)
{
    var e = new GetDataHandlers.PlayerDamageEventArgs { Player = sender, ID = (byte)target.Index };
    Call("OnPlayerDamage", null, e);
    return e.Handled;
}
bool HP(TSPlayer p, short hp)
{
    var e = new GetDataHandlers.PlayerHPEventArgs { Player = p, PlayerId = (byte)p.Index, Current = hp };
    Call("OnPlayerHP", null, e);
    if (!e.Handled) { p.TPlayer.statLife = hp; p.TPlayer.dead = hp <= 0; } // 原版 16 包的效果
    return e.Handled;
}
bool Update(TSPlayer p, bool ghost)
{
    var e = new GetDataHandlers.PlayerUpdateEventArgs { Player = p, MiscData1 = new() { IsGhosted = ghost } };
    Call("OnPlayerUpdate", null, e);
    if (!e.Handled) p.TPlayer.ghost = ghost; // 原版 13 包直接采用客户端 ghost 位
    return e.Handled;
}

BossGhostMode.Initialize(new TerrariaPlugin());
var p = NewPlayer();
Check(!Die(p), "首次正常死亡放行，保留原版死亡消息与掉落");
var expiry = Expiry();
Check(!p.TPlayer.ghost && !p.Dead && p.RespawnTimer == 0, "死亡回调只登记，保留框架的死亡结算");
p.Dead = true; p.RespawnTimer = 30; // 模拟 KillMe 回调后框架覆盖计时器
Tick();
Check(p.TPlayer.ghost && p.Dead && p.RespawnTimer == 86400, "游戏更新在死亡结算之后接管复活时钟");
p.RespawnTimer = 30;
Tick();
Check(p.RespawnTimer == 86400, "已处于幽灵态时也会修正被外部覆盖的计时器");
Check(Die(p), "幽灵倒计时内的重复死亡包被拦截，不再结算或广播死亡");
Check(Expiry() == expiry, "重复死亡包不重置绝对到期时间");

var rejoin = NewPlayer();
rejoin.State = 3;
rejoin.FinishedHandshake = true; // TShock 回调前已设置该标志，但还没推进连接状态
Check(!Spawn(rejoin), "重进首次出生包放行，允许 State 3 到 10");
Tick();
Check(!rejoin.Dead && !rejoin.TPlayer.ghost && rejoin.RespawnTimer == 0, "握手期间不提前设置死亡或压制计时器");
Check(!Update(rejoin, false) && !HP(rejoin, 100), "握手期间仍放行初始状态与角色生命包");
rejoin.State = 10;
Check(Hurt(rejoin, rejoin), "新连接刚完成握手、尚未周期对账时已阻断受伤包");
Tick();
Check(rejoin.TPlayer.ghost && rejoin.Dead && Expiry() == expiry, "握手完成后新连接恢复幽灵，剩余时间不重置");
Check(Spawn(rejoin), "已进服后的提前复活请求被拦截");
Check(rejoin.TPlayer.statLife == 0 && rejoin.TPlayer.dead, "重进幽灵同步零生命值，避免客户端仍判为活人");
Check(Update(rejoin, false) && rejoin.TPlayer.ghost, "拒绝重进后滞留的普通状态包，防止 ghost 被覆盖");
Check(!Update(rejoin, true), "正常幽灵移动包放行");
Check(HP(rejoin, 200) && rejoin.TPlayer.statLife == 0 && rejoin.TPlayer.dead, "拒绝正生命包，防止 dead 被覆盖");
var other = NewPlayer("other", 1);
Check(Hurt(other, rejoin), "按受伤者 ID 拦截其他玩家对幽灵的 PvP 伤害");
Check(Hurt(rejoin, other), "拦截幽灵向正常玩家发起的伤害");
Check(!Hurt(other, other) && !Update(other, false) && !HP(other, 100), "正常玩家的受伤、状态、生命包不受影响");
Check(Die(rejoin) && Expiry() == expiry, "重进幽灵再次死亡包被拦截且不重置倒计时");

TSPlayer.Packets.Clear();
Expire();
Check(Hurt(other, rejoin) && Die(rejoin), "到期但尚未执行正式复活时仍拦截受伤和重复死亡");
TSPlayer.Packets.Clear();
Tick();
Check(!rejoin.TPlayer.ghost && !rejoin.TPlayer.dead && !rejoin.Dead && rejoin.RespawnTimer == 0, "到期完整还原服务端死亡状态");
Check(rejoin.TPlayer.SpawnCalls == 1 && rejoin.TPlayer.headPosition == 0 && rejoin.TPlayer.bodyPosition == 0 && rejoin.TPlayer.legPosition == 0, "到期执行原版 Spawn，清除死亡肢体偏移");
Check(TSPlayer.Packets.Select(x => x.Type).SequenceEqual(new[] { PacketTypes.PlayerSpawn, PacketTypes.PlayerUpdate, PacketTypes.PlayerHp, PacketTypes.PlayerMana, PacketTypes.PlayerBuff }), "广播正式复活包后同步幽灵标志、生命、魔力、增益");
Check(TSPlayer.Packets[0].Context == (int)PlayerSpawnContext.ReviveFromDeath && rejoin.TPlayer.statLife == 400 && rejoin.TPlayer.statMana == 200, "正式复活上下文正确并恢复满血满蓝");
Check(Records().Count == 0, "复活后移除倒计时记录");
Check(!Update(rejoin, false) && Revivals().Count == 1, "出生确认前的旧普通包不能提前结束复活过渡");
Check(!Hurt(other, rejoin) && !HP(rejoin, 350), "等待复活确认期间仍按正常规则处理伤害与生命同步");
TSPlayer.Packets.Clear();
Check(Update(rejoin, true) && !rejoin.TPlayer.ghost && !rejoin.TPlayer.dead, "复活后拦截晚到的幽灵包，保持存活状态");
Check(rejoin.TPlayer.SpawnCalls == 1 && rejoin.TPlayer.statLife == 350 &&
    TSPlayer.Packets.Count == 1 && TSPlayer.Packets[0].Type == PacketTypes.PlayerUpdate,
    "晚到包只触发状态修正，不重复出生或回满生命");
Check(!Spawn(rejoin), "复活响应出生包正常放行");
Check(Update(rejoin, true) && !rejoin.TPlayer.ghost, "出生确认后仍拦截尚未完成状态同步的幽灵包");
Check(!Hurt(other, rejoin) && !Update(rejoin, false) && !HP(rejoin, 350), "正式复活后恢复正常受伤与生命同步");
Check(Revivals().Count == 0, "出生确认后的正常状态包结束复活过渡");

Die(rejoin); Tick();
var joiningAtExpiry = NewPlayer(); joiningAtExpiry.State = 3;
Expire(); Tick();
Check(Records().Count == 1 && joiningAtExpiry.TPlayer.SpawnCalls == 0, "握手时到期仍等待首次出生完成");
joiningAtExpiry.State = 10; Tick();
Check(Records().Count == 0 && joiningAtExpiry.TPlayer.SpawnCalls == 1, "握手完成后处理已到期记录");

Die(joiningAtExpiry); Tick();
joiningAtExpiry.TPlayer.buffType[0] = BuffID.Webbed;
joiningAtExpiry.TPlayer.buffType[1] = BuffID.Stoned;
joiningAtExpiry.TPlayer.buffType[2] = 99;
Check(BossGhostMode.ReleasePlayer("tester") && joiningAtExpiry.TPlayer.SpawnCalls == 2 && !joiningAtExpiry.TPlayer.dead, "管理员解除也执行正式复活");
Check(joiningAtExpiry.TPlayer.buffType.SequenceEqual(new[] { 0, 0, 99, 0 }), "只清织网石化，保留其他增益");
Check(Update(joiningAtExpiry, true) && !joiningAtExpiry.TPlayer.ghost, "管理员解除后同样拦截晚到的幽灵包");
Die(joiningAtExpiry);
Check(Revivals().Count == 0 && Records().Count == 1, "复活过渡中发生新死亡时清除旧过渡并建立新倒计时");
Tick(); BossGhostMode.ClearAll();
Check(Update(joiningAtExpiry, true) && !joiningAtExpiry.TPlayer.ghost, "关闭功能释放玩家后仍完成复活状态同步");
Check(Records().Count == 0 && !joiningAtExpiry.TPlayer.ghost && joiningAtExpiry.TPlayer.SpawnCalls == 3, "关闭功能通过完整复活流程释放玩家");
Die(joiningAtExpiry); Tick(); BossGhostMode.Dispose();
Check(Records().Count == 0 && joiningAtExpiry.RespawnTimer == 0 && joiningAtExpiry.TPlayer.SpawnCalls == 4, "热卸载不会遗留幽灵或超长复活计时器");
Check(Revivals().Count == 0, "卸载清理复活过渡记录");

BossGhostMode.Initialize(new TerrariaPlugin());
Die(joiningAtExpiry); Tick(); Expire(); TShock.Players[0] = null; Tick();
Check(Records().Count == 0, "离线到期记录被清理");
Die(NewPlayer()); Tick(); TShock.Players[0] = null;
Check(BossGhostMode.ReleasePlayer("tester") && Records().Count == 0, "离线管理员解除只清记录");
var oldConnection = NewPlayer();
Die(oldConnection); Tick(); BossGhostMode.ReleasePlayer("tester");
var newConnection = NewPlayer();
Check(!Update(newConnection, true), "同名重进和槽位重用不会继承上一连接的复活过渡");
Tick();
Check(Revivals().Count == 0, "周期更新清理已替换连接的复活过渡记录");
Update(newConnection, false);
Die(newConnection); Tick(); BossGhostMode.ReleasePlayer("tester");
newConnection.ConnectionAlive = false; Tick();
Check(Revivals().Count == 0, "断线后清理未确认的复活过渡记录");
var normalDeath = NewPlayer();
Die(normalDeath); Tick(); BossGhostMode.ReleasePlayer("tester");
BossConfigManager.Config.QuitLimitEnabled = false;
Check(!Die(normalDeath) && Revivals().Count == 0 && Records().Count == 0,
    "不再触发幽灵模式的正常死亡也会清理上一次复活过渡");
BossGhostMode.Dispose();
BossConfigManager.Config.QuitLimitEnabled = true;
BossGhostMode.Initialize(new TerrariaPlugin());
var hard = NewPlayer(); hard.Difficulty = 2; hard.TPlayer.difficulty = 2;
Check(!Die(hard) && Records().Count == 0, "原版硬核死亡不会登记临时幽灵");
hard.TPlayer.dead = true; hard.Dead = true; hard.TPlayer.ghost = true;
Tick(); BossGhostMode.ClearAll();
Check(hard.TPlayer.ghost && hard.TPlayer.SpawnCalls == 0 && !BossGhostMode.ReleasePlayer("tester"), "清理与管理员解除不会复活硬核幽灵");
var converted = NewPlayer(); Die(converted); Tick();
converted.Difficulty = 2; converted.TPlayer.difficulty = 2;
Expire(); Tick();
Check(converted.TPlayer.ghost && converted.TPlayer.SpawnCalls == 0 && Records().Count == 0, "切为硬核后旧倒计时只清记录不复活");
BossGhostMode.Dispose();
Check(converted.TPlayer.ghost && converted.TPlayer.SpawnCalls == 0, "Boss 插件卸载不会复活硬核幽灵");
Console.WriteLine($"通过 {checks} 项幽灵模式回归检查（框架替身，未模拟真实客户端渲染）。");
