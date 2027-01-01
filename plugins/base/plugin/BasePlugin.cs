using System;
using System.Collections.Generic;
using System.Reflection;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebBase
{
    /// <summary>
    /// 基础功能插件（Base.dll）：玩家管理（属性查询 / JSON Patch 编辑 / 管理操作）+ 组管理。
    /// 由 TsWebHost 下发热加载（反射 PluginContainer），独立于旧 TSWeb 主插件。
    ///
    /// REST 路由（全部 data.rest.invsee，与旧版一致）：
    ///   GET  /data/base/players/list               账号列表/搜索/筛选/分页
    ///   GET  /data/base/players/detail?player=     完整玩家文档 { account, stats, inventory }
    ///   POST /data/base/players/patch?player=&ops= 应用 JSON Patch 到文档并落库/同步
    ///   GET  /data/base/players/duplicateips?username=
    ///   GET  /data/base/players/allduplicateips
    ///   GET  /data/base/players/kick?player=&reason=              踢出在线玩家
    ///   GET  /data/base/players/ban?player=&reason=               封禁（acc+uuid+ip 三重 + 踢在线）
    ///   GET  /data/base/players/timed-ban?player=&reason=&durationSeconds= 临时封禁
    ///   GET  /data/base/players/unban?ticket=         解封
    ///   GET  /data/base/players/clearcharacter?player=&accountId=            清角色（删 SSC + 在线重建初始）
    ///   GET  /data/base/players/password?player=&password=        改密码
    ///   GET  /data/base/players/group?player=&group=              改组
    ///   GET  /data/base/players/groups                            全部用户组名（用户组切换下拉）
    ///   GET  /data/base/players/rename?player=&newName=           改名
    ///   GET  /data/base/players/uuid?player=&uuid=                UUID 管理（空=清除）
    ///   GET  /data/base/players/delete?player=&accountId=   归档后删除账号
    ///
    /// 玩家角色（.plr）导入导出路由（全部 data.rest.invsee，照搬旧版 PlayerTransfer）：
    ///   GET  /data/base/players/export?player=&to=download|server  导出单个角色（base64 或落服务端目录）
    ///   GET  /data/base/players/export-all                          批量导出到服务端 PlayerExports/&lt;世界名&gt;/
    ///   GET  /data/base/players/export-list                         列出服务端已导出的 .plr
    ///   POST /data/base/players/import?player=&plrBase64=           从 base64 导入（覆盖角色数据）
    ///   GET  /data/base/players/import-from-server?player=&path=    从服务端 .plr 文件导入
    ///   GET  /data/base/players/has-character?player=               该账号是否有角色数据
    ///
    /// 组管理路由（全部 data.rest.invsee）：
    ///   GET  /data/base/groups/list                                 全部用户组
    ///   GET  /data/base/groups/get?groupName=                       组详情
    ///   GET  /data/base/groups/create?groupName=&parent=&commands=&chatColor=&prefix=&suffix=
    ///   GET  /data/base/groups/delete?groupName=                    删除组
    ///   GET  /data/base/groups/update?groupName=&parent=&chatColor=&prefix=&suffix=
    ///   GET  /data/base/groups/permission/add?groupName=&permission=      单条加权限
    ///   GET  /data/base/groups/permission/remove?groupName=&permission=   单条删权限
    /// </summary>
    [ApiVersion(2, 1)]
    public class BasePlugin : TerrariaPlugin
    {
        public override string Name => "Base";
        public override string Author => "TSWeb";
        public override string Description => "基础功能：玩家管理（属性查询 / JSON Patch 编辑 / 管理操作）+ 组管理（组增删改查 / 权限增删）";
        public override Version Version => new(2, 13, 4);
        private readonly WorldStartup worldStartup = new();
        private readonly ConsoleLogs consoleLogs = new();
        private readonly ChatLogs chatLogs = new();
        private readonly PlayerEntries playerEntries = new();
        private readonly SscRuntime sscRuntime = new();
        private readonly SessionWork sessionWork = new();

        internal const string CenterOperationPath = "/data/base/players/center-operation";
        private static readonly string[] OwnRoutes =
        {
            "/data/base/worlds",
            "/data/base/world-start",
            "/data/base/ssc",
            "/data/base/ssc/save",
            "/data/base/console/logs",
            "/data/base/chat",
            "/data/base/bans/entries",
            "/data/base/world/progress",
            "/data/base/players/list",
            "/data/base/players/unverified",
            "/data/base/players/session-action",
            "/data/base/players/detail",
            "/data/base/players/patch",
            "/data/base/players/duplicateips",
            "/data/base/players/allduplicateips",
            "/data/base/players/kick",
            "/data/base/players/ban",
            "/data/base/players/ban-scope",
            CenterOperationPath,
            "/data/base/players/manage",
            "/data/base/players/timed-ban",
            "/data/base/bans/duration",
            "/data/base/players/unban",
            "/data/base/players/clearcharacter",
            "/data/base/players/password",
            "/data/base/players/group",
            "/data/base/players/groups",
            "/data/base/players/rename",
            "/data/base/players/uuid",
            "/data/base/players/delete",
            // 玩家角色（.plr）导入导出
            "/data/base/players/export",
            "/data/base/players/export-all",
            "/data/base/players/export-list",
            "/data/base/players/import",
            "/data/base/players/import-from-server",
            "/data/base/players/has-character",
            // 组管理
            "/data/base/groups/list",
            "/data/base/groups/get",
            "/data/base/groups/create",
            "/data/base/groups/delete",
            "/data/base/groups/update",
            "/data/base/groups/permission/add",
            "/data/base/groups/permission/remove",
        };

        public BasePlugin(Main game) : base(game)
        {
            Order = 1;
        }

        public override void Initialize()
        {
            // Safe before world selection: initialize console capture and register
            // REST/hooks only. 世界预览（WorldMap）已迁到独立插件 WorldPreview.dll。
            consoleLogs.Start();
            PlayerHooks.PlayerChat += chatLogs.Capture;
            playerEntries.Start(this);
            ServerApi.Hooks.NetGetData.Register(this, SessionLogin.OnData, int.MaxValue);
            ServerApi.Hooks.ServerLeave.Register(this, OnSessionLeave);
            TShock.RestApi.Register(new SecureRestCommand("/data/base/bans/entries", playerEntries.Read, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/worlds", worldStartup.Read, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/world-start", worldStartup.Start, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/ssc", sscRuntime.Read, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/ssc/save", sscRuntime.Save, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/console/logs", consoleLogs.Read, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/chat", chatLogs.Read, "data.rest.invsee"));
            ServerApi.Hooks.GameUpdate.Register(this, UpdateMap);
            Main.OnTickForThirdPartySoftwareOnly += TickMap;
            TShock.RestApi.Register(new SecureRestCommand("/data/base/world/progress", TsWeb.GameInfo.BossProgress.GetBossInfoJson, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/list", PlayerList.Query, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/unverified", args => sessionWork.Run(() => UnverifiedPlayers.List(args)), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/session-action", args => sessionWork.Run(() => UnverifiedPlayers.Action(args)), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/detail", PlayerDocumentRoutes.GetDetail, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/patch", args => sessionWork.Run(() => PlayerDocumentRoutes.Patch(args)), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/duplicateips", DuplicateIpQuery.Single, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/allduplicateips", DuplicateIpQuery.All, "data.rest.invsee"));
            // 2.13.2 omitted this one route from its unload list. Remove any stale
            // handler before registering, otherwise it shadows the new scope request.
            RemoveRoutes([CenterOperationPath]);
            TShock.RestApi.Register(new SecureRestCommand(CenterOperationPath,
                args => ReadPlayerForm(args, 4 * 1024 * 1024, input => CenterOperation.Dispatch(input, sessionWork)), "tsweb.base.centerdevices"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/kick", AdminActions.Kick, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/manage", args => ReadPlayerForm(args, 32768, input => sessionWork.Run(() => PlayerManagement.Run(input))), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/ban-scope", args => AdminActions.ApplyBan(args, false, work: sessionWork, preview: true), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/timed-ban", args => AdminActions.ApplyBan(args, true, work: sessionWork), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/bans/duration", args =>
                ReadPlayerForm(args, 1024 * 1024, input => sessionWork.Run(() => AdminActions.ChangeDuration(input))), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/ban", args => AdminActions.ApplyBan(args, false, work: sessionWork), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/unban", AdminActions.Unban, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/clearcharacter", args => sessionWork.Run(() => AdminActions.ClearCharacter(args)), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/password", AdminActions.SetPassword, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/group", AdminActions.SetGroup, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/groups", AdminActions.Groups, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/rename", AdminActions.Rename, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/uuid", AdminActions.SetUuid, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/delete", args => sessionWork.Run(() => AdminActions.DeleteAccount(args)), "data.rest.invsee"));

            // ── 玩家角色（.plr）导入导出（照搬旧版 PlayerTransfer）──
            // 参数名统一为 player（兼容旧前端的 username），导出目录与旧版 /export 聊天命令共用：
            // TShock.SavePath/PlayerExports/<世界名>/
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/export", PlayerTransfer.ExportRest, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/export-all", PlayerTransfer.ExportAllRest, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/export-list", PlayerTransfer.ListExportsRest, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/import", args => args.Request?.Method == "POST" ? ReadPlayerForm(args, 80 * 1024 * 1024, PlayerTransfer.ImportRest) : PlayerTransfer.ImportRest(args), "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/import-from-server", PlayerTransfer.ImportFromServerRest, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/players/has-character", PlayerTransfer.HasCharacterRest, "data.rest.invsee"));

            // ── 组管理（照搬旧版 GroupOP）──
            // TShock 原生 REST 只有 /v2/groups/{list,read,create,update,destroy}：
            //   - 没有「单条权限增删」端点（update 的 permissions 是整表覆盖，读-改-写存在竞态）
            //   - 完全不暴露 prefix/suffix（AddGroup 的 SQL 只写 GroupName/Parent/Commands/ChatColor 四列）
            // 故组管理在本插件自建端点，直接封装 TShock.Groups 官方 API（写库 + 同步内存缓存）。
            TShock.RestApi.Register(new SecureRestCommand("/data/base/groups/list", GroupRoutes.List, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/groups/get", GroupRoutes.Get, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/groups/create", GroupRoutes.Create, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/groups/delete", GroupRoutes.Delete, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/groups/update", GroupRoutes.Update, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/groups/permission/add", GroupRoutes.AddPermission, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/base/groups/permission/remove", GroupRoutes.RemovePermission, "data.rest.invsee"));

            TShock.Log.ConsoleInfo("[Base] 基础功能 REST 路由已注册（玩家 /data/base/players/*，组 /data/base/groups/*）");
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Main.OnTickForThirdPartySoftwareOnly -= TickMap;
                ServerApi.Hooks.GameUpdate.Deregister(this, UpdateMap);
                sscRuntime.Dispose();
                sessionWork.Dispose();
                worldStartup.Dispose();
                PlayerHooks.PlayerChat -= chatLogs.Capture;
                consoleLogs.Dispose();
                playerEntries.Dispose();
                ServerApi.Hooks.NetGetData.Deregister(this, SessionLogin.OnData);
                ServerApi.Hooks.ServerLeave.Deregister(this, OnSessionLeave);
                SessionLogin.Clear();
                RemoveRoutes(OwnRoutes);
            }
            base.Dispose(disposing);
        }

        private void UpdateMap(EventArgs _) { chatLogs.Flush(); TickMap(); }
        private void OnSessionLeave(LeaveEventArgs args) => SessionLogin.Forget(args.Who);
        private void TickMap() { worldStartup.Tick(); sscRuntime.Tick(); sessionWork.Tick(); }

        /// <summary>反注册本插件注册的 REST 路由（反射摘除，对齐旧 Main.CleanupRestApiRoutes）。</summary>
        internal static int Unregister(List<Rests.RestCommand> commands, IEnumerable<string> routes)
        {
            var set = new HashSet<string>(routes, StringComparer.OrdinalIgnoreCase);
            return commands.RemoveAll(c => set.Contains(c.UriTemplate));
        }

        private static void RemoveRoutes(IEnumerable<string> routes)
        {
            try
            {
                var commandsField = typeof(Rests.Rest).GetField("commands",
                    BindingFlags.NonPublic | BindingFlags.Instance);
                if (commandsField?.GetValue(TShock.RestApi) is List<Rests.RestCommand> cmdList)
                {
                    var removed = Unregister(cmdList, routes);
                    if (removed > 0) TShock.Log.ConsoleInfo($"[Base] REST 路由已反注册: {removed} 条");
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] REST 路由反注册失败: {ex.Message}");
            }
        }

        // TShock 6.1 does not merge form bodies into RestRequestArgs.Parameters.
        // Decode on the HTTP thread, before handing an immutable set of fields to the game thread.
        private static object ReadPlayerForm(RestRequestArgs args, int limit, Func<RestRequestArgs, object> run)
        {
            var request = args.Request;
            if (request == null || !string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
                return new RestObject("405") { ["error"] = "请使用 POST 提交" };
            if (!string.Equals(request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
                return new RestObject("415") { ["error"] = "请使用表单编码" };
            var fields = new HttpServer.ParameterCollection();
            try
            {
                var body = request.Body ?? throw new ArgumentException("缺少请求体");
                if (body.CanSeek)
                {
                    if (body.Length > limit) throw new ArgumentException("请求体过大");
                    body.Position = 0;
                }
                using var reader = new System.IO.StreamReader(body, System.Text.Encoding.UTF8, true, 4096, true);
                var buffer = new char[4096];
                var text = new System.Text.StringBuilder();
                int n;
                while ((n = reader.Read(buffer, 0, buffer.Length)) > 0)
                {
                    if (text.Length + n > limit) throw new ArgumentException("请求体过大");
                    text.Append(buffer, 0, n);
                }
                var form = System.Web.HttpUtility.ParseQueryString(text.ToString());
                foreach (string? key in form.AllKeys)
                {
                    if (key == null || form.GetValues(key)?.Length != 1) throw new ArgumentException("参数重复或无效");
                    // EscapedParameterCollection applies one more Uri.UnescapeDataString.
                    fields.Add(key, (form[key] ?? "").Replace("%", "%25"));
                }
            }
            catch (Exception ex) { return new RestObject("400") { ["error"] = ex.Message }; }
            return run(new RestRequestArgs(args.Verbs, fields, request, args.TokenData, args.Context));
        }

        /// <summary>从 query/form 参数安全取值（缺省返回默认值）。</summary>
        internal static string? Param(RestRequestArgs args, string key)
        {
            try { return args.Parameters[key]; }
            catch { return null; }
        }
    }

    /// <summary>玩家文档查询 / patch（对应设计文档第三节）。</summary>
    public static class PlayerDocumentRoutes
    {
        public static object GetDetail(RestRequestArgs args)
        {
            var player = BasePlugin.Param(args, "player");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };

            var account = UserAccountHelper.FindUserAccountByName(player);
            if (account == null)
                return new RestObject("404") { { "error", "找不到玩家" } };

            // 账号存在就一定回文档：没有 SSC 角色数据时是 { account, exists:false }（无 stats/inventory），
            // 前端据此在原位显示提示，而不是把整页换成错误——旧版详情页也是账号信息照常显示。
            var doc = PlayerDocument.BuildDocument(account);
            if (doc == null)
                return new RestObject("500") { { "error", "构建玩家文档失败" } };

            return new RestObject
            {
                { "document", doc },
                { "supportsTimedBan", true },
                { "management", PlayerList.Capabilities },
                { "accountId", account.ID },
            };
        }

        public static object Patch(RestRequestArgs args)
        {
            if (TsWeb.Identity.DimensionAccountDirectory.SharedCharacters) return new RestObject("409") { ["error"] = "共享存档请在维度中心修改" };
            var player = BasePlugin.Param(args, "player");
            var opsRaw = BasePlugin.Param(args, "ops");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };
            if (string.IsNullOrEmpty(opsRaw))
                return new RestObject("400") { { "error", "ops 参数不能为空（JSON Patch 数组）" } };

            var account = UserAccountHelper.FindUserAccountByName(player);
            if (account == null)
                return new RestObject("404") { { "error", "找不到玩家" } };

            JArray ops;
            try
            {
                ops = JArray.Parse(opsRaw);
            }
            catch (Exception ex)
            {
                return new RestObject("400") { { "error", $"ops JSON 解析失败: {ex.Message}" } };
            }

            try
            {
                var (document, applied) = PlayerDocument.ApplyAndSave(account, ops);
                return new RestObject
                {
                    { "response", $"修改成功（{applied} 个操作）" },
                    { "applied", applied },
                    { "document", document },
                };
            }
            catch (PatchException ex)
            {
                return new RestObject("400") { { "error", ex.Message } };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] patch 异常: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }
    }
}
