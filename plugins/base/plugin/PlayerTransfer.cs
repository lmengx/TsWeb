using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Xna.Framework;
using Rests;
using Terraria;
using Terraria.ID;
using Terraria.IO;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebBase
{
    /// <summary>
    /// 玩家角色（.plr）导入导出（移植自旧版 plugin/PlayerTransfer.cs，命名空间由 TShockData 改为 TsWebBase）。
    ///
    /// 为什么需要这套端点：SSC 模式下角色是 tsCharacter 表里的一行，磁盘上根本没有 .plr 文件，
    /// 于是"备份某人的角色""把角色搬到另一台服""误删后恢复"全都做不了。
    /// 这里在两个世界之间搭桥：库里的那一行 &lt;-&gt; 一个真正的 .plr 文件。
    ///
    /// 导出链：tsCharacter(DB) → PlayerData → Player → .plr
    ///   to=server   → 落到服务端 PlayerExports/&lt;世界名&gt;/&lt;玩家名&gt;.plr
    ///   to=download → 回 base64（前端直接下载，或转存到宿主的"后端目录"）
    /// 目录沿用旧版约定（TShock.SavePath/PlayerExports/&lt;世界名&gt;/），这样旧服上已经导出的存量文件仍能被
    /// export-list 列出并导入。注意：旧版还有一条游戏内聊天命令 /export（旧 plugin/ServerTools.cs:302-456）
    /// 读写同一个目录，本插件**没有移植它**（全仓无 ExportPlayer 类）——存档目录本身仍然通用。
    /// 导入链：.plr → Player.LoadPlayer() → PlayerData → 覆盖写 tsCharacter；该玩家若在线，同步推回客户端使改动立即生效。
    ///
    /// 参数：目标玩家统一叫 player，同时兼容旧前端的 username（player 优先）。
    /// 端点（全部 data.rest.invsee）：
    ///   GET  /data/base/players/export?player=&amp;to=download|server
    ///   GET  /data/base/players/export-all
    ///   GET  /data/base/players/export-list
    ///   POST /data/base/players/import?player=&amp;plrBase64=
    ///   GET  /data/base/players/import-from-server?player=&amp;path=
    ///   GET  /data/base/players/has-character?player=
    /// </summary>
    public static class PlayerTransfer
    {
        /// <summary>
        /// 服务端导出根目录（与 /export 聊天命令共用）。
        /// 只在第一次真正调用本类方法时才求值（静态字段），所以热重载时拿到的一定是当次运行的 TShock.SavePath。
        /// </summary>
        private static readonly string ExportRoot = Path.Combine(TShock.SavePath, "PlayerExports");

        /// <summary>
        /// .plr 体积上限 50MB。
        /// 与 JS 半 plugins/base/plrStore.js 的 MAX_PLR_BYTES 保持一致：两侧都不接受"空文件"和"超大文件"，
        /// 免得出现"后端收了、DLL 拒了"这种前后不一致的报错。
        /// </summary>
        private const int MaxPlrBytes = 50 * 1024 * 1024;

        // ═══════════════════════════════════════════════════════════
        // 导出 REST
        // ═══════════════════════════════════════════════════════════

        /// <summary>
        /// GET /data/base/players/export?player=X&amp;to=download|server
        /// 导出单个玩家角色：to=download 回 base64；to=server 存到服务端 PlayerExports/。
        /// </summary>
        public static object ExportRest(RestRequestArgs args)
        {
            var username = PlayerParam(args);
            var to = BasePlugin.Param(args, "to");
            if (string.IsNullOrWhiteSpace(to)) to = "download";

            // 缺参和"查不到"要分开报：前端据此区分"你少传了参数"和"这个人没有角色"
            if (username == null)
                return new RestObject("400") { { "error", "参数 player 为必填" } };

            try
            {
                var player = BuildPlayerForUser(username, out var account);
                if (player == null || account == null)
                    return new RestObject("404") { { "error", $"未找到玩家 {username} 或该玩家没有角色数据" } };

                if (to.Equals("server", StringComparison.OrdinalIgnoreCase))
                {
                    string dir = WorldExportDir();
                    Directory.CreateDirectory(dir);
                    string filePath = Path.Combine(dir, $"{FormatFileName(account.Name)}.plr");
                    if (!ExportPlayerFile(player, filePath))
                        return new RestObject("500") { { "error", "导出到服务端失败" } };

                    return new RestObject
                    {
                        { "response", "已导出到服务端" },
                        { "success", true },
                        { "username", account.Name },
                        { "path", filePath },
                        { "filename", Path.GetFileName(filePath) },
                    };
                }

                // to=download：先写临时文件再读回 base64。
                // 为什么绕这一圈：.plr 的序列化入口只认"文件路径"（Player.InternalSavePlayerFile），
                // 没有内存流版本，所以必须落一次盘；用临时文件 + finally 删除，避免污染 PlayerExports。
                string tmp = Path.Combine(Path.GetTempPath(), $"tsweb_export_{Guid.NewGuid():N}.plr");
                try
                {
                    if (!ExportPlayerFile(player, tmp))
                        return new RestObject("500") { { "error", "导出失败（数据残缺）" } };

                    byte[] bytes = File.ReadAllBytes(tmp);
                    return new RestObject
                    {
                        { "response", "导出成功" },
                        { "success", true },
                        { "username", account.Name },
                        { "filename", $"{FormatFileName(account.Name)}.plr" },
                        { "base64", Convert.ToBase64String(bytes) },
                        { "size", bytes.Length },
                    };
                }
                finally
                {
                    // 清理失败不该让整个导出报错（文件已在系统临时区，交给系统回收）
                    try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 导出角色失败: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/base/players/export-all
        /// 把所有有角色数据的玩家批量导出到服务端 PlayerExports/&lt;世界名&gt;/，返回文件清单与成功/失败计数。
        /// </summary>
        public static object ExportAllRest(RestRequestArgs args)
        {
            try
            {
                // 以 tsCharacter 为准枚举"有角色的人"：注册了但没进过服的账号没有角色可导，
                // 直接遍历 Users 表会导出一堆空角色，也会让 exported/failed 的统计失去意义。
                var accounts = new List<UserAccount>();
                using (var queryResult = TShock.DB.QueryReader("SELECT DISTINCT Account FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters))
                {
                    while (queryResult.Read())
                    {
                        int accountId = queryResult.Get<int>("Account");
                        var user = TShock.UserAccounts.GetUserAccountByID(accountId);
                        if (user != null)
                            accounts.Add(user);
                    }
                }

                string dir = WorldExportDir();

                if (accounts.Count == 0)
                    return new RestObject
                    {
                        { "response", "没有可导出的角色数据" },
                        { "success", true },
                        { "files", new List<object>() },
                        { "exported", 0 },
                        { "failed", 0 },
                        { "dir", dir },
                    };

                Directory.CreateDirectory(dir);

                var files = new List<object>();
                int exported = 0, failed = 0;
                foreach (var one in accounts)
                {
                    try
                    {
                        // 在线玩家优先用内存里的 TPlayer（比 DB 新：DB 是登出/定时落库的），
                        // 离线才从 tsCharacter 重建。
                        var online = UserAccountHelper.FindOnlinePlayerByAccount(one.Name);
                        var player = online != null ? online.TPlayer : BuildPlayerForUser(one.Name, out _);
                        if (player == null)
                        {
                            failed++;
                            continue;
                        }

                        string filePath = Path.Combine(dir, $"{FormatFileName(one.Name)}.plr");
                        if (ExportPlayerFile(player, filePath))
                        {
                            exported++;
                            files.Add(new Dictionary<string, object>
                            {
                                { "name", one.Name },
                                { "filename", Path.GetFileName(filePath) },
                                { "size", new FileInfo(filePath).Length },
                            });
                        }
                        else
                        {
                            failed++;
                        }
                    }
                    catch
                    {
                        // 单个玩家导出失败（损坏的槽位数据等）不该中断整批；计入 failed 继续跑
                        failed++;
                    }
                }

                TShock.Log.ConsoleInfo($"[Base] 批量导出角色完成: 成功 {exported}，失败 {failed}（{dir}）");
                return new RestObject
                {
                    { "response", $"批量导出完成：成功 {exported}，失败 {failed}" },
                    { "success", true },
                    { "files", files },
                    { "exported", exported },
                    { "failed", failed },
                    { "dir", dir },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 批量导出角色失败: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/base/players/export-list
        /// 列出服务端 PlayerExports/&lt;世界名&gt;/ 下的 .plr 文件（供"从服务端文件导入"下拉）。
        /// </summary>
        public static object ListExportsRest(RestRequestArgs args)
        {
            try
            {
                string dir = WorldExportDir();
                var files = new List<object>();

                // 目录不存在不是错误：还没导出过任何角色而已，回空列表让前端显示"暂无文件"
                if (Directory.Exists(dir))
                {
                    files = Directory.GetFiles(dir, "*.plr")
                        .Select(f => new FileInfo(f))
                        .OrderByDescending(f => f.LastWriteTime)
                        .Select(f => (object)new Dictionary<string, object>
                        {
                            { "filename", f.Name },
                            { "size", f.Length },
                            // 用本地时间（与 Windows 资源管理器看到的一致），格式与 JS 半 plrStore.js 的 fmtTime 相同
                            { "lastModified", f.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss") },
                        })
                        .ToList();
                }

                return new RestObject
                {
                    { "success", true },
                    { "files", files },
                    { "dir", dir },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 列出导出文件失败: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ═══════════════════════════════════════════════════════════
        // 导入 REST
        // ═══════════════════════════════════════════════════════════

        /// <summary>
        /// POST /data/base/players/import（query/form: player + plrBase64）
        /// 用 base64 的 .plr 内容覆盖指定账号的角色数据（前端上传 / 从宿主"后端目录"导入都走这里）。
        /// </summary>
        public static object ImportRest(RestRequestArgs args)
        {
            var username = PlayerParam(args);
            var plrBase64 = BasePlugin.Param(args, "plrBase64");

            if (username == null || string.IsNullOrWhiteSpace(plrBase64))
                return new RestObject("400") { { "error", "参数 player 和 plrBase64 为必填" } };

            byte[] bytes;
            try
            {
                // Convert.FromBase64String 会自动跳过空白字符，所以带换行的 base64 也能收
                bytes = Convert.FromBase64String(plrBase64);
            }
            catch
            {
                return new RestObject("400") { { "error", "plrBase64 不是有效的 Base64" } };
            }

            if (bytes.Length == 0 || bytes.Length > MaxPlrBytes)
                return new RestObject("400") { { "error", "plr 文件内容为空或超过 50MB" } };

            string tmp = Path.Combine(Path.GetTempPath(), $"tsweb_import_{Guid.NewGuid():N}.plr");
            try
            {
                // 复用"从文件导入"这一条链：base64 先落临时文件，后续解析/写库逻辑与
                // import-from-server 完全一致，避免两套解析代码各自漂移。
                File.WriteAllBytes(tmp, bytes);
                return ImportFromFile(username, tmp);
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 导入角色失败: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
            finally
            {
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            }
        }

        /// <summary>
        /// GET /data/base/players/import-from-server?player=X&amp;path=Y
        /// 从服务端已存在的 .plr 文件导入（path 只接文件名，相对 PlayerExports/&lt;世界名&gt;/）。
        /// </summary>
        public static object ImportFromServerRest(RestRequestArgs args)
        {
            var username = PlayerParam(args);
            var fileName = BasePlugin.Param(args, "path");

            if (username == null || string.IsNullOrWhiteSpace(fileName))
                return new RestObject("400") { { "error", "参数 player 和 path 为必填" } };

            // 防路径穿越：只取文件名，并把反斜杠也当分隔符（Linux 上 Path.GetFileName 不认 '\\'，
            // 若不转换，"..\\..\\tshock.sqlite" 会原样当文件名从而逃出导出目录）。
            // 再强制 .plr 后缀：穿越串被削成裸文件名后，多数也会因后缀不符在这里被挡掉。
            string safeName = Path.GetFileName(fileName.Replace('\\', '/').Trim());
            if (string.IsNullOrEmpty(safeName) || !safeName.EndsWith(".plr", StringComparison.OrdinalIgnoreCase))
                return new RestObject("400") { { "error", "path 必须为 .plr 文件名" } };

            try
            {
                string dir = WorldExportDir();
                string fullPath = Path.Combine(dir, safeName);
                if (!File.Exists(fullPath))
                    return new RestObject("404") { { "error", $"文件不存在: {safeName}" } };

                return ImportFromFile(username, fullPath);
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 从服务端导入角色失败: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/base/players/has-character?player=X
        /// 某账号是否有角色数据（前端"只看有角色"筛选 / 批量导出前的勾选状态）。
        /// 账号不存在不算错误：如实回 exists=false + hasCharacter=false，前端才能正常显示"无账号"。
        /// </summary>
        public static object HasCharacterRest(RestRequestArgs args)
        {
            var username = PlayerParam(args);
            if (username == null)
                return new RestObject("400") { { "error", "参数 player 为必填" } };

            try
            {
                var account = UserAccountHelper.FindUserAccountByName(username);
                if (account == null)
                    return new RestObject
                    {
                        { "success", true },
                        { "hasCharacter", false },
                        { "exists", false },
                    };

                return new RestObject
                {
                    { "success", true },
                    { "hasCharacter", HasCharacterData(account.ID) },
                    { "exists", true },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 查询角色数据失败: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ═══════════════════════════════════════════════════════════
        // 导入核心
        // ═══════════════════════════════════════════════════════════

        /// <summary>从 .plr 文件导入到指定账号（覆盖 tsCharacter 里该账号的那一行）。</summary>
        private static object ImportFromFile(string username, string plrPath)
        {
            if (TsWeb.Identity.DimensionAccountDirectory.SharedCharacters) return new RestObject("409") { { "error", "该服使用中心共享存档，请通过维度中心选择角色来源。" } };
            var account = UserAccountHelper.FindUserAccountByName(username);
            if (account == null)
                return new RestObject("404") { { "error", $"未找到账号 {username}" } };

            // 1. 加载 .plr → Player（cloudSave=false：只读本地路径，不碰云端存档）
            PlayerFileData? fileData = Player.LoadPlayer(plrPath, false);
            Player? player = fileData?.Player;

            // loadStatus 不是 Ok 说明文件坏了或版本比服务端新：
            // 这种情况必须挡在写库之前，否则会把一个残缺角色覆盖到玩家现成的存档上。
            if (player == null || player.loadStatus != StatusID.Ok)
            {
                string status = player?.loadStatus.ToString() ?? "UnknownError";
                return new RestObject("400") { { "error", $"plr 文件解析失败（{status}），文件可能已损坏或版本过新" } };
            }

            // 2. Player → PlayerData；3. 覆盖写库
            PlayerData data = BuildPlayerDataFromPlayer(player);
            if (!WriteCharacterData(account, data))
                return new RestObject("500") { { "error", "写入角色数据库失败" } };

            // 4. 该玩家在线的话，把新数据推回客户端（否则他要重进服务器才生效）
            SyncOnlinePlayer(account);

            TShock.Log.ConsoleInfo($"[Base] 已导入角色数据: {account.Name} <- {Path.GetFileName(plrPath)}");
            return new RestObject
            {
                { "response", $"已从 {Path.GetFileName(plrPath)} 导入角色数据到 {account.Name}" },
                { "success", true },
                { "username", account.Name },
            };
        }

        /// <summary>
        /// 在线玩家同步：库里那一行已经被覆盖，重新拉一次并 RestoreCharacter 推给客户端。
        /// 顺带告知本人，避免管理员刚导完角色、玩家却以为是"装备凭空变了"。
        /// </summary>
        private static void SyncOnlinePlayer(UserAccount account)
        {
            try
            {
                var online = UserAccountHelper.FindOnlinePlayerByAccount(account.Name);
                if (online == null) return;

                online.PlayerData = TShock.CharacterDB.GetPlayerData(online, account.ID);
                online.PlayerData.RestoreCharacter(online);
                online.SendInfoMessage("[TSWeb] 管理员已导入新的角色数据，你的角色已更新。");
            }
            catch (Exception ex)
            {
                // 同步失败不回滚：数据已经写进库里了，玩家重进服务器依然能拿到新角色，
                // 所以这里只记日志，不让整个导入请求报错（否则用户会以为"没导进去"而重复导入）。
                TShock.Log.ConsoleError($"[Base] 在线玩家同步角色失败: {ex}");
            }
        }

        // ═══════════════════════════════════════════════════════════
        // Player ↔ PlayerData 双向转换
        // ═══════════════════════════════════════════════════════════

        /// <summary>
        /// Player → PlayerData（字段映射与 PlayerData.CopyCharacter 一致）。
        /// 为什么不直接用 CopyCharacter：那个方法的入参是 TSPlayer，且会连 Account/权限等一起处理；
        /// 这里只想要"一份可写库的角色数据"，所以照样逐字段搬，并且用 new PlayerData(false)
        /// 避开"初始物品"填充（我们要覆盖全部槽位，预填纯属白做）。
        /// </summary>
        private static PlayerData BuildPlayerDataFromPlayer(Player p)
        {
            var data = new PlayerData(false)
            {
                // 血量下限 1：库里出现 0 血会让玩家一进服就死，老版本 TShock 也这么兜底
                health = p.statLife > 0 ? p.statLife : 1,
                maxHealth = p.statLifeMax,
                mana = p.statMana,
                maxMana = p.statManaMax,
                spawnX = p.SpawnX,
                spawnY = p.SpawnY,
                extraSlot = p.extraAccessory ? 1 : 0,
                skinVariant = p.skinVariant,
                hair = p.hair,
                hairDye = p.hairDye,
                hairColor = p.hairColor,
                pantsColor = p.pantsColor,
                shirtColor = p.shirtColor,
                underShirtColor = p.underShirtColor,
                shoeColor = p.shoeColor,
                hideVisuals = p.hideVisibleAccessory,
                skinColor = p.skinColor,
                eyeColor = p.eyeColor,
                questsCompleted = p.anglerQuestsFinished,
                usingBiomeTorches = p.UsingBiomeTorches ? 1 : 0,
                happyFunTorchTime = p.happyFunTorchTime ? 1 : 0,
                unlockedBiomeTorches = p.unlockedBiomeTorches ? 1 : 0,
                currentLoadoutIndex = p.CurrentLoadoutIndex,
                ateArtisanBread = p.ateArtisanBread ? 1 : 0,
                usedAegisCrystal = p.usedAegisCrystal ? 1 : 0,
                usedAegisFruit = p.usedAegisFruit ? 1 : 0,
                usedArcaneCrystal = p.usedArcaneCrystal ? 1 : 0,
                usedGalaxyPearl = p.usedGalaxyPearl ? 1 : 0,
                usedGummyWorm = p.usedGummyWorm ? 1 : 0,
                usedAmbrosia = p.usedAmbrosia ? 1 : 0,
                unlockedSuperCart = p.unlockedSuperCart ? 1 : 0,
                enabledSuperCart = p.enabledSuperCart ? 1 : 0,
                deathsPVE = p.numberOfDeathsPVE,
                deathsPVP = p.numberOfDeathsPVP,
                voiceVariant = p.voiceVariant,
                voicePitchOffset = p.voicePitchOffset,
                team = p.team,
            };

            // 取引用只是为了让下面那一长串下标分区写起来短一些（Player 各槽位数组长度不等）
            Item[] inventory = p.inventory;
            Item[] armor = p.armor;
            Item[] dye = p.dye;
            Item[] miscEquips = p.miscEquips;
            Item[] miscDyes = p.miscDyes;
            Item[] piggy = p.bank.item;
            Item[] safe = p.bank2.item;
            Item[] forge = p.bank3.item;
            Item[] voidVault = p.bank4.item;
            Item trash = p.trashItem;
            Item[] loadout1Armor = p.Loadouts[0].Armor;
            Item[] loadout1Dye = p.Loadouts[0].Dye;
            Item[] loadout2Armor = p.Loadouts[1].Armor;
            Item[] loadout2Dye = p.Loadouts[1].Dye;
            Item[] loadout3Armor = p.Loadouts[2].Armor;
            Item[] loadout3Dye = p.Loadouts[2].Dye;

            // PlayerData.inventory 是一条扁平的 NetItem 数组，各区段的起止由 NetItem.*Index 给出，
            // 顺序与 TShock 的 SQL 完全一致（鸟枪换炮成别的顺序，导出的角色会串格）
            for (int i = 0; i < NetItem.MaxInventory; i++)
            {
                if (i < NetItem.InventoryIndex.Item2)
                    data.inventory[i] = (NetItem)inventory[i];
                else if (i < NetItem.ArmorIndex.Item2)
                    data.inventory[i] = (NetItem)armor[i - NetItem.ArmorIndex.Item1];
                else if (i < NetItem.DyeIndex.Item2)
                    data.inventory[i] = (NetItem)dye[i - NetItem.DyeIndex.Item1];
                else if (i < NetItem.MiscEquipIndex.Item2)
                    data.inventory[i] = (NetItem)miscEquips[i - NetItem.MiscEquipIndex.Item1];
                else if (i < NetItem.MiscDyeIndex.Item2)
                    data.inventory[i] = (NetItem)miscDyes[i - NetItem.MiscDyeIndex.Item1];
                else if (i < NetItem.PiggyIndex.Item2)
                    data.inventory[i] = (NetItem)piggy[i - NetItem.PiggyIndex.Item1];
                else if (i < NetItem.SafeIndex.Item2)
                    data.inventory[i] = (NetItem)safe[i - NetItem.SafeIndex.Item1];
                else if (i < NetItem.TrashIndex.Item2)
                    data.inventory[i] = (NetItem)trash;
                else if (i < NetItem.ForgeIndex.Item2)
                    data.inventory[i] = (NetItem)forge[i - NetItem.ForgeIndex.Item1];
                else if (i < NetItem.VoidIndex.Item2)
                    data.inventory[i] = (NetItem)voidVault[i - NetItem.VoidIndex.Item1];
                else if (i < NetItem.Loadout1Armor.Item2)
                    data.inventory[i] = (NetItem)loadout1Armor[i - NetItem.Loadout1Armor.Item1];
                else if (i < NetItem.Loadout1Dye.Item2)
                    data.inventory[i] = (NetItem)loadout1Dye[i - NetItem.Loadout1Dye.Item1];
                else if (i < NetItem.Loadout2Armor.Item2)
                    data.inventory[i] = (NetItem)loadout2Armor[i - NetItem.Loadout2Armor.Item1];
                else if (i < NetItem.Loadout2Dye.Item2)
                    data.inventory[i] = (NetItem)loadout2Dye[i - NetItem.Loadout2Dye.Item1];
                else if (i < NetItem.Loadout3Armor.Item2)
                    data.inventory[i] = (NetItem)loadout3Armor[i - NetItem.Loadout3Armor.Item1];
                else if (i < NetItem.Loadout3Dye.Item2)
                    data.inventory[i] = (NetItem)loadout3Dye[i - NetItem.Loadout3Dye.Item1];
            }

            return data;
        }

        /// <summary>
        /// 把 PlayerData 覆盖写入 tsCharacter（字段集与 TShock 的 InsertPlayerData / InsertSpecificPlayerData 完全一致）。
        ///
        /// 为什么不直接调 TShock.CharacterDB.InsertSpecificPlayerData：
        /// 它要求传进来的 TSPlayer 已登录（!player.IsLoggedIn 直接 return false），而这里要导的
        /// 往往是**离线账号**，拿不到已登录的 TSPlayer；且它会因 tshock.ignore.ssc 权限而静默跳过保存。
        /// 所以照抄它的 SQL 自己写，行为可控。
        /// </summary>
        private static bool WriteCharacterData(UserAccount account, PlayerData data)
        {
            try
            {
                // 与 TShock 一致：Inventory 列是 NetItem 的 ToString（netId,stack,prefix,favorited）用 "~" 连起来
                var invStr = string.Join("~", data.inventory);

                var db = TShock.DB;
                bool exists = HasCharacterData(account.ID);

                int rows;
                if (exists)
                {
                    // 参数占位符必须与 TShock 原版 UPDATE 逐字一致（@5 是 Account，spawnX=@6, spawnY=@7，
                    // 中间故意跳过 @5 就是为了对齐原版 SQL，改编号会让参数错位、写坏别人的存档）
                    rows = db.Query(
                        "UPDATE tsCharacter SET Health = @0, MaxHealth = @1, Mana = @2, MaxMana = @3, Inventory = @4, " +
                        "spawnX = @6, spawnY = @7, hair = @8, hairDye = @9, hairColor = @10, pantsColor = @11, " +
                        "shirtColor = @12, underShirtColor = @13, shoeColor = @14, hideVisuals = @15, skinColor = @16, " +
                        "eyeColor = @17, questsCompleted = @18, skinVariant = @19, extraSlot = @20, usingBiomeTorches = @21, " +
                        "happyFunTorchTime = @22, unlockedBiomeTorches = @23, currentLoadoutIndex = @24, ateArtisanBread = @25, " +
                        "usedAegisCrystal = @26, usedAegisFruit = @27, usedArcaneCrystal = @28, usedGalaxyPearl = @29, " +
                        "usedGummyWorm = @30, usedAmbrosia = @31, unlockedSuperCart = @32, enabledSuperCart = @33, " +
                        "deathsPVE = @34, deathsPVP = @35, voiceVariant = @36, voicePitchOffset = @37, team = @38 " +
                        "WHERE Account = @5;",
                        data.health, data.maxHealth, data.mana, data.maxMana, invStr,
                        account.ID, data.spawnX, data.spawnY,
                        data.hair ?? 0, data.hairDye,
                        TShock.Utils.EncodeColor(data.hairColor),
                        TShock.Utils.EncodeColor(data.pantsColor),
                        TShock.Utils.EncodeColor(data.shirtColor),
                        TShock.Utils.EncodeColor(data.underShirtColor),
                        TShock.Utils.EncodeColor(data.shoeColor),
                        TShock.Utils.EncodeBoolArray(data.hideVisuals),
                        TShock.Utils.EncodeColor(data.skinColor),
                        TShock.Utils.EncodeColor(data.eyeColor),
                        data.questsCompleted, data.skinVariant ?? 0, data.extraSlot ?? 0,
                        data.usingBiomeTorches, data.happyFunTorchTime, data.unlockedBiomeTorches,
                        data.currentLoadoutIndex, data.ateArtisanBread, data.usedAegisCrystal,
                        data.usedAegisFruit, data.usedArcaneCrystal, data.usedGalaxyPearl,
                        data.usedGummyWorm, data.usedAmbrosia, data.unlockedSuperCart,
                        data.enabledSuperCart, data.deathsPVE, data.deathsPVP,
                        data.voiceVariant ?? 0, data.voicePitchOffset ?? 0f, data.team);
                }
                else
                {
                    rows = db.Query(
                        "INSERT INTO tsCharacter (Account, Health, MaxHealth, Mana, MaxMana, Inventory, extraSlot, " +
                        "spawnX, spawnY, skinVariant, hair, hairDye, hairColor, pantsColor, shirtColor, underShirtColor, " +
                        "shoeColor, hideVisuals, skinColor, eyeColor, questsCompleted, usingBiomeTorches, happyFunTorchTime, " +
                        "unlockedBiomeTorches, currentLoadoutIndex, ateArtisanBread, usedAegisCrystal, usedAegisFruit, " +
                        "usedArcaneCrystal, usedGalaxyPearl, usedGummyWorm, usedAmbrosia, unlockedSuperCart, " +
                        "enabledSuperCart, deathsPVE, deathsPVP, voiceVariant, voicePitchOffset, team) " +
                        "VALUES (@0, @1, @2, @3, @4, @5, @6, @7, @8, @9, @10, @11, @12, @13, @14, @15, @16, @17, @18, " +
                        "@19, @20, @21, @22, @23, @24, @25, @26, @27, @28, @29, @30, @31, @32, @33, @34, @35, @36, @37, @38);",
                        account.ID, data.health, data.maxHealth, data.mana, data.maxMana, invStr,
                        data.extraSlot ?? 0, data.spawnX, data.spawnY, data.skinVariant ?? 0, data.hair ?? 0, data.hairDye,
                        TShock.Utils.EncodeColor(data.hairColor),
                        TShock.Utils.EncodeColor(data.pantsColor),
                        TShock.Utils.EncodeColor(data.shirtColor),
                        TShock.Utils.EncodeColor(data.underShirtColor),
                        TShock.Utils.EncodeColor(data.shoeColor),
                        TShock.Utils.EncodeBoolArray(data.hideVisuals),
                        TShock.Utils.EncodeColor(data.skinColor),
                        TShock.Utils.EncodeColor(data.eyeColor),
                        data.questsCompleted, data.usingBiomeTorches, data.happyFunTorchTime,
                        data.unlockedBiomeTorches, data.currentLoadoutIndex, data.ateArtisanBread,
                        data.usedAegisCrystal, data.usedAegisFruit, data.usedArcaneCrystal,
                        data.usedGalaxyPearl, data.usedGummyWorm, data.usedAmbrosia,
                        data.unlockedSuperCart, data.enabledSuperCart, data.deathsPVE, data.deathsPVP,
                        data.voiceVariant ?? 0, data.voicePitchOffset ?? 0f, data.team);
                }

                return rows > 0;
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 写入角色数据库失败: {ex}");
                return false;
            }
        }

        // ═══════════════════════════════════════════════════════════
        // 构建 Player（导出用）
        // ═══════════════════════════════════════════════════════════

        /// <summary>
        /// 按用户名构建用于导出的 Player：
        ///   在线 → 直接用它内存里的 TPlayer（最新态，玩家刚捡的东西也在里面）
        ///   离线 → 从 tsCharacter 的 PlayerData 重建
        /// 返回 null 表示"账号不存在"或"这个账号没有角色数据"（两种情况前端提示相同，故不细分）。
        /// </summary>
        private static Player? BuildPlayerForUser(string username, out UserAccount? account)
        {
            account = UserAccountHelper.FindUserAccountByName(username);
            if (account == null) return null;

            var online = UserAccountHelper.FindOnlinePlayerByAccount(account.Name);
            if (online != null) return online.TPlayer;

            if (!HasCharacterData(account.ID)) return null;

            return BuildPlayerFromData(account);
        }

        /// <summary>
        /// 离线账号：用 tsCharacter 里的 PlayerData 还原出一个可写盘的 Player。
        /// 这里传 null 给 GetPlayerData 是有依据的——该方法签名虽然收 TSPlayer，但实现里只用 acctid 查库，
        /// player 参数完全没被用到（TShock 的 PlayerData(TSPlayer) 构造甚至已标注 Obsolete:"The player argument is not used."）。
        /// 本仓库 PlayerDocument.cs 的离线分支也是这么调的。
        /// </summary>
        private static Player BuildPlayerFromData(UserAccount account)
        {
            var data = TShock.CharacterDB.GetPlayerData(null, account.ID);
            return CreatePlayerFromData(account.Name, data);
        }

        /// <summary>
        /// PlayerData → Player：把扁平 NetItem 数组按区段铺回 Player 的各个槽位数组。
        /// 注意 GetItemById 对未知 netID 会返回空气物品，且各槽位区段都要先做一次越界判断，
        /// 免得旧存档/异版本存档里的野 ID 把数组写崩。
        /// </summary>
        private static Player CreatePlayerFromData(string name, PlayerData? data)
        {
            // 没有角色数据时也回一个空 Player：调用方（BuildPlayerForUser）已先行判断过，
            // 这里的兜底只为"导出链路别抛异常"。
            if (data == null)
                return new Player { name = name };

            var player = new Player
            {
                name = name,
                statLife = data.health,
                statLifeMax = data.maxHealth,
                statMana = data.mana,
                statManaMax = data.maxMana,
                extraAccessory = data.extraSlot == 1,
                skinVariant = data.skinVariant ?? 0,
                hair = data.hair ?? 0,
                hairDye = data.hairDye,
                // 颜色字段在库里可能是 NULL（老账号），用白色兜底，避免导出一份黑乎乎的角色
                hairColor = data.hairColor ?? Color.White,
                pantsColor = data.pantsColor ?? Color.White,
                shirtColor = data.shirtColor ?? Color.White,
                underShirtColor = data.underShirtColor ?? Color.White,
                shoeColor = data.shoeColor ?? Color.White,
                skinColor = data.skinColor ?? Color.White,
                eyeColor = data.eyeColor ?? Color.White,
                anglerQuestsFinished = data.questsCompleted,
                UsingBiomeTorches = data.usingBiomeTorches == 1,
                happyFunTorchTime = data.happyFunTorchTime == 1,
                unlockedBiomeTorches = data.unlockedBiomeTorches == 1,
                ateArtisanBread = data.ateArtisanBread == 1,
                usedAegisCrystal = data.usedAegisCrystal == 1,
                usedAegisFruit = data.usedAegisFruit == 1,
                usedArcaneCrystal = data.usedArcaneCrystal == 1,
                usedGalaxyPearl = data.usedGalaxyPearl == 1,
                usedGummyWorm = data.usedGummyWorm == 1,
                usedAmbrosia = data.usedAmbrosia == 1,
                unlockedSuperCart = data.unlockedSuperCart == 1,
                enabledSuperCart = data.enabledSuperCart == 1,
                CurrentLoadoutIndex = data.currentLoadoutIndex,
            };

            // 新建 SSC 尚无外观数据时保留 Player 自带的可见性数组。
            if (data.hideVisuals != null)
                Array.Copy(data.hideVisuals, player.hideVisibleAccessory, Math.Min(data.hideVisuals.Length, player.hideVisibleAccessory.Length));
            if (data.inventory != null)
            {
                for (int i = 0; i < Math.Min(data.inventory.Length, NetItem.MaxInventory); i++)
                {
                    var invItem = data.inventory[i];
                    if (i < NetItem.InventoryIndex.Item2)
                    {
                        player.inventory[i] = TShock.Utils.GetItemById(invItem.NetId);
                        player.inventory[i].stack = invItem.Stack;
                        player.inventory[i].prefix = invItem.PrefixId;
                    }
                    else if (i < NetItem.ArmorIndex.Item2)
                    {
                        int num = i - NetItem.ArmorIndex.Item1;
                        if (num >= 0 && num < player.armor.Length)
                        {
                            player.armor[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.armor[num].stack = invItem.Stack;
                            player.armor[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.DyeIndex.Item2)
                    {
                        int num = i - NetItem.DyeIndex.Item1;
                        if (num >= 0 && num < player.dye.Length)
                        {
                            player.dye[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.dye[num].stack = invItem.Stack;
                            player.dye[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.MiscEquipIndex.Item2)
                    {
                        int num = i - NetItem.MiscEquipIndex.Item1;
                        if (num >= 0 && num < player.miscEquips.Length)
                        {
                            player.miscEquips[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.miscEquips[num].stack = invItem.Stack;
                            player.miscEquips[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.MiscDyeIndex.Item2)
                    {
                        int num = i - NetItem.MiscDyeIndex.Item1;
                        if (num >= 0 && num < player.miscDyes.Length)
                        {
                            player.miscDyes[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.miscDyes[num].stack = invItem.Stack;
                            player.miscDyes[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.PiggyIndex.Item2)
                    {
                        int num = i - NetItem.PiggyIndex.Item1;
                        if (num >= 0 && num < player.bank.item.Length)
                        {
                            player.bank.item[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.bank.item[num].stack = invItem.Stack;
                            player.bank.item[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.SafeIndex.Item2)
                    {
                        int num = i - NetItem.SafeIndex.Item1;
                        if (num >= 0 && num < player.bank2.item.Length)
                        {
                            player.bank2.item[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.bank2.item[num].stack = invItem.Stack;
                            player.bank2.item[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.TrashIndex.Item2)
                    {
                        player.trashItem = TShock.Utils.GetItemById(invItem.NetId);
                        player.trashItem.stack = invItem.Stack;
                        player.trashItem.prefix = invItem.PrefixId;
                    }
                    else if (i < NetItem.ForgeIndex.Item2)
                    {
                        int num = i - NetItem.ForgeIndex.Item1;
                        if (num >= 0 && num < player.bank3.item.Length)
                        {
                            player.bank3.item[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.bank3.item[num].stack = invItem.Stack;
                            player.bank3.item[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.VoidIndex.Item2)
                    {
                        int num = i - NetItem.VoidIndex.Item1;
                        if (num >= 0 && num < player.bank4.item.Length)
                        {
                            player.bank4.item[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.bank4.item[num].stack = invItem.Stack;
                            player.bank4.item[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.Loadout1Armor.Item2)
                    {
                        int num = i - NetItem.Loadout1Armor.Item1;
                        if (num >= 0 && num < player.Loadouts[0].Armor.Length)
                        {
                            player.Loadouts[0].Armor[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.Loadouts[0].Armor[num].stack = invItem.Stack;
                            player.Loadouts[0].Armor[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.Loadout1Dye.Item2)
                    {
                        int num = i - NetItem.Loadout1Dye.Item1;
                        if (num >= 0 && num < player.Loadouts[0].Dye.Length)
                        {
                            player.Loadouts[0].Dye[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.Loadouts[0].Dye[num].stack = invItem.Stack;
                            player.Loadouts[0].Dye[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.Loadout2Armor.Item2)
                    {
                        int num = i - NetItem.Loadout2Armor.Item1;
                        if (num >= 0 && num < player.Loadouts[1].Armor.Length)
                        {
                            player.Loadouts[1].Armor[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.Loadouts[1].Armor[num].stack = invItem.Stack;
                            player.Loadouts[1].Armor[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.Loadout2Dye.Item2)
                    {
                        int num = i - NetItem.Loadout2Dye.Item1;
                        if (num >= 0 && num < player.Loadouts[1].Dye.Length)
                        {
                            player.Loadouts[1].Dye[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.Loadouts[1].Dye[num].stack = invItem.Stack;
                            player.Loadouts[1].Dye[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.Loadout3Armor.Item2)
                    {
                        int num = i - NetItem.Loadout3Armor.Item1;
                        if (num >= 0 && num < player.Loadouts[2].Armor.Length)
                        {
                            player.Loadouts[2].Armor[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.Loadouts[2].Armor[num].stack = invItem.Stack;
                            player.Loadouts[2].Armor[num].prefix = invItem.PrefixId;
                        }
                    }
                    else if (i < NetItem.Loadout3Dye.Item2)
                    {
                        int num = i - NetItem.Loadout3Dye.Item1;
                        if (num >= 0 && num < player.Loadouts[2].Dye.Length)
                        {
                            player.Loadouts[2].Dye[num] = TShock.Utils.GetItemById(invItem.NetId);
                            player.Loadouts[2].Dye[num].stack = invItem.Stack;
                            player.Loadouts[2].Dye[num].prefix = invItem.PrefixId;
                        }
                    }
                }
            }

            return player;
        }

        /// <summary>
        /// 写 .plr 文件（与 TShock /export 命令相同的序列化路径）。
        ///
        /// 为什么这么啰嗦地手工拼 PlayerFileData：Player.InternalSavePlayerFile 只吃 PlayerFileData，
        /// 而 Path 是由 FileData._path 决定的（没有"路径"入参），所以必须自己填 _path / Metadata 等字段。
        /// Main.LocalFavoriteData.ClearEntry 是必须的：否则"收藏"标记会按本地收藏夹里的旧记录写进文件。
        /// </summary>
        private static bool ExportPlayerFile(Player player, string filePath)
        {
            if (player == null) return false;

            try
            {
                PlayerFileData data = new PlayerFileData();
                data.Metadata = FileMetadata.FromCurrentSettings(FileType.Player);
                data.Player = player;
                data._isCloudSave = false;
                FileData fileData = data;
                fileData._path = filePath;
                data.SetPlayTime(new TimeSpan(0));
                // 专用服务器不初始化客户端收藏数据。
                Main.LocalFavoriteData?.ClearEntry(data);

                if (string.IsNullOrEmpty(data.Path)) return false;

                string exportDir = Path.GetDirectoryName(data.Path)!;
                if (!Directory.Exists(exportDir))
                    Directory.CreateDirectory(exportDir);

                Player.InternalSavePlayerFile(data);
                return true;
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 导出 plr 文件错误: {ex}");
                return false;
            }
        }

        // ═══════════════════════════════════════════════════════════
        // 工具
        // ═══════════════════════════════════════════════════════════

        /// <summary>本次世界的导出子目录（与 /export 聊天命令共用）。</summary>
        private static string WorldExportDir()
            => Path.Combine(ExportRoot, FormatFileName(Main.worldName));

        /// <summary>tsCharacter 里是否已有该账号的行（= 该账号有 SSC 角色数据）。</summary>
        private static bool HasCharacterData(int accountId)
        {
            using var res = TShock.DB.QueryReader("SELECT Account FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters + " WHERE Account = @0", accountId);
            return res.Read();
        }

        /// <summary>
        /// 取"目标玩家"参数：新契约用 player，旧前端用的 username 仍然兼容（player 优先）。
        /// 为什么两个都认：cordis 前端发 player，旧版页面/脚本还在发 username，
        /// 同一台服务器上两代前端并存时，不该因为参数名不同就把请求判成 400。
        /// </summary>
        private static string? PlayerParam(RestRequestArgs args)
        {
            var name = BasePlugin.Param(args, "player");
            if (string.IsNullOrWhiteSpace(name))
                name = BasePlugin.Param(args, "username");
            return string.IsNullOrWhiteSpace(name) ? null : name;
        }

        /// <summary>
        /// 把世界名/玩家名里不能进文件名的字符换成 '-'（照搬旧版实现）。
        /// 必须做：世界名里出现 '/' 或 ':'（例如 "My/World"）会直接拼出一个不存在的目录层级，
        /// 导致导出报"目录不存在"或写到别处。
        /// </summary>
        private static string FormatFileName(string text)
        {
            for (int i = 0; i < text.Length; ++i)
            {
                bool flag = text[i] == '\\' || text[i] == '/' || text[i] == ':' || text[i] == '*' || text[i] == '?' || text[i] == '"' || text[i] == '<' || text[i] == '>' || text[i] == '|';
                if (flag)
                    text = text.Replace(text[i], '-');
            }
            return text;
        }
    }
}
