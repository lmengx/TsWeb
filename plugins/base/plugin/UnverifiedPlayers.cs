using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TsWeb.Login;

namespace TsWebBase
{
    /// <summary>Read live sessions directly: the native player list has no login flag.</summary>
    public static class UnverifiedPlayers
    {
        private sealed class SessionTag { internal readonly string Id = Guid.NewGuid().ToString("N"); }
        private static readonly ConditionalWeakTable<TSPlayer, SessionTag> Sessions = new();
        private static string Identity(TSPlayer player) => Sessions.GetValue(player, _ => new()).Id;
        private static Dictionary<string, object?> Policy(TSPlayer player)
        {
            var owner = TsWeb.Identity.DimensionAccountDirectory.Managed || LoginProviders.ResolveOwner("dimensions", player.Name) != 0 ? "dimensions"
                : LoginProviders.Resolve(player.Name) != 0 ? "qq-bind" : "native";
            var policy = owner == "native" ? SessionPolicies.Read("registration", player.Index) : owner == "dimensions" ? SessionPolicies.Read("dimensions", player.Index) : null;
            if (owner == "native" && policy != null) owner = "registration";
            if (owner == "native" && ServerApi.Plugins.Any(p => p.Plugin.GetType().FullName == "TsWebRegistration.RegistrationPlugin")) owner = "unknown";
            return new() {
                ["owner"] = owner, ["ssc"] = Main.ServerSideCharacter, ["requireLogin"] = TShock.Config.Settings.RequireLogin,
                ["mode"] = policy?.GetValueOrDefault("mode") ?? "", ["location"] = policy?.GetValueOrDefault("location") ?? (owner == "dimensions" ? "target" : "game"),
                ["method"] = policy?.GetValueOrDefault("method") ?? "unknown", ["stage"] = policy?.GetValueOrDefault("stage") ?? "pending",
                ["available"] = owner == "qq-bind" ? LoginProviders.Resolve(player.Name) == 1 : owner != "unknown" && policy?.GetValueOrDefault("available") != "0",
                ["providerSessionId"] = policy?.GetValueOrDefault("sessionId") ?? "", ["challenge"] = policy?.GetValueOrDefault("challenge") == "1",
                ["adminAllowed"] = policy?.GetValueOrDefault("adminAllowed") == "1" || SessionLogin.IsAllowed(player)
            };
        }
        private static object[] Operations(TSPlayer player, Dictionary<string, object?> policy, bool? hasAccount)
        {
            var chat = player.State >= 10 && !player.RequiresPassword;
            return new object[] {
                new { id = "message", label = "发送提示", enabled = chat, reason = chat ? "" : "玩家尚未进入可接收聊天的阶段，请使用密码框验证或断开提示", effect = "只向当前连接发送提示，不代表验证成功" },
                new { id = "challenge", label = "重新发起验证", enabled = (bool)policy["available"]! && (string?)policy["owner"] == "registration" && (bool)policy["challenge"]! && hasAccount == true,
                    reason = "仅注册插件的进服密码验证阶段可重发；主城或中心账号应由其认证来源处理", effect = "重新显示密码框，仍需玩家提供正确密码" },
                new { id = "login", label = "立即登录", enabled = (bool)policy["available"]! && !(bool)policy["adminAllowed"]! && hasAccount == true && (string?)policy["owner"] is "native" or "registration", reason = (bool)policy["adminAllowed"]! ? "当前连接已一次性放行，等待玩家任意输入一次密码" : hasAccount == false ? "账号不存在，需先按注册策略创建账号" : "此连接不由可用的本服账号验证器管理，请检查认证来源",
                    effect = player.RequiresPassword || player.State < 3 ? "为当前连接一次性放行，接下来任意输入一次密码即可继续；不改密码、不信任新设备" : "管理员直接登录此账号并载入其服务端角色，仅影响当前连接" },
                new { id = "kick", label = "踢出当前连接", enabled = true, reason = "", effect = "只结束此连接，玩家仍可重新连接" },
                new { id = "ban", label = "封禁当前连接标识", enabled = !string.IsNullOrEmpty(player.IP) || !string.IsNullOrEmpty(player.UUID), reason = "必须有当前连接 IP 或 UUID",
                    effect = "仅封禁明确选择的 IP 或 UUID；绝不封禁同名账号，共享 IP 可能影响其他玩家" }
            };
        }
        public static object List(RestRequestArgs args)
        {
            try
            {
                var players = new List<object>();
                foreach (var player in TShock.Players)
                {
                    // Active only becomes true after spawning; pending connections must remain visible.
                    if (player == null || !player.ConnectionAlive || player.IsLoggedIn || string.IsNullOrWhiteSpace(player.Name)) continue;
                    var policy = Policy(player);
                    var owner = (string?)policy["owner"];
                    var local = owner is "native" or "registration";
                    var account = local ? UserAccountHelper.FindUserAccountByName(player.Name, throwOnError: true) : null;
                    bool? hasAccount = local ? account != null : null;
                    players.Add(new
                    {
                        source = "game", sessionId = Identity(player), scope = "当前游戏服连接",
                        index = player.Index,
                        nickname = player.Name,
                        ip = player.IP,
                        uuid = player.UUID,
                        hasAccount,
                        accountName = account?.Name,
                        isLoggedIn = false,
                        authentication = policy,
                        operations = Operations(player, policy, hasAccount),
                        requiresPassword = player.RequiresPassword,
                        sscRestricted = player.IsDisabledForSSC,
                        state = player.State,
                        stateText = player.State switch
                        {
                            -1 => "等待服务器密码",
                            0 => "正在连接",
                            1 => "正在分配位置",
                            2 => "正在接收角色信息",
                            3 => "正在请求世界数据",
                            4 => "正在接收世界数据",
                            5 => "正在完成世界加载",
                            6 => "正在请求地图区块",
                            10 => "已进入世界",
                            _ => "连接中"
                        },
                        group = player.Group?.Name
                    });
                }
                return new RestObject { ["status"] = "200", ["players"] = players };
            }
            catch (Exception error)
            {
                TShock.Log.ConsoleError($"[Base] 未登录玩家查询失败：{error}");
                return new RestObject { ["status"] = "500", ["error"] = "未登录玩家查询失败" };
            }
        }

        public static object Action(RestRequestArgs args)
        {
            try
            {
                if (!int.TryParse(BasePlugin.Param(args, "index"), out var index) || index < 0 || index >= TShock.Players.Length) return new RestObject("400") { ["error"] = "会话槽位无效" };
                var player = TShock.Players[index];
                if (player == null || !player.ConnectionAlive || player.IsLoggedIn || Identity(player) != BasePlugin.Param(args, "sessionId")) return new RestObject("409") { ["error"] = "玩家已登录、离开或连接已替换，请刷新后重试" };
                var action = BasePlugin.Param(args, "action");
                var text = BasePlugin.Param(args, "message") ?? "";
                var actor = BasePlugin.Param(args, "operator") ?? "面板管理员";
                if (actor.Length > 64) actor = actor[..64];
                if (action is "message" or "kick" or "ban")
                    if (string.IsNullOrWhiteSpace(text) || text.Length > 300 || text.Any(c => char.IsControl(c) && c is not ('\n' or '\r' or '\t'))) return new RestObject("400") { ["error"] = "请输入 1–300 字的提示或原因" };
                switch (action)
                {
                    case "login":
                        if ((string?)Policy(player)["owner"] is not ("native" or "registration")) return new RestObject("409") { ["error"] = "该会话不由本服账号验证器管理" };
                        var result = SessionLogin.Allow(player);
                        TShock.Log.ConsoleInfo($"[Base] 管理员 {actor} 为槽位 {index} 执行一次性立即登录");
                        return result;
                    case "message":
                        if (player.State < 10 || player.RequiresPassword) return new RestObject("409") { ["error"] = "当前阶段无法显示游戏聊天提示" };
                        player.SendInfoMessage(text); break;
                    case "challenge":
                        if ((string?)Policy(player)["owner"] != "registration") return new RestObject("409") { ["error"] = "该会话由其他认证来源管理，不能重发本服密码验证" };
                        SessionLogin.Forget(player.Index);
                        if (SessionPolicies.Read("registration", player.Index, "challenge") == null) return new RestObject("503") { ["error"] = "验证组件已卸载，请刷新" };
                        break;
                    case "kick": player.Kick(text, true, false, actor); break;
                    case "ban":
                        var kind = BasePlugin.Param(args, "identifierKind");
                        var identifier = kind == "ip" ? player.IP : kind == "uuid" ? player.UUID : "";
                        if (string.IsNullOrEmpty(identifier)) return new RestObject("400") { ["error"] = "只能封禁当前连接的 IP 或 UUID，不能封禁未验证的账号名" };
                        var inserted = TShock.Bans.InsertBan(kind + ":" + identifier, text, actor, DateTime.UtcNow, DateTime.MaxValue);
                        if (inserted?.Ban == null) return new RestObject("409") { ["error"] = "未写入封禁，请核对封禁列表" };
                        player.Kick("你已被封禁：" + text, true, false, actor);
                        TShock.Log.ConsoleInfo($"[Base] 管理员 {actor} 执行会话操作 {action}，槽位 {index}");
                        return new RestObject { ["status"] = "200", ["state"] = "completed", ["reason"] = text,
                            ["response"] = "已封禁所选连接标识并结束连接",
                            ["auditTickets"] = new[] { new { ticket = inserted.Ban.TicketNumber, kind, created = true, until = "永久" } } };
                    default: return new RestObject("400") { ["error"] = "当前认证来源不支持此操作" };
                }
                TShock.Log.ConsoleInfo($"[Base] 管理员 {actor} 执行会话操作 {action}，槽位 {index}");
                return new RestObject { ["status"] = "200", ["state"] = action == "challenge" ? "awaiting-verification" : "completed", ["response"] = action == "challenge" ? "已重新发起密码验证，等待玩家完成验证" : action == "message" ? "已向当前游戏连接发送提示，尚未完成登录" : action == "kick" ? "已结束当前游戏服连接" : "已封禁所选连接标识并结束连接" };
            }
            catch (Exception error) { return new RestObject("409") { ["error"] = error.Message }; }
        }
    }
}
