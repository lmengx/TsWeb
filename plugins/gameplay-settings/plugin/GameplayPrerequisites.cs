using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria;
using TShockAPI;

namespace TsWebGameplay;

// Invoked only by the validated save transaction on the game thread. Reading a page,
// polling, resetting teams and replaying an acknowledged operation have no side effects.
internal sealed class GameplayPrerequisites
{
    internal sealed record Requirement(
        [property: JsonProperty("file")] string File,
        [property: JsonProperty("key")] string Key,
        [property: JsonProperty("value")] object Value);
    private sealed record Edit(string Path, byte[] Before, byte[] After);
    private const string SaveGuardKey = "tsweb.base.ssc.saveGuard";
    internal static Requirement[] Requirements(GameplayConfig config)
    {
        var rules = new List<Requirement>();
        void MainSetting(string key, object value) => rules.Add(new("config.json", key, value));
        if (config.DeathMode != "inherit")
        {
            rules.Add(new("sscconfig.json", "Enabled", true));
            MainSetting("SoftcoreOnly", false);
            MainSetting(config.DeathMode == "mediumcore" ? "HardcoreOnly" : "MediumcoreOnly", false);
            MainSetting(config.DeathMode == "mediumcore" ? "KickOnMediumcoreDeath" : "KickOnHardcoreDeath", false);
            MainSetting(config.DeathMode == "mediumcore" ? "BanOnMediumcoreDeath" : "BanOnHardcoreDeath", false);
        }
        if (config.PvpMode != "inherit") MainSetting("PvPMode", "normal");
        if (config.PvpMode == "randomTeams" || (config.DeathMode == "hardcore" && config.HardcoreAccountDeath))
            MainSetting("RequireLogin", true);
        return rules.ToArray();
    }
    internal static Dictionary<string, object> RuntimeSettings()
    {
        var c = TShock.Config.Settings;
        return new() {
            ["Enabled"] = Main.ServerSideCharacter && TShock.ServerSideCharacterConfig.Settings.Enabled,
            ["RequireLogin"] = c.RequireLogin, ["PvPMode"] = c.PvPMode,
            ["SoftcoreOnly"] = c.SoftcoreOnly, ["MediumcoreOnly"] = c.MediumcoreOnly, ["HardcoreOnly"] = c.HardcoreOnly,
            ["KickOnMediumcoreDeath"] = c.KickOnMediumcoreDeath, ["BanOnMediumcoreDeath"] = c.BanOnMediumcoreDeath,
            ["KickOnHardcoreDeath"] = c.KickOnHardcoreDeath, ["BanOnHardcoreDeath"] = c.BanOnHardcoreDeath,
        };
    }
    internal int Pending => TShock.Players.Count(p => p != null && p.Active && p.ContainsData(SaveGuardKey) && p.IsDisabledForSSC);
    internal void Tick()
    {
        foreach (var p in TShock.Players.Where(p => p != null && p.ContainsData(SaveGuardKey)))
            if (!p.Active || !Main.ServerSideCharacter || !p.IsDisabledForSSC) ClearGuard(p);
    }
    private static void ClearGuard(TSPlayer p)
    {
        if (!p.ContainsData(SaveGuardKey)) return;
        p.IsDisabledPendingTrashRemoval = p.GetData<bool>(SaveGuardKey);
        p.RemoveData(SaveGuardKey);
    }
    private static void Replace(Edit edit, bool restore = false)
    {
        var expected = restore ? edit.After : edit.Before;
        var target = restore ? edit.Before : edit.After;
        if (expected.SequenceEqual(target)) return;
        var temporary = edit.Path + ".gameplay-" + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            { stream.Write(target); stream.Flush(true); }
            if (!File.ReadAllBytes(edit.Path).SequenceEqual(expected))
                throw new GameplayException(409, "服务器配置已被其他操作修改，请重新读取后保存");
            File.Move(temporary, edit.Path, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
    internal void Save(GameplayConfig config, Action validate, Action commit)
    {
        var requirements = Requirements(config);
        if (requirements.Length == 0) { validate(); commit(); return; }
        var edits = requirements.GroupBy(r => r.File).Select(group => {
            var path = Path.Combine(TShock.SavePath, group.Key);
            var bytes = File.ReadAllBytes(path);
            var json = JObject.Parse(Encoding.UTF8.GetString(bytes).TrimStart('\uFEFF'));
            if (json["Settings"] is not JObject settings) throw new GameplayException(409, $"{group.Key} 缺少 Settings，未修改服务器配置");
            bool changed = false;
            foreach (var rule in group)
            {
                var value = JToken.FromObject(rule.Value);
                if (settings[rule.Key] != null && settings[rule.Key]!.Type != value.Type)
                    throw new GameplayException(409, $"{group.Key} 的 {rule.Key} 类型无效，未修改服务器配置");
                if (!JToken.DeepEquals(settings[rule.Key], value)) { settings[rule.Key] = value; changed = true; }
            }
            return new Edit(path, bytes, changed ? new UTF8Encoding(false).GetBytes(json.ToString(Formatting.Indented)) : bytes);
        }).ToArray();
        var previousConfig = JsonConvert.SerializeObject(TShock.Config);
        var previousSsc = JsonConvert.SerializeObject(TShock.ServerSideCharacterConfig);
        bool wasSsc = Main.ServerSideCharacter;
        bool enableSsc = requirements.Any(r => r.File == "sscconfig.json");
        bool reloadConfig = requirements.Any(r => r.File == "config.json");
        // Read server inventories before touching files/flags. Never import a local
        // inventory into SSC, and never restore a dead player's old character.
        var players = enableSsc && !wasSsc ? TShock.Players.Where(p => p != null && p.Active && p.RealPlayer).ToArray() : Array.Empty<TSPlayer>();
        var characters = players.Where(p => p.IsLoggedIn && !p.HasPermission(Permissions.bypassssc) && !p.Dead && !p.TPlayer.dead && !p.TPlayer.ghost)
            .ToDictionary(p => p, p => TShock.CharacterDB.GetPlayerData(p, p.Account.ID));
        var written = new List<Edit>();
        bool reloadedConfig = false, reloadedSsc = false;
        try
        {
            foreach (var edit in edits) { Replace(edit); written.Add(edit); }
            // Reload the native config objects from the persisted files, without a
            // global /reload that would re-enter this plugin and rewind its draft.
            if (reloadConfig) { reloadedConfig = true; TShock.Config.Read(Path.Combine(TShock.SavePath, "config.json"), out _); }
            if (enableSsc)
            {
                reloadedSsc = true;
                TShock.ServerSideCharacterConfig.Read(Path.Combine(TShock.SavePath, "sscconfig.json"), out _);
                Main.ServerSideCharacter = TShock.ServerSideCharacterConfig.Settings.Enabled;
            }
            var runtime = RuntimeSettings();
            if (requirements.Any(r => !Equals(runtime[r.Key], r.Value)))
                throw new GameplayException(409, "依赖设置加载后与目标不一致，玩法未保存");
            foreach (var edit in edits)
                if (!File.ReadAllBytes(edit.Path).SequenceEqual(edit.After))
                    throw new GameplayException(409, "保存过程中服务器配置发生变化，玩法未保存");
            validate();
            commit();
        }
        catch (Exception failure)
        {
            var rollbackErrors = new List<Exception>();
            foreach (var edit in written.AsEnumerable().Reverse())
                try { Replace(edit, restore: true); } catch (Exception e) { rollbackErrors.Add(e); }
            try { if (reloadedConfig) TShock.Config.ConvertJson(previousConfig, out _); } catch (Exception e) { rollbackErrors.Add(e); }
            try { if (reloadedSsc) TShock.ServerSideCharacterConfig.ConvertJson(previousSsc, out _); } catch (Exception e) { rollbackErrors.Add(e); }
            Main.ServerSideCharacter = wasSsc;
            if (rollbackErrors.Count > 0)
                throw new GameplayException(503, "玩法未保存，依赖设置回滚失败；请检查 config.json / sscconfig.json 的写入权限或并发修改后重试");
            if (failure is GameplayException) throw;
            throw new GameplayException(503, "玩法未保存，依赖配置已恢复：" + failure.Message);
        }
        // Configuration and operation receipt are durable before client sync.
        // A failed sync is explicitly reported and cannot save a local inventory.
        foreach (var p in players)
        {
            try
            {
                p.IsDisabledForSSC = true;
                if (p.IsLoggedIn && !p.HasPermission(Permissions.bypassssc) && !characters.ContainsKey(p))
                    throw new InvalidOperationException("死亡中的角色需重新登录以同步 SSC");
                p.SendData(PacketTypes.WorldInfo);
                if (characters.TryGetValue(p, out var data))
                {
                    p.PlayerData = data;
                    if (!p.SendServerCharacter()) throw new InvalidOperationException("服务器角色同步失败");
                }
                p.IsDisabledForSSC = !p.IsLoggedIn;
                ClearGuard(p);
                p.SendInfoMessage("玩法已自动开启 SSC，已加载服务器角色；未登录玩家请先登录。");
            }
            catch (Exception error)
            {
                p.IsDisabledForSSC = true;
                if (!p.ContainsData(SaveGuardKey)) p.SetData(SaveGuardKey, p.IsDisabledPendingTrashRemoval);
                p.IsDisabledPendingTrashRemoval = true;
                TShock.Log.ConsoleError($"[GameplaySettings] SSC 玩家同步失败 ({p.Index}): {error.Message}");
            }
        }
    }
}
