using System;
using System.Collections.Generic;
using System.Data;
using System.Linq;
using Newtonsoft.Json.Linq;
using Terraria;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebBase
{
    /// <summary>
    /// 玩家数据文档：{ account, stats, inventory } 的构建与 patch 落库。
    ///
    /// 文档契约（对前端稳定）：
    ///   account   - Users 表账号信息（id/username/group/registered/lastAccess/uuid/knownIPs，只读）
    ///   stats     - SSC 属性（PlayerData 可编辑字段，白名单见 StatsWhitelist）
    ///   inventory - 全量槽位数组（slot 0..NetItem.MaxInventory-1，每项 {slot,netID,prefix,stack,favorited}）
    ///
    /// patch 规则（RFC 6902 子集，见 JsonPatch.cs）：
    ///   /stats/*        允许（int/bool 字段）
    ///   /inventory/&lt;slot&gt;/netID|prefix|stack|favorited   允许
    ///   /inventory/&lt;slot&gt;  允许（replace 整格 / remove 清空格子）
    ///   /account/*      禁止（只读）
    /// </summary>
    public static class PlayerDocument
    {
        // ── stats 白名单：key → (DB 列名, 类型) ──
        private static readonly Dictionary<string, (string DbCol, string Type)> StatsWhitelist = new()
        {
            { "maxHealth",        ("MaxHealth", "int") },
            { "maxMana",          ("MaxMana", "int") },
            { "health",           ("Health", "int") },
            { "mana",             ("Mana", "int") },
            { "questsCompleted",  ("QuestsCompleted", "int") },
            { "extraSlot",        ("ExtraSlot", "bool") },
            { "unlockedBiomeTorches", ("UnlockedBiomeTorches", "bool") },
            { "ateArtisanBread",  ("AteArtisanBread", "bool") },
            { "usedAegisCrystal", ("UsedAegisCrystal", "bool") },
            { "usedAegisFruit",   ("UsedAegisFruit", "bool") },
            { "usedArcaneCrystal",("UsedArcaneCrystal", "bool") },
            { "usedGalaxyPearl",  ("UsedGalaxyPearl", "bool") },
            { "usedGummyWorm",    ("UsedGummyWorm", "bool") },
            { "usedAmbrosia",     ("UsedAmbrosia", "bool") },
            { "unlockedSuperCart",("UnlockedSuperCart", "bool") },
            { "enabledSuperCart", ("EnabledSuperCart", "bool") },
        };

        /// <summary>
        /// 构建玩家完整文档（在线读内存 / 离线读 DB）。
        ///
        /// 只要账号存在就**一定返回文档**：没有 SSC 角色数据时回 { account, exists:false }，
        /// 不带 stats/inventory，由前端在原位显示提示。
        ///
        /// 为什么不能返回 null（旧版行为，见 UserDetailView.vue:2713 的 statsError 分支）：
        /// 旧版详情页的账号信息（用户名/用户组/UUID/注册时间/最后访问/已知 IP）与全部管理操作
        /// 从来不受"有没有角色数据"影响，只有「角色属性」「背包」两区各自显示一句错误。
        /// 早先这里 return null，REST 层随即回 404，前端整页被替换成"找不到角色数据（该玩家无 SSC 角色）"，
        /// 连账号信息一起消失——注册了但还没进过服的账号（非常常见）点进去就是一片报错。
        /// </summary>
        public static JObject? BuildDocument(UserAccount account)
        {
            var doc = new JObject();

            // ── account（只读展示）──
            var devices = new AccountDevices([account.ID]).Lookup(account.ID, account.Name, account.UUID);
            var acc = new JObject
            {
                ["id"] = account.ID,
                ["username"] = account.Name,
                ["group"] = account.Group,
                ["registered"] = account.Registered,       // TShock 存 unix epoch 字符串，原样返回由前端格式化
                ["lastAccess"] = account.LastAccessed,
                ["uuid"] = devices?.LastOrDefault() ?? "",
                ["uuids"] = new JArray(devices ?? Array.Empty<string>()),
                ["devicesAvailable"] = devices != null,
                ["knownIPs"] = SplitKnownIps(account.KnownIps),
            };
            doc["account"] = acc;

            // ── stats + inventory ──
            var onlinePlayer = UserAccountHelper.FindOnlinePlayerByAccount(account.Name);
            if (onlinePlayer != null)
            {
                doc["stats"] = BuildStatsFromMemory(onlinePlayer);
                doc["inventory"] = BuildInventoryFromMemory(onlinePlayer);
                doc["source"] = "memory";
                doc["online"] = true;
                doc["exists"] = true;
                return doc;
            }

            var data = TShock.CharacterDB.GetPlayerData(null, account.ID);
            if (data == null || !data.exists)
            {
                // 无 SSC 角色数据：账号信息照常返回，只是没有 stats/inventory
                doc["source"] = "none";
                doc["online"] = false;
                doc["exists"] = false;
                return doc;
            }

            doc["stats"] = BuildStatsFromData(data);
            doc["inventory"] = BuildInventoryFromData(data);
            doc["source"] = "database";
            doc["online"] = false;
            doc["exists"] = true;
            return doc;
        }

        /// <summary>
        /// 应用 patch ops 到文档并落库、同步客户端；返回 { document, applied }。
        /// 校验失败/落库异常抛 PatchException / Exception（上层转 400/500）。
        /// </summary>
        public static (JObject Document, int Applied) ApplyAndSave(UserAccount account, JArray ops)
        {
            if (TsWeb.Identity.DimensionAccountDirectory.SharedCharacters)
                throw new PatchException("共享存档请在维度中心修改");
            // 在线先同步内存→DB（避免内存态与 DB 不一致导致误覆盖）
            var onlinePlayer = UserAccountHelper.FindOnlinePlayerByAccount(account.Name);
            if (onlinePlayer != null)
            {
                onlinePlayer.PlayerData.CopyCharacter(onlinePlayer);
                if (!TShock.CharacterDB.InsertPlayerData(onlinePlayer)) throw new InvalidOperationException("保存在线角色失败");
            }

            // 构建当前文档（现在内存已同步，读 DB 即可，但为了在线玩家读内存最新态仍走 BuildDocument）
            // exists=false（无 SSC 角色）时不能 patch：没有行可写，ops 里的 /stats/* 会找不到路径。
            // 提示要指路：想给没角色的账号写一份存档，走 PLR 导入（PlayerTransfer.WriteCharacterData 会 INSERT）。
            var doc = BuildDocument(account);
            if (doc == null || doc["exists"]?.Value<bool>() != true)
                throw new PatchException("找不到角色数据（该玩家无 SSC 角色），无法直接编辑属性；可用「PLR 存档」导入一份存档来创建角色");

            // 校验路径白名单（在应用前整体校验，避免半应用）
            ValidateOps(ops);

            // 应用
            JsonPatch.Apply(doc, ops);

            // 同一条 UPDATE 提交所有变动，避免属性已更新而背包写入失败。
            var updates = new List<string>();
            var values = new List<object>();
            if (ops.Any(op => ((string?)op["path"])?.StartsWith("/stats/") == true))
                AppendStats(doc["stats"] as JObject, updates, values);
            if (ops.Any(op => ((string?)op["path"])?.StartsWith("/inventory/") == true))
                AppendInventory(doc["inventory"] as JArray, updates, values);
            if (updates.Count == 0) throw new PatchException("未提供可写入的角色数据");
            string sql = "UPDATE tsCharacter SET " + string.Join(", ", updates) + " WHERE Account = @" + values.Count;
            values.Add(account.ID);
            if (TShock.DB.Query(sql, values.ToArray()) != 1) throw new InvalidOperationException("角色更新失败");

            // 在线 → 从 DB 重新加载并同步客户端
            if (onlinePlayer != null)
            {
                onlinePlayer.PlayerData = TShock.CharacterDB.GetPlayerData(onlinePlayer, account.ID);
                onlinePlayer.PlayerData.RestoreCharacter(onlinePlayer);
            }

            return (doc, ops.Count);
        }

        // ═══════════════ 白名单校验 ═══════════════

        private static void ValidateOps(JArray ops)
        {
            foreach (var opToken in ops)
            {
                if (opToken is not JObject op)
                    throw new PatchException("每个操作必须是对象 { op, path, value }");
                var path = (string?)op["path"] ?? "";
                var tokens = path.Split('/').Where(t => t.Length > 0).ToList();
                if (tokens.Count == 0)
                    throw new PatchException("path 不能指向根文档");

                switch (tokens[0])
                {
                    case "stats":
                        if (tokens.Count != 2 || !StatsWhitelist.ContainsKey(tokens[1]))
                            throw new PatchException($"stats 白名单外字段: {path}");
                        break;
                    case "inventory":
                        ValidateInventoryPath(tokens, path);
                        break;
                    default:
                        throw new PatchException($"禁止修改的域: /{tokens[0]}（仅允许 stats/inventory）");
                }
            }
        }

        private static void ValidateInventoryPath(List<string> tokens, string path)
        {
            if (tokens.Count < 2)
                throw new PatchException($"inventory 路径必须包含槽位: {path}");
            if (!int.TryParse(tokens[1], out int slot) || slot < 0 || slot >= NetItem.MaxInventory)
                throw new PatchException($"槽位越界: {tokens[1]}（0-{NetItem.MaxInventory - 1}）");

            if (tokens.Count == 2)
            {
                // /inventory/<slot> 整格：仅 replace（整格替换）/ remove（清空）
                return;
            }
            if (tokens.Count == 3)
            {
                var field = tokens[2];
                if (field is not ("netID" or "prefix" or "stack" or "favorited"))
                    throw new PatchException($"inventory 字段白名单外: {path}");
                return;
            }
            throw new PatchException($"inventory 路径过深: {path}");
        }

        // ═══════════════ 落库 ═══════════════

        private static void AppendStats(JObject? stats, List<string> updates, List<object> values)
        {
            if (stats == null) return;
            int i = values.Count;

            foreach (var kvp in StatsWhitelist)
            {
                var token = stats[kvp.Key];
                if (token == null) continue;
                if (kvp.Value.Type == "int")
                {
                    if (token.Type != JTokenType.Integer) throw new PatchException($"/stats/{kvp.Key} 需要整数");
                    updates.Add($"{kvp.Value.DbCol} = @{i}");
                    values.Add(token.Value<int>());
                }
                else
                {
                    if (token.Type != JTokenType.Boolean) throw new PatchException($"/stats/{kvp.Key} 需要布尔");
                    updates.Add($"{kvp.Value.DbCol} = @{i}");
                    values.Add(token.Value<bool>() ? 1 : 0);
                }
                i++;
            }
        }

        private static void AppendInventory(JArray? inventory, List<string> updates, List<object> values)
        {
            if (inventory == null) return;
            var slots = new string[NetItem.MaxInventory];
            for (int s = 0; s < NetItem.MaxInventory; s++)
            {
                var token = inventory.FirstOrDefault(t => t is JObject jo && (int?)jo["slot"] == s);
                if (token is not JObject item)
                {
                    slots[s] = "0,0,0,0";
                    continue;
                }
                int netID = (int?)item["netID"] ?? 0;
                int prefix = (int?)item["prefix"] ?? 0;
                int stack = (int?)item["stack"] ?? 0;
                int fav = (bool?)item["favorited"] == true ? 1 : 0;
                slots[s] = $"{netID},{stack},{prefix},{fav}";
            }
            updates.Add("Inventory = @" + values.Count);
            values.Add(string.Join("~", slots));
        }

        // ═══════════════ 文档构建（stats）══════════════

        private static JObject BuildStatsFromMemory(TSPlayer p)
        {
            var t = p.TPlayer;
            return new JObject
            {
                ["maxHealth"] = t.statLifeMax,
                ["health"] = t.statLife,
                ["maxMana"] = t.statManaMax,
                ["mana"] = t.statMana,
                ["questsCompleted"] = t.anglerQuestsFinished,
                ["extraSlot"] = t.extraAccessory,
                ["unlockedBiomeTorches"] = t.unlockedBiomeTorches,
                ["ateArtisanBread"] = t.ateArtisanBread,
                ["usedAegisCrystal"] = t.usedAegisCrystal,
                ["usedAegisFruit"] = t.usedAegisFruit,
                ["usedArcaneCrystal"] = t.usedArcaneCrystal,
                ["usedGalaxyPearl"] = t.usedGalaxyPearl,
                ["usedGummyWorm"] = t.usedGummyWorm,
                ["usedAmbrosia"] = t.usedAmbrosia,
                ["unlockedSuperCart"] = t.unlockedSuperCart,
                ["enabledSuperCart"] = t.enabledSuperCart,
            };
        }

        private static JObject BuildStatsFromData(PlayerData d)
        {
            return new JObject
            {
                ["maxHealth"] = d.maxHealth,
                ["health"] = d.health,
                ["maxMana"] = d.maxMana,
                ["mana"] = d.mana,
                ["questsCompleted"] = d.questsCompleted,
                ["extraSlot"] = d.extraSlot == 1,
                ["unlockedBiomeTorches"] = d.unlockedBiomeTorches == 1,
                ["ateArtisanBread"] = d.ateArtisanBread == 1,
                ["usedAegisCrystal"] = d.usedAegisCrystal == 1,
                ["usedAegisFruit"] = d.usedAegisFruit == 1,
                ["usedArcaneCrystal"] = d.usedArcaneCrystal == 1,
                ["usedGalaxyPearl"] = d.usedGalaxyPearl == 1,
                ["usedGummyWorm"] = d.usedGummyWorm == 1,
                ["usedAmbrosia"] = d.usedAmbrosia == 1,
                ["unlockedSuperCart"] = d.unlockedSuperCart == 1,
                ["enabledSuperCart"] = d.enabledSuperCart == 1,
            };
        }

        // ═══════════════ 文档构建（inventory，移植旧 GetPlayerInv 全量区段）══════════════

        private static JArray BuildInventoryFromMemory(TSPlayer player)
        {
            var result = new Dictionary<int, JObject>();
            var t = player.TPlayer;

            void Put(int slot, Item item)
            {
                result[slot] = new JObject
                {
                    ["slot"] = slot,
                    ["netID"] = item.type,
                    ["prefix"] = item.prefix,
                    ["stack"] = item.stack,
                    ["favorited"] = item.favorited,
                };
            }

            for (int i = 0; i < 50; i++) Put(i, t.inventory[i]);            // 主背包 0-49
            for (int i = 0; i < 4; i++) Put(50 + i, t.inventory[50 + i]);   // 弹药 50-53
            for (int i = 0; i < 4; i++) Put(54 + i, t.inventory[54 + i]);   // 装饰弹药 54-57
            Put(58, t.inventory[58]);                                        // 手持栏 58
            for (int i = 0; i < 10; i++) Put(59 + i, t.armor[i]);           // 护甲 59-68
            for (int i = 0; i < 10; i++) Put(69 + i, t.armor[10 + i]);      // 时装 69-78
            for (int i = 0; i < 10; i++) Put(79 + i, t.dye[i]);             // 染料 79-88
            for (int i = 0; i < NetItem.MiscEquipSlots; i++) Put(89 + i, t.miscEquips[i]); // 饰品栏 89-93
            for (int i = 0; i < NetItem.MiscDyeSlots; i++) Put(94 + i, t.miscDyes[i]);     // 饰品染料 94-98
            for (int i = 0; i < NetItem.PiggySlots; i++) Put(99 + i, t.bank.item[i]);      // 猪猪 99-138
            for (int i = 0; i < NetItem.SafeSlots; i++) Put(139 + i, t.bank2.item[i]);     // 保险箱 139-178
            Put(179, t.trashItem);                                             // 垃圾桶 179
            for (int i = 0; i < NetItem.ForgeSlots; i++) Put(180 + i, t.bank3.item[i]);   // 熔炉 180-219
            for (int i = 0; i < NetItem.VoidSlots; i++) Put(220 + i, t.bank4.item[i]);    // 虚空 220-259
            for (int i = 0; i < 10; i++) Put(260 + i, t.Loadouts[0].Armor[i]);            // 方案1 护甲 260-269
            for (int i = 0; i < 10; i++) Put(270 + i, t.Loadouts[0].Armor[10 + i]);       // 方案1 时装 270-279
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++) Put(280 + i, t.Loadouts[0].Dye[i]); // 方案1 染料 280-289
            for (int i = 0; i < 10; i++) Put(290 + i, t.Loadouts[1].Armor[i]);            // 方案2 290-299
            for (int i = 0; i < 10; i++) Put(300 + i, t.Loadouts[1].Armor[10 + i]);       // 300-309
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++) Put(310 + i, t.Loadouts[1].Dye[i]); // 310-319
            for (int i = 0; i < 10; i++) Put(320 + i, t.Loadouts[2].Armor[i]);            // 方案3 320-329
            for (int i = 0; i < 10; i++) Put(330 + i, t.Loadouts[2].Armor[10 + i]);       // 330-339
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++) Put(340 + i, t.Loadouts[2].Dye[i]); // 340-349

            return ToFullArray(result);
        }

        private static JArray BuildInventoryFromData(PlayerData d)
        {
            var result = new Dictionary<int, JObject>();

            void Put(int slot, NetItem item)
            {
                result[slot] = new JObject
                {
                    ["slot"] = slot,
                    ["netID"] = item.NetId,
                    ["prefix"] = item.PrefixId,
                    ["stack"] = item.Stack,
                    ["favorited"] = item.Favorited,
                };
            }

            for (int i = 0; i < 50; i++) Put(i, d.inventory[i]);
            for (int i = 0; i < 4; i++) Put(50 + i, d.inventory[50 + i]);
            for (int i = 0; i < 4; i++) Put(54 + i, d.inventory[54 + i]);
            Put(58, d.inventory[58]);
            for (int i = 0; i < 10; i++) Put(59 + i, d.inventory[59 + i]);
            for (int i = 0; i < 10; i++) Put(69 + i, d.inventory[69 + i]);
            for (int i = 0; i < 10; i++) Put(79 + i, d.inventory[79 + i]);
            for (int i = 0; i < NetItem.MiscEquipSlots; i++) Put(89 + i, d.inventory[89 + i]);
            for (int i = 0; i < NetItem.MiscDyeSlots; i++) Put(94 + i, d.inventory[94 + i]);
            for (int i = 0; i < NetItem.PiggySlots; i++) Put(99 + i, d.inventory[99 + i]);
            for (int i = 0; i < NetItem.SafeSlots; i++) Put(139 + i, d.inventory[139 + i]);
            Put(179, d.inventory[179]);
            for (int i = 0; i < NetItem.ForgeSlots; i++) Put(180 + i, d.inventory[180 + i]);
            for (int i = 0; i < NetItem.VoidSlots; i++) Put(220 + i, d.inventory[220 + i]);
            for (int i = 0; i < 10; i++) Put(260 + i, d.inventory[260 + i]);
            for (int i = 0; i < 10; i++) Put(270 + i, d.inventory[270 + i]);
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++) Put(280 + i, d.inventory[280 + i]);
            for (int i = 0; i < 10; i++) Put(290 + i, d.inventory[290 + i]);
            for (int i = 0; i < 10; i++) Put(300 + i, d.inventory[300 + i]);
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++) Put(310 + i, d.inventory[310 + i]);
            for (int i = 0; i < 10; i++) Put(320 + i, d.inventory[320 + i]);
            for (int i = 0; i < 10; i++) Put(330 + i, d.inventory[330 + i]);
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++) Put(340 + i, d.inventory[340 + i]);

            return ToFullArray(result);
        }

        /// <summary>补全 0..MaxInventory-1 全部槽位（缺失槽位 = 空格子），保证文档数组长度恒定。</summary>
        private static JArray ToFullArray(Dictionary<int, JObject> result)
        {
            var arr = new JArray();
            for (int i = 0; i < NetItem.MaxInventory; i++)
            {
                arr.Add(result.TryGetValue(i, out var item) ? item : new JObject
                {
                    ["slot"] = i, ["netID"] = 0, ["prefix"] = 0, ["stack"] = 0, ["favorited"] = false
                });
            }
            return arr;
        }

        private static JArray SplitKnownIps(string? knownIps)
        {
            var arr = new JArray();
            if (string.IsNullOrEmpty(knownIps)) return arr;
            try
            {
                var list = Newtonsoft.Json.JsonConvert.DeserializeObject<List<string>>(knownIps);
                if (list != null) foreach (var ip in list) arr.Add(ip);
            }
            catch { /* 忽略解析失败 */ }
            return arr;
        }
    }
}
