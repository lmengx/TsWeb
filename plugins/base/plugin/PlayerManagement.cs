using System.Data;
using System.Text;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;
using TShockAPI.DB;
using TsWeb.Identity;
using TsWeb.Names;

namespace TsWebBase;

// All mutations here are serialized with player login/logout by SessionWork.
public static class PlayerManagement
{
    static RestObject Error(string code, string message) => new(code) { ["error"] = message };
    static IEnumerable<TSPlayer> LoggedIn => TShock.Players.Where(p => p?.IsLoggedIn == true && p.Account != null);
    static TSPlayer? Online(string? name) => LoggedIn.SingleOrDefault(p => p.Active && p.Account.Name == name);

    public static object Run(RestRequestArgs args, string? legacyAction = null)
    {
        string? Param(string key) => BasePlugin.Param(args, key);
        var action = legacyAction ?? Param("action");
        var name = Param("player");
        try
        {
            if (action is "message" or "teleport")
            {
                var source = Online(name);
                if (source == null) return Error("409", "玩家未登录或已离线");
                if (action == "message")
                {
                    var message = Param("message");
                    if (string.IsNullOrWhiteSpace(message) || message.Length > 500 || message.Any(char.IsControl))
                        return Error("400", "消息需为 1–500 个字符且不含控制符");
                    if (!source.AcceptingWhispers) return Error("409", "玩家已关闭私聊");
                    source.SendInfoMessage("[管理员] " + message);
                    return new RestObject { ["sent"] = true };
                }
                var target = Online(Param("target"));
                if (target == null || target == source) return Error("409", "请选择另一名在线玩家");
                if (!source.Teleport(target.TPlayer.position.X, target.TPlayer.position.Y))
                    return Error("409", "游戏服拒绝传送");
                return new RestObject { ["teleported"] = true };
            }

            if (action is "clear" or "clearAll" or "preview" or "delete" && DimensionAccountDirectory.SharedCharacters)
                return Error("409", "共享存档请在维度中心管理");
            if (action is "create" or "rename" or "uuid" or "delete" or "identify" && DimensionAccountDirectory.Managed)
                return Error("409", "托管账号请在维度中心管理");
            if (action is "preview" or "clearAll")
            {
                int online = LoggedIn.Count();
                int count = TShock.DB.QueryScalar<int>("SELECT COUNT(*) FROM tsCharacter");
                if (action == "preview") return new RestObject { ["count"] = count, ["online"] = online };
                if (online != 0 || count == 0 || Param("expected") != count.ToString())
                    return Error("409", "角色数量已变化、为空或仍有玩家登录，请重新预览");
                var all = Archive(null, true, count);
                return new RestObject { ["archive"] = all.Table, ["rowsAffected"] = all.Count };
            }
            if (string.IsNullOrWhiteSpace(name)) return Error("400", "缺少玩家名");
            if (action == "create")
            {
                if (PlayerNamePolicy.Rejection(name) is string reason) return Error("400", reason);
                if (UserAccountHelper.FindUserAccountByName(name, true) != null) return Error("409", "该玩家已注册");
                var group = Param("group");
                if (string.IsNullOrWhiteSpace(group)) group = TShock.Config.Settings.DefaultRegistrationGroupName;
                if (!TShock.Groups.GroupExists(group)) return Error("400", "用户组不存在");
                var password = Encoding.UTF8.GetString(Convert.FromBase64String(Param("password64") ?? ""));
                if (string.IsNullOrEmpty(password)) return Error("400", "密码不能为空");
                var user = new UserAccount { Name = name, Group = group, UUID = "" };
                user.CreateBCryptHash(password);
                TShock.UserAccounts.AddUserAccount(user);
                var created = TShock.UserAccounts.GetUserAccountByName(name);
                if (created?.Name != name) return Error("500", "无法确认账号创建结果");
                return new RestObject { ["player"] = name, ["accountId"] = created.ID };
            }

            var account = UserAccountHelper.FindUserAccountByName(name, true);
            if (account == null || account.Name != name) return Error("404", "未找到完全匹配的账号");
            var sessions = LoggedIn.Where(p => p.Account.ID == account.ID).ToArray();
            if (action == "identify")
                return new RestObject { ["player"] = name, ["accountId"] = account.ID, ["online"] = sessions.Length > 0 };
            if (account.ID <= 0 || Param("accountId") != account.ID.ToString())
                return Error("409", "账号 ID 与名称不匹配，请刷新后重试");

            if (action == "clear")
            {
                if (sessions.Length > 1) return Error("409", "该账号有多个会话，请先退出游戏");
                var online = sessions.SingleOrDefault();
                if (online != null)
                {
                    online.PlayerData.CopyCharacter(online);
                    if (!TShock.CharacterDB.InsertPlayerData(online)) return Error("500", "无法保存当前角色，已取消清空");
                }
                var removed = Archive(account.ID, true);
                if (removed.Count == 0) return Error("404", "该账号没有角色存档");
                if (online != null)
                {
                    try
                    {
                        if (!TShock.CharacterDB.SeedInitialData(account)) throw new InvalidOperationException();
                        var data = TShock.CharacterDB.GetPlayerData(online, account.ID);
                        if (data?.exists != true) throw new InvalidOperationException();
                        online.PlayerData = data;
                        data.RestoreCharacter(online);
                    }
                    catch { return Error("500", $"角色已移除，但在线重建或同步失败，请检查归档 {removed.Table}"); }
                }
                return new RestObject { ["player"] = name, ["archive"] = removed.Table, ["rowsAffected"] = removed.Count, ["onlineReset"] = online != null };
            }
            if (sessions.Length > 0) return Error("409", "请先让该账号退出游戏再操作");
            if (action == "rename") return AdminActions.Rename(args);
            if (action == "uuid" && Param("uuid") != null) return AdminActions.SetUuid(args);
            if (action != "delete") return Error("400", "无效的玩家操作");

            // RemoveUserAccount triggers TShock and third-party AccountDelete hooks.
            // Keep the live SSC intact until the user deletion has actually succeeded.
            var backup = Archive(account.ID, false);
            var warnings = new JArray();
            try { TShock.UserAccounts.RemoveUserAccount(account); }
            catch
            {
                if (TShock.DB.QueryScalar<int>("SELECT COUNT(*) FROM Users WHERE ID=@0", account.ID) != 0)
                    return Error("500", "账号删除失败，未清理关联数据");
                warnings.Add("账号已删除，但删除回调发生异常，请检查游戏服日志");
            }
            if (TShock.DB.QueryScalar<int>("SELECT COUNT(*) FROM Users WHERE ID=@0", account.ID) != 0)
                return Error("500", "账号仍存在，已停止清理");
            try
            {
                TShock.DB.Query("DELETE FROM tsCharacter WHERE Account=@0", account.ID);
                if (TShock.DB.QueryScalar<int>("SELECT COUNT(*) FROM tsCharacter WHERE Account=@0", account.ID) != 0)
                    warnings.Add("角色记录仍存在");
            }
            catch { warnings.Add("残留角色清理失败"); }
            if (Param("deleteBans") == "true")
            {
                try
                {
                    foreach (var ban in TShock.Bans.Bans.Values.Where(b => b.Identifier == "acc:" + name && b.ExpirationDateTime > DateTime.UtcNow).ToArray())
                        if (!TShock.Bans.RemoveBan(ban.TicketNumber, true)) warnings.Add($"封禁 #{ban.TicketNumber} 未移除");
                }
                catch { warnings.Add("账号封禁清理未完成"); }
            }
            return new RestObject { ["deleted"] = true, ["player"] = name, ["archive"] = backup.Table, ["warnings"] = warnings };
        }
        catch (Exception ex)
        {
            TShock.Log.ConsoleError($"[Base] {action} 操作失败: {ex.Message}");
            return Error("500", ex.Message);
        }
    }

    // DDL runs before the transaction (MySQL commits DDL implicitly). Only a
    // generated identifier and a typed database ID enter SQL, never player text.
    static (string Table, int Count) Archive(int? id, bool clear, int? expected = null)
    {
        string filter = id.HasValue ? $" WHERE Account={id.Value}" : "";
        int count = TShock.DB.QueryScalar<int>("SELECT COUNT(*) FROM tsCharacter" + filter);
        if (expected.HasValue && expected != count) throw new InvalidOperationException("角色数量已变化");
        if (count == 0) return ("", 0);
        string table = $"tsweb_ssc_{DateTime.UtcNow:yyyyMMddHHmmss}_{Guid.NewGuid():N}";
        using var db = TShock.DB.CloneEx();
        db.Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = $"CREATE TABLE {table} AS SELECT * FROM tsCharacter WHERE 1=0";
        cmd.ExecuteNonQuery();
        using var tx = db.BeginTransaction(IsolationLevel.Serializable);
        cmd.Transaction = tx;
        cmd.CommandText = $"INSERT INTO {table} SELECT * FROM tsCharacter" + filter;
        if (cmd.ExecuteNonQuery() != count) throw new InvalidOperationException("角色归档数量不符");
        cmd.CommandText = $"SELECT COUNT(*) FROM {table}";
        if (Convert.ToInt32(cmd.ExecuteScalar()) != count) throw new InvalidOperationException("角色归档校验失败");
        if (clear)
        {
            cmd.CommandText = "DELETE FROM tsCharacter" + filter;
            if (cmd.ExecuteNonQuery() != count) throw new InvalidOperationException("清空行数不符");
            cmd.CommandText = "SELECT COUNT(*) FROM tsCharacter" + filter;
            if (Convert.ToInt32(cmd.ExecuteScalar()) != 0) throw new InvalidOperationException("清空后仍存在角色记录");
        }
        tx.Commit();
        TShock.Log.ConsoleInfo($"[Base] SSC 归档 {table}，账号 {id?.ToString() ?? "全部"}，共 {count} 行，清空={clear}");
        return (table, count);
    }
}
