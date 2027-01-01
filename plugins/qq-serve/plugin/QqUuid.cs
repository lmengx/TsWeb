using System;
using System.Text.RegularExpressions;
using Rests;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebQqBind
{
    // UUID writes are accepted only through full credential snapshots. This endpoint only kicks duplicates.
    public static class QqUuid
    {
        private static string? Param(RestRequestArgs args, string key)
        {
            try { return args.Parameters[key]; }
            catch { return null; }
        }

        /// <summary>
        /// 参数：username（账号名）/ operation=kick / kick=1，仅清理本服同名已登录会话
        /// </summary>
        public static object Apply(RestRequestArgs args)
        {
            var username = Param(args, "username");
            var kickRaw = Param(args, "kick");
            var kick = kickRaw == "1" || string.Equals(kickRaw, "true", StringComparison.OrdinalIgnoreCase);

            if (string.IsNullOrWhiteSpace(username) || !kick || Param(args, "operation") != "kick")
                return new RestObject("409") { { "error", "UUID 仅通过凭据快照更新" } };
            try
            {
                QqCredentialSync.OnGameThread(() => TryKickDuplicate(username)).GetAwaiter().GetResult();
                return new RestObject() { { "ok", true }, { "kicked", true } };
            }
            catch { return new RestObject("500") { { "error", "踢出重复登录失败" } }; }
        }

        /// <summary>踢掉本服同名（账号名，大小写不敏感）的在线**已登录**角色（旧版 :254-273）</summary>
        private static void TryKickDuplicate(string? username)
        {
            if (string.IsNullOrEmpty(username)) return;
            foreach (var p in TShock.Players)
            {
                if (p == null || !p.Active) continue;
                if (p.Account == null ||
                    !p.Account.Name.Equals(username, StringComparison.OrdinalIgnoreCase)) continue;
                if (!p.IsLoggedIn) continue; // 只踢已登录的同名角色（未登录的不构成重复）
                try
                {
                    TShock.Log.ConsoleInfo($"[QqBind] 禁止多服登录：踢出 {username}（已在其他服务器登录）");
                    p.Kick("该账号已在其他服务器登录，已自动退出", true);
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"[QqBind] 踢出重复登录失败 {username}: {ex.Message}");
                }
            }
        }

        /// <summary>
        /// 客户端 UUID 清洗：仅允许 hex + 连字符，上限 128（与 Users.UUID 列宽 VarChar(128) 一致）。
        /// 移植旧版 AccountSync.IsValidUuid（:331-337）。
        /// </summary>
        public static bool IsValidUuid(string uuid)
        {
            if (string.IsNullOrEmpty(uuid) || uuid.Length > 128) return false;
            return Regex.IsMatch(uuid, "^[0-9a-fA-F-]+$");
        }
    }
}
