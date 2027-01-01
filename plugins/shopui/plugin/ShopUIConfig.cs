using System;
using System.Collections.Generic;
using System.IO;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using Terraria.ID;
using TShockAPI;

namespace TsWebShopUI
{
	/// <summary>
	/// ShopUI 可配置化 —— 配置数据类（属性名统一小写英文，JSON 文件与 REST 字段一致；
	/// TShock Rest 的 JavaScriptSerializer 不认 [JsonProperty]，故属性名即序列化名）
	/// </summary>

	/// <summary>商品解锁条件：type = always / hardmode / boss / kill / never</summary>
	public class ShopItemCondition
	{
		/// <summary>条件类型：always 始终 / hardmode 仅肉山后 / boss 击杀 flag / kill 图鉴击杀数>0 / never 永不上架</summary>
		public string type { get; set; } = "always";

		/// <summary>type=boss 时的 NPC downed flag 名（如 downedSlimeKing、downedMoonlord）</summary>
		public string flag { get; set; } = "";

		/// <summary>type=kill 时的 NPC type（图鉴击杀数>0 判定）</summary>
		public int npcId { get; set; } = 0;

		/// <summary>type=kill 时可选：多个 NPC type 任一击杀数>0 即满足（用于世吞头/身/尾 13/14/15）</summary>
		public List<int> npcIds { get; set; } = new();
	}

	/// <summary>单个商品</summary>
	public class ShopItem
	{
		/// <summary>格子位置（0-39，非控件格）；读取和保存时必须显式有效且不重复</summary>
		public int slot { get; set; } = -1;

		public int itemId { get; set; } = 1;

		/// <summary>价格（铜币：1银=100，1金=10000，1铂金=1000000）</summary>
		public long price { get; set; } = 100L;

		public int stack { get; set; } = 1;

		public ShopItemCondition condition { get; set; } = new();
	}

	/// <summary>单个商店（商品数量不得超过控件之外的可用格数）</summary>
	public class ShopDefinition
	{
        public string key { get; set; } = "";
		public string name { get; set; } = "";
		public ShopItemCondition visibilityCondition { get; set; } = new();
		public List<ShopItem> items { get; set; } = new();
	}

	/// <summary>控件（商店切换按钮）：在 40 格商店面板中占据指定格子，点击跳转到 targetShopIndex 对应商店。
	/// 控件优先级高于商品——占用的格子在所有商店面板中锁定，剩余格子才是商品区</summary>
	public class StatueControl
	{
		/// <summary>在 40 格（10×4）面板中的格子位置（0-39）</summary>
		public int slot { get; set; } = 36;

		/// <summary>控件物品 ID（ChestStatue=463 / PickaxeStatue=469 / HammerStatue=455 / PotionStatue=456）</summary>
		public int statueItemId { get; set; } = ItemID.ChestStatue;

		/// <summary>跳转目标：shops[] 下标（跳转逻辑可配置）</summary>
		public int targetShopIndex { get; set; } = 0;

		public string name { get; set; } = "";
	}

	/// <summary>ShopUI 总配置</summary>
	public class ShopUIConfig
	{
		/// <summary>总开关：false 时所有钩子不生效并移除全部虚拟旅商</summary>
		public bool enabled { get; set; } = true;

		/// <summary>召唤物物品 ID（默认锡斧 3500）</summary>
		public int summonItemId { get; set; } = ItemID.TinAxe;

		/// <summary>召唤解锁条件：指定进度完成前虚拟旅商不出现，仅提示玩家（always = 无限制）。
		/// 类型与商品上架条件一致：always / hardmode / boss / kill / never</summary>
		public ShopItemCondition unlockCondition { get; set; } = new();

		/// <summary>雕像控件（目录）→ 跳转映射，按原格位排序，隐藏商店后只在预留格内补位</summary>
		public List<StatueControl> statueControls { get; set; } = new();

		/// <summary>商店定义（每个商店独立商品列表与解锁条件）</summary>
		public List<ShopDefinition> shops { get; set; } = new();

        internal bool IsVisible(int index) => index >= 0 && index < shops.Count
            && ShopUIConfigManager.EvalCondition(shops[index].visibilityCondition);

        internal int ResolveShop(int preferred)
        {
            if (IsVisible(preferred)) return preferred;
            for (int index = 0; index < shops.Count; index++)
                if (IsVisible(index)) return index;
            return -1;
        }

        internal IEnumerable<(int slot, int itemId)> VisibleControls()
        {
            // 按格位而非 JSON 顺序补位，保留原始跳转目标和商品布局。
            var controls = statueControls.OrderBy(c => c.slot).ToArray();
            int next = 0;
            foreach (var control in controls)
                if (IsVisible(control.targetShopIndex))
                    yield return (controls[next++].slot, control.statueItemId);
        }
	}

	/// <summary>
	/// ShopUI 配置管理器（参照 PromotionManager 模式）：
	/// 配置文件 {TShock.SavePath}/TSWeb/ShopUI/shopui_config.json，首次运行自动生成默认配置（= 原硬编码内容）。
	/// </summary>
	public static class ShopUIConfigManager
	{
        private static ShopUIConfig _config = new() { enabled = false };
        private static readonly object _lock = new();
        private static volatile bool _loaded;
        private static bool _hasValidConfig;
        private static string? _diskText;
        public static string? LoadError { get; private set; }
        public static string ConfigPath => Path.Combine(TShock.SavePath, "TSWeb", "ShopUI", "shopui_config.json");
        internal static ShopUIConfig Current { get { EnsureLoaded(); return System.Threading.Volatile.Read(ref _config); } }
        public static string Revision => Hash(Current);
        private static string Hash(ShopUIConfig config) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(config)))).ToLowerInvariant();
        public static void EnsureLoaded() { if (_loaded) return; lock (_lock) { if (_loaded) return; LoadConfig(); _loaded = true; } }
        public static ShopUIConfig GetConfig() => JsonConvert.DeserializeObject<ShopUIConfig>(JsonConvert.SerializeObject(Current))!;
        public static void LoadConfig()
        {
            lock (_lock)
            {
                try
                {
                    ShopUIConfig candidate;
                    if (File.Exists(ConfigPath))
                    {
                        var original = File.ReadAllText(ConfigPath);
                        using var reader = new JsonTextReader(new StringReader(original)) { DateParseHandling = DateParseHandling.None };
                        var json = JObject.Load(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                        while (reader.Read())
                            if (reader.TokenType != JsonToken.Comment) throw new InvalidDataException("商店配置含多余内容");
                        var migrated = UpgradeLegacy(json);
                        candidate = json.ToObject<ShopUIConfig>() ?? throw new InvalidDataException("商店配置为空");
                        Validate(candidate, false);
                        if (migrated) PersistText(json.ToString(Formatting.Indented), original);
                        else _diskText = original;
                    }
                    else
                    {
                        candidate = BuildDefault();
                        Validate(candidate, false);
                        Persist(candidate);
                    }
                    System.Threading.Volatile.Write(ref _config, candidate);
                    _hasValidConfig = true;
                    LoadError = null;
                }
                catch (Exception ex) { LoadError = (_hasValidConfig ? "读取配置失败，商店保持上次有效状态：" : "读取配置失败，商店未启用：") + ex.Message; TShock.Log.ConsoleError("[ShopUI] " + LoadError); }
            }
        }
        // 仅在读取旧文件时补齐缺失字段。保留原始 JSON 的其余字段，显式冲突交给 Validate 拒绝。
        private static bool UpgradeLegacy(JObject json)
        {
            static JToken? Field(JObject obj, string name) => obj.GetValue(name, StringComparison.OrdinalIgnoreCase);
            if (Field(json, "shops") is not JArray shops || shops.Count is < 1 or > 100)
                throw new InvalidDataException("商店结构或数量无效");
            var controls = (JArray?)Field(json, "statueControls") ?? new JArray();
            if (controls.Count > 40) throw new InvalidDataException("分类控件数量无效");
            var keys = new HashSet<string>();
            var occupied = new HashSet<int>();
            var reserved = new HashSet<int>();
            var pendingControls = new List<JObject>();
            foreach (JObject control in controls)
            {
                if (Field(control, "slot") is { } slot) reserved.Add((int)slot);
                else pendingControls.Add(control);
            }
            foreach (JObject shop in shops)
            {
                if (Field(shop, "key") is { } key) keys.Add((string)key!);
                if (Field(shop, "items") is not JArray items) throw new InvalidDataException("商店商品列表无效");
                foreach (JObject item in items)
                    if (Field(item, "slot") is { } slot) occupied.Add((int)slot);
            }

            // 早期控件没有格位，按原数组顺序占用最后几个空格，避开所有商店已放置的商品。
            var tail = Enumerable.Range(0, 40).Where(n => !occupied.Contains(n) && !reserved.Contains(n))
                .TakeLast(pendingControls.Count).ToArray();
            if (tail.Length != pendingControls.Count) throw new InvalidDataException("旧分类控件没有可用格子");
            for (int i = 0; i < tail.Length; i++)
            {
                pendingControls[i]["slot"] = tail[i];
                reserved.Add(tail[i]);
            }

            bool changed = pendingControls.Count > 0;
            for (int n = 0; n < shops.Count; n++)
            {
                var shop = (JObject)shops[n]!;
                if (Field(shop, "visibilityCondition") == null)
                {
                    shop["visibilityCondition"] = new JObject { ["type"] = "always" };
                    changed = true;
                }
                var oldKey = Field(shop, "key");
                if (oldKey == null || (oldKey.Type == JTokenType.String && (string?)oldKey == ""))
                {
                    string key = "legacy-" + n;
                    for (int suffix = 1; !keys.Add(key); suffix++) key = $"legacy-{n}-{suffix}";
                    if (oldKey == null) shop["key"] = key;
                    else oldKey.Replace(new JValue(key));
                    changed = true;
                }
                var items = (JArray)Field(shop, "items")!;
                var used = items.Cast<JObject>().Select(item => (int?)Field(item, "slot") ?? -1).ToHashSet();
                foreach (JObject item in items)
                {
                    var slot = Field(item, "slot");
                    if (slot != null && (int)slot != -1) continue;
                    var free = FirstFreeSlot(reserved, used);
                    if (free < 0) throw new InvalidDataException("旧商店超过可用格子");
                    if (slot == null) item["slot"] = free;
                    else slot.Replace(new JValue(free));
                    used.Add(free);
                    changed = true;
                }
            }
            return changed;
        }

        private static void Persist(ShopUIConfig config) => PersistText(JsonConvert.SerializeObject(config, Formatting.Indented));
        private static void PersistText(string text, string? original = null)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
            var tmp = ConfigPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try {
                using (var stream = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write)) {
                    var bytes = System.Text.Encoding.UTF8.GetBytes(text);
                    stream.Write(bytes); stream.Flush(true);
                }
                if (original != null)
                {
                    var backup = ConfigPath + ".before-shopui-1.1.1." + Guid.NewGuid().ToString("N") + ".bak";
                    if (File.ReadAllText(ConfigPath) != original) throw new IOException("商店配置在迁移期间已被修改，请重新加载");
                    File.Replace(tmp, ConfigPath, backup);
                }
                else File.Move(tmp, ConfigPath, true);
                _diskText = text;
            } finally { if (File.Exists(tmp)) File.Delete(tmp); }
        }
        public static void Commit(ShopUIConfig incoming, string revision)
        {
            lock (_lock)
            {
                if (LoadError != null) throw new ShopException(503, LoadError);
                if (Revision != revision) throw new ShopException(409, "配置已被修改，请重新读取；当前草稿仍保留");
                // 外部编辑也必须参与冲突检测。
                if (!File.Exists(ConfigPath) || File.ReadAllText(ConfigPath) != _diskText)
                    throw new ShopException(409, "配置文件已被外部修改，请重新加载插件后读取");
                Validate(incoming, true);
                var previous = _config;
                Persist(incoming);
                System.Threading.Volatile.Write(ref _config, incoming);
                ShopUICore.ReloadConfig(previous);
            }
        }
        public static void Validate(ShopUIConfig c, bool checkStack)
        {
            void Require([System.Diagnostics.CodeAnalysis.DoesNotReturnIf(false)] bool valid, string message) { if (!valid) throw new ShopException(400, message); }
            void Item(int id) => Require(id > 0 && id < ItemID.Count && id <= short.MaxValue, "物品 ID 超出游戏范围");
            void Condition(ShopItemCondition condition, bool shopOnly = false) {
                Require(condition != null, "解锁条件不能为空");
                Require(new[] {"always","never","hardmode","boss","kill"}.Contains(condition.type) || (shopOnly && condition.type is "prehardmode" or "beforeBoss"), "未知解锁条件");
                if (condition.type is "boss" or "beforeBoss") Require(new[] {"downedSlimeKing","downedBoss1","downedQueenBee","downedBoss3","downedMechBoss1","downedMechBoss2","downedMechBoss3","downedPlantBoss","downedGolemBoss","downedFishron","downedMoonlord","downedQueenSlime","downedEmpressOfLight","downedDeerclops","hardMode"}.Contains(condition.flag), "未知 Boss 进度");
                if (condition.type == "kill") { var ids = condition.npcIds?.Count > 0 ? condition.npcIds : new List<int> {condition.npcId}; Require(ids.Count <= 100 && ids.All(n => n > 0 && n < NPCID.Count), "NPC ID 超出游戏范围"); }
            }
            Require(c != null && c.shops != null && c.shops.Count > 0 && c.shops.Count <= 100 && c.statueControls != null && c.statueControls.Count <= 40, "商店结构或数量无效");
            Item(c.summonItemId); Condition(c.unlockCondition);
            var slots = new HashSet<int>(); var controls = new HashSet<int>(); var keys = new HashSet<string>();
            foreach (var sc in c.statueControls) {
                Require(sc != null && sc.slot >= 0 && sc.slot < 40 && slots.Add(sc.slot), "分类控件格子重复或无效");
                Item(sc.statueItemId); Require(controls.Add(sc.statueItemId), "分类控件物品 ID 重复");
                Require(sc.targetShopIndex >= 0 && sc.targetShopIndex < c.shops.Count, "分类控件目标不存在");
            }
            foreach (var shop in c.shops) {
                Require(shop != null && !string.IsNullOrWhiteSpace(shop.name) && shop.name.Length <= 40 && shop.items != null && shop.items.Count <= 40-slots.Count, "商店名称或容量无效");
                Require(System.Text.RegularExpressions.Regex.IsMatch(shop.key, "^[a-zA-Z0-9_-]{1,80}$") && keys.Add(shop.key), "商店标识无效或重复");
                Condition(shop.visibilityCondition, shopOnly: true);
                var used = new HashSet<int>();
                foreach (var item in shop.items) {
                    Require(item != null && item.slot >= 0 && item.slot < 40 && !slots.Contains(item.slot) && used.Add(item.slot), "商品格子冲突");
                    Item(item.itemId); Require(!controls.Contains(item.itemId), "分类控件不能同时出售");
                    Require(item.price >= 0 && item.price <= int.MaxValue && item.stack > 0 && item.stack <= short.MaxValue, "价格或数量超出协议范围");
                    if (checkStack) { var sample = new Item(); sample.SetDefaults(item.itemId); Require(item.stack <= sample.maxStack, $"物品 {item.itemId} 最大堆叠为 {sample.maxStack}"); }
                    Condition(item.condition);
                }
            }
        }
		private static int FirstFreeSlot(HashSet<int> controlSlots, HashSet<int> used)
		{
			for (int s = 0; s < 40; s++)
				if (!controlSlots.Contains(s) && !used.Contains(s)) return s;
			return -1;
		}

		/// <summary>条件求值：商品是否在当前世界进度下上架</summary>
		public static bool EvalCondition(ShopItemCondition c)
		{
			if (c == null) return true;
			switch (c.type)
			{
				case "prehardmode": return !Main.hardMode;
				case "beforeBoss": return EvalBossFlag(c.flag) == false;
				case "hardmode":
					return Main.hardMode;
				case "never":
					return false;
				case "boss":
					return EvalBossFlag(c.flag) == true;
				case "kill":
					return EvalKillCount(c);
				case "always": return true;
                default: return false;
			}
		}

		private static bool? EvalBossFlag(string flag)
		{
			switch (flag)
			{
				case "downedSlimeKing": return NPC.downedSlimeKing;
				case "downedBoss1": return NPC.downedBoss1;          // 克眼
				case "downedQueenBee": return NPC.downedQueenBee;
				case "downedBoss3": return NPC.downedBoss3;          // 骷髅王
				case "downedMechBoss1": return NPC.downedMechBoss1;  // 毁灭者
				case "downedMechBoss2": return NPC.downedMechBoss2;  // 双子魔眼
				case "downedMechBoss3": return NPC.downedMechBoss3;  // 机械骷髅王
				case "downedPlantBoss": return NPC.downedPlantBoss;  // 世纪之花
				case "downedGolemBoss": return NPC.downedGolemBoss;  // 石巨人
				case "downedFishron": return NPC.downedFishron;      // 猪鲨
				case "downedMoonlord": return NPC.downedMoonlord;    // 月总
				case "downedQueenSlime": return NPC.downedQueenSlime;
				case "downedEmpressOfLight": return NPC.downedEmpressOfLight;
				case "downedDeerclops": return NPC.downedDeerclops;
				case "hardMode": return Main.hardMode;               // 兼容旧写法
				default: return null; // 未知标识在击败前、后均不放行
			}
		}

		/// <summary>图鉴 BestiaryTracker 击杀计数 > 0（随世界存档持久化；世吞/克脑独立判定）</summary>
		private static bool EvalKillCount(ShopItemCondition c)
		{
			try
			{
				foreach (int id in c.npcIds ?? new List<int>())
				{
					if (KillCount(id) > 0) return true;
				}
				return c.npcId > 0 && KillCount(c.npcId) > 0;
			}
			catch
			{
				return false;
			}
		}

		private static int KillCount(int npcType)
		{
			return Main.BestiaryTracker.Kills.GetKillCount(
				ContentSamples.NpcBestiaryCreditIdsByNpcNetIds[npcType]);
		}

		// ═══════════════════════════════════════════════
		// 条件可读描述（用于召唤限制提示："当前还没有完成xxx，暂不能使用虚拟旅商"）
		// ═══════════════════════════════════════════════

		/// <summary>条件的人类可读进度描述（always/never 返回空串由调用方特判）</summary>
		public static string DescribeCondition(ShopItemCondition c)
		{
			if (c == null) return "";
			switch (c.type)
			{
				case "hardmode": return "击败血肉墙（肉山后）";
				case "boss": return "击败" + BossFlagName(c.flag);
				case "kill": return "击败" + KillNpcName(c);
				case "never":
				case "always":
				default:
					return "";
			}
		}

		/// <summary>Boss downed flag → 中文名（与 EvalBossFlag 支持列表对应；未知 flag 原样返回便于排查）</summary>
		private static string BossFlagName(string flag)
		{
			switch (flag)
			{
				case "downedSlimeKing": return "史莱姆王";
				case "downedBoss1": return "克眼";
				case "downedQueenBee": return "蜂后";
				case "downedBoss3": return "骷髅王";
				case "downedMechBoss1": return "毁灭者";
				case "downedMechBoss2": return "双子魔眼";
				case "downedMechBoss3": return "机械骷髅王";
				case "downedPlantBoss": return "世纪之花";
				case "downedGolemBoss": return "石巨人";
				case "downedFishron": return "猪鲨";
				case "downedMoonlord": return "月总";
				case "downedQueenSlime": return "史莱姆皇后";
				case "downedEmpressOfLight": return "光之女皇";
				case "downedDeerclops": return "鹿角怪";
				case "hardMode": return "击败血肉墙（肉山后）";
				default: return flag;
			}
		}

		/// <summary>kill 条件 → 怪物名：世界吞噬者三部件特判为整体；其余取首个 NPC type 的游戏内名字</summary>
		private static string KillNpcName(ShopItemCondition c)
		{
			var ids = new List<int>();
			if (c.npcIds != null && c.npcIds.Count > 0) ids.AddRange(c.npcIds);
			else if (c.npcId > 0) ids.Add(c.npcId);
			if (ids.Count == 0) return "对应怪物";

			// 世界吞噬者（头 13 / 身 14 / 尾 15）→ 整体名
			if (ids.Contains(NPCID.EaterofWorldsHead)
				&& ids.Contains(NPCID.EaterofWorldsBody)
				&& ids.Contains(NPCID.EaterofWorldsTail))
			{
				return "世界吞噬者";
			}

			try
			{
				return Lang.GetNPCNameValue(ids[0]).ToString();
			}
			catch
			{
				return $"NPC {ids[0]}";
			}
		}

		// ═══════════════════════════════════════════════
		// REST API
		// ═══════════════════════════════════════════════

		private static ShopUIConfig BuildDefault()
		{
			return new ShopUIConfig
			{
				enabled = true,
				summonItemId = ItemID.TinAxe, // 3500
				unlockCondition = Always(), // 默认无召唤限制
				statueControls = new List<StatueControl>
				{
					new StatueControl { slot = 36, statueItemId = ItemID.ChestStatue,   targetShopIndex = 0, name = "宝藏袋商店" },
					new StatueControl { slot = 37, statueItemId = ItemID.PickaxeStatue, targetShopIndex = 1, name = "天然方块商店" },
					new StatueControl { slot = 38, statueItemId = ItemID.HammerStatue,  targetShopIndex = 2, name = "建筑方块商店" },
					new StatueControl { slot = 39, statueItemId = ItemID.PotionStatue,  targetShopIndex = 3, name = "药水商店" },
				},
				shops = new List<ShopDefinition>
				{
					BuildTreasureShop(),
					BuildBlockShop(),
					BuildBuildingShop(),
					BuildPotionShop(),
				},
			};
		}

        // Fresh installs use built-in defaults. Existing files go through UpgradeLegacy.
        private static ShopDefinition DefaultShop(string key, string name, List<ShopItem> items)
        {
            for (var slot = 0; slot < items.Count; slot++) items[slot].slot = slot;
            return new ShopDefinition { key = key, name = name, items = items };
        }

		private static ShopItemCondition Boss(string flag) => new ShopItemCondition { type = "boss", flag = flag };
		private static ShopItemCondition Kill(int npcId, params int[] more)
		{
			var ids = new List<int>(more) { npcId };
			return new ShopItemCondition { type = "kill", npcIds = ids };
		}
		private static ShopItemCondition Hard() => new ShopItemCondition { type = "hardmode" };
		private static ShopItemCondition Always() => new ShopItemCondition { type = "always" };

		/// <summary>宝藏袋商店：按 Boss 击败进度解锁，固定价格（铜币）。克脑/世吞用图鉴击杀数独立判定</summary>
		private static ShopDefinition BuildTreasureShop()
		{
			var items = new List<ShopItem>
			{
				new ShopItem { itemId = 3318, price = 500000L,  condition = Boss("downedSlimeKing") },      // 史莱姆王 50金
				new ShopItem { itemId = 3319, price = 550000L,  condition = Boss("downedBoss1") },          // 克眼 55金
				new ShopItem { itemId = 3320, price = 600000L,  condition = Kill(NPCID.EaterofWorldsHead, NPCID.EaterofWorldsBody, NPCID.EaterofWorldsTail) }, // 世吞 60金
				new ShopItem { itemId = 3321, price = 600000L,  condition = Kill(NPCID.BrainofCthulhu) },   // 克脑 60金
				new ShopItem { itemId = 3322, price = 700000L,  condition = Boss("downedQueenBee") },       // 蜂后 70金
				new ShopItem { itemId = 3323, price = 750000L,  condition = Boss("downedBoss3") },          // 骷髅王 75金
				new ShopItem { itemId = 3324, price = 1000000L, condition = Hard() },                       // 肉山 1铂金
				new ShopItem { itemId = 3325, price = 1500000L, condition = Boss("downedMechBoss1") },      // 毁灭者
				new ShopItem { itemId = 3326, price = 1500000L, condition = Boss("downedMechBoss2") },      // 双子魔眼
				new ShopItem { itemId = 3327, price = 1500000L, condition = Boss("downedMechBoss3") },      // 机械骷髅王
				new ShopItem { itemId = 3328, price = 2000000L, condition = Boss("downedPlantBoss") },      // 世纪之花 2铂金
				new ShopItem { itemId = 3329, price = 2500000L, condition = Boss("downedGolemBoss") },      // 石巨人
				new ShopItem { itemId = 3330, price = 3000000L, condition = Boss("downedFishron") },        // 猪鲨
				new ShopItem { itemId = 3332, price = 10000000L, condition = Boss("downedMoonlord") },      // 月总 10铂金
				new ShopItem { itemId = 4957, price = 1200000L, condition = Boss("downedQueenSlime") },     // 史莱姆皇后
				new ShopItem { itemId = 4782, price = 4500000L, condition = Boss("downedEmpressOfLight") }, // 光之女皇
				new ShopItem { itemId = 5111, price = 800000L,  condition = Boss("downedDeerclops") },      // 鹿角怪
			};
			return DefaultShop("treasure_bags", "宝藏袋商店", items);
		}

		/// <summary>天然方块商店：每个 1 银（100 铜）。珍珠木仅肉山后</summary>
		private static ShopDefinition BuildBlockShop()
		{
			var items = new List<ShopItem>
			{
				// 木材（珍珠木=肉山后）
				I(ItemID.Wood), I(ItemID.RichMahogany), I(ItemID.PalmWood), I(ItemID.BorealWood),
				I(ItemID.Ebonwood), I(ItemID.Shadewood), I(ItemID.AshWood), I(ItemID.BambooBlock),
				I(ItemID.DynastyWood), IH(ItemID.Pearlwood),
				// 土石沙
				I(ItemID.DirtBlock), I(ItemID.ClayBlock), I(ItemID.StoneBlock), I(ItemID.SandBlock),
				I(ItemID.EbonstoneBlock), I(ItemID.CrimstoneBlock), I(ItemID.EbonsandBlock),
				I(ItemID.CrimsandBlock), I(ItemID.Sandstone), I(ItemID.HardenedSand),
				// 泥雪等
				I(ItemID.MudBlock), I(ItemID.AshBlock), I(ItemID.SiltBlock), I(ItemID.SlushBlock),
				I(ItemID.SnowBlock), I(ItemID.IceBlock), I(ItemID.MarbleBlock), I(ItemID.GraniteBlock),
				I(ItemID.Cloud), I(ItemID.RainCloud),
			};
			return DefaultShop("natural_blocks", "天然方块商店", items);
		}

		/// <summary>建筑方块商店：每个 3 银（300 铜）</summary>
		private static ShopDefinition BuildBuildingShop()
		{
			var items = new List<ShopItem>
			{
				I(ItemID.GrayBrick, 300L), I(ItemID.RedBrick, 300L), I(ItemID.SnowBrick, 300L), I(ItemID.IceBrick, 300L),
				I(ItemID.SandstoneBrick, 300L), I(ItemID.EbonstoneBrick, 300L), I(ItemID.CrimstoneBrick, 300L), I(ItemID.Glass, 300L),
				I(ItemID.RedDynastyShingles, 300L), I(ItemID.BlueDynastyShingles, 300L), I(ItemID.Pumpkin, 300L), I(ItemID.Cactus, 300L),
				I(ItemID.ObsidianBrick, 300L), I(ItemID.IridescentBrick, 300L), I(ItemID.StoneSlab, 300L), I(ItemID.AccentSlab, 300L),
				I(ItemID.SandstoneSlab, 300L), I(ItemID.MarbleBlock, 300L), I(ItemID.GraniteBlock, 300L), I(ItemID.SunplateBlock, 300L),
			};
			return DefaultShop("building_blocks", "建筑方块商店", items);
		}

		/// <summary>药水商店：便宜在前；生命力/暴怒/怒气/狱火 仅肉山后</summary>
		private static ShopDefinition BuildPotionShop()
		{
			var items = new List<ShopItem>
			{
				// 30 银：铁皮/敏捷/再生
				I(ItemID.IronskinPotion, 3000L), I(ItemID.SwiftnessPotion, 3000L), I(ItemID.RegenerationPotion, 3000L),
				// 基础 1 金
				I(ItemID.ShinePotion, 10000L), I(ItemID.NightOwlPotion, 10000L), I(ItemID.GillsPotion, 10000L),
				I(ItemID.WaterWalkingPotion, 10000L), I(ItemID.GravitationPotion, 10000L), I(ItemID.ThornsPotion, 10000L),
				I(ItemID.ArcheryPotion, 10000L), I(ItemID.AmmoReservationPotion, 10000L), I(ItemID.WarmthPotion, 10000L),
				I(ItemID.TitanPotion, 10000L), I(ItemID.BuilderPotion, 10000L), I(ItemID.SummoningPotion, 10000L),
				I(ItemID.ManaRegenerationPotion, 10000L), I(ItemID.MagicPowerPotion, 10000L), I(ItemID.FeatherfallPotion, 10000L),
				I(ItemID.MiningPotion, 10000L), I(ItemID.HeartreachPotion, 10000L), I(ItemID.FlipperPotion, 10000L),
				// 3 金：洞穴探险/狩猎/危险感知/耐力/隐身
				I(ItemID.SpelunkerPotion, 30000L), I(ItemID.HunterPotion, 30000L), I(ItemID.TrapsightPotion, 30000L),
				I(ItemID.EndurancePotion, 30000L), I(ItemID.InvisibilityPotion, 30000L),
				// 5 金：生命力（仅肉山后）
				IH(ItemID.LifeforcePotion, 50000L),
				// 10 金：战斗/镇静 + 暴怒/怒气/狱火（后三者仅肉山后）
				I(ItemID.BattlePotion, 100000L), I(ItemID.CalmingPotion, 100000L),
				IH(ItemID.RagePotion, 100000L), IH(ItemID.WrathPotion, 100000L), IH(ItemID.InfernoPotion, 100000L),
				// 20 金：生物群落观测/黑曜石皮
				I(ItemID.BiomeSightPotion, 200000L), I(ItemID.ObsidianSkinPotion, 200000L),
			};
			return DefaultShop("potions", "药水商店", items);
		}

		/// <summary>始终上架，默认 1 银（100 铜），stack=1</summary>
		private static ShopItem I(int itemId, long price = 100L)
			=> new ShopItem { itemId = itemId, price = price, stack = 1, condition = Always() };

		/// <summary>仅肉山后上架</summary>
		private static ShopItem IH(int itemId, long price = 100L)
			=> new ShopItem { itemId = itemId, price = price, stack = 1, condition = Hard() };
	}
}
