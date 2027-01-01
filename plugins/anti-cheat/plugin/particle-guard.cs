using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using Microsoft.Xna.Framework;
using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.GameContent.Drawing;
using Terraria.GameContent.NetModules;
using Terraria.Net;
using TerrariaApi.Server;
using TShockAPI;

namespace TShockData
{
	/// <summary>
	/// 粒子防线（ParticleGuard）：
	///
	/// 基于 Terraria 1.4.5.8 原版客户端上行调用点审计：
	///   黑名单踢出与白名单细致审查独立启停。以下踢出仅适用于已识别的非移动端。
	///   审查开启时检查来源、有效装备、操作与指定位置，43 类按玩家、按类型独立限流。
	///   指定粒子使用独立滚动窗口；7、41 超额静默丢弃，其余需处罚的超频统一提示恶意粒子数据。
	///   类型 50 超过 25/s 丢弃、超过 100/s 踢出，巨石消失后保留 2 秒尾包宽限；无来源则首包踢出。
	///   PE 重铸粒子 18 静默丢弃；其余白名单外类型直接丢弃并踢出玩家，保留违规踢出日志。
	///
	/// 实现：MonoMod RuntimeDetour 挂钩 NetParticlesModule.Deserialize（引擎在 NetManager.Read 中
	///   按 moduleId 分派到粒子模块后的唯一消费入口）。
	///   - 只捕获客户端 → 服务端的粒子包（服务端 Broadcast 直接写 socket，不经 Deserialize）
	///   - 不依赖 NetworkInitializer 模块注册时序（曾因插件加载早于注册、GetId 返回 0 而静默失效，见下）
	///
	/// /lightning 指令：持续劈闪模式 —— 用户自定义时长（秒 s / 帧 f）与每帧数量，
	///   自动每帧发送指定数量，直到时长结束。默认仅目标玩家可见（self）。
	///   服务端广播走 NetManager.Broadcast / SendToClient 不经 NetManager.Read，
	///   不受防线拦截影响，同时作为反制是否误伤广播通道的验证工具。
	/// </summary>
	public static class ParticleGuard
	{
		// ════════════════════════════════════════════
		//  拦截配置
		// ════════════════════════════════════════════

		/// <summary>黑名单（除静默丢弃的 PE 重铸粒子 18 外的白名单外类型）丢弃并踢出。</summary>
		public static bool BlacklistKickEnabled = true;
		/// <summary>白名单来源与有效装备审查、独立限频、下砸距离及类型 50 的归属检查。</summary>
		public static bool WhitelistReviewEnabled = true;
		public static bool Enabled => BlacklistKickEnabled || WhitelistReviewEnabled;

		/// <summary>每位玩家、每种白名单粒子的每秒放行上限。</summary>
		public const int MaxParticlesPerSecond = ParticleRequestPolicy.LimitPerSecond;

		private static readonly ParticleRequestPolicy RequestPolicy = new();
		private static readonly ParticleLoadoutPolicy LoadoutPolicy = new();
		private static ParticleFrequencyPolicy FrequencyPolicy = new();
		private static ParticleBoulderSourcePolicy BoulderSourcePolicy = new();
		private static Hook? _hook;
		private static Hook? _platformHook;
		private static readonly TSPlayer?[] KickEligible = new TSPlayer?[Main.maxPlayers];

		private delegate void OrigGetData(MessageBuffer self, int start, int length, out int messageType);
		private delegate void ObserveData(OrigGetData orig, MessageBuffer self, int start, int length, out int messageType);

		// Read before cross-version adapters consume 164. This hint never authorizes a packet.
		private static void ObservePlatform(OrigGetData orig, MessageBuffer self, int start, int length, out int messageType)
		{
			int id = self.whoAmI;
			if ((uint)id < KickEligible.Length && length is >= 5 and <= 2056 && start >= 0
				&& self.readBuffer is { } buffer && start <= buffer.Length - length
				&& buffer[start] == 164 && buffer[start + 1] == id && TShock.Players[id] is { } player)
			{
				var data = buffer.AsSpan(start, length);
				int offset = 3;
				byte platform = data[2];
				if (SkipName(data, ref offset) && (platform != 5 || SkipName(data, ref offset))
					&& offset == length - 1 && data[offset] <= 1)
				{
					// PlatformUser.Platform: Steam, PC and known consoles. No platform
					// ID or account name is retained. PE and unknown default to drop-only.
					bool nonMobile = platform is 1 or 2 or 3 or 5 or 6 or 9 or 11;
					Volatile.Write(ref KickEligible[id], nonMobile ? player : null);
				}
			}
			orig(self, start, length, out messageType);
		}

		// BinaryWriter string with at most 1024 UTF-8 bytes (one or two length bytes).
		private static bool SkipName(ReadOnlySpan<byte> data, ref int offset)
		{
			if (offset >= data.Length) return false;
			int size = data[offset++];
			if (size >= 128)
			{
				if (offset >= data.Length || data[offset] is 0 or > 8) return false;
				size = (size & 127) | (data[offset++] << 7);
			}
			offset += size;
			return size <= 1024 && offset <= data.Length;
		}

		private static bool CanKick(int id) => (uint)id < KickEligible.Length
			&& Volatile.Read(ref KickEligible[id]) is { } session && ReferenceEquals(session, TShock.Players[id]);
		private static Hook? _loadoutHook;
		private static Hook? _projectileKillHook;
		private static bool _initialized;
		private static TerrariaPlugin? _plugin;

		/// <summary>NetParticlesModule.Deserialize(BinaryReader, int) 原始委托签名（override 虚方法，首个参数为 this）</summary>
		private delegate bool OrigNetParticlesDeserialize(NetParticlesModule self, BinaryReader reader, int userId);
		private delegate void OrigSwitchingLoadout(Player self, int loadoutIndex);
		private delegate void OrigProjectileKill(Projectile self);

		// ════════════════════════════════════════════
		//  持续劈闪配置
		// ════════════════════════════════════════════

		/// <summary>帧率（GameUpdate 约每秒触发次数）</summary>
		private const int FrameRate = 60;

		/// <summary>默认时长：120 帧 = 2 秒</summary>
		private const int DefaultDurationFrames = 120;

		/// <summary>每帧默认数量</summary>
		private const int DefaultPerFrame = 5;

		/// <summary>每帧数量上限（100）</summary>
		private const int MaxPerFrame = 100;

		/// <summary>时长上限：360000 帧 = 6000 秒 = 100 分钟</summary>
		private const int MaxFrames = 360000;

		/// <summary>总道数兜底上限（帧 × 每帧），防误触导致全服广播洪泛</summary>
		private const int MaxTotalBolts = 100000;

		/// <summary>当前进行中的劈闪会话（服务器主线程访问，无需锁）</summary>
		private static LightningSession? _session;

		private class LightningSession
		{
			public int TargetIndex;     // 目标玩家索引
			public bool TargetOnly;     // true=仅目标玩家可见, false=全服可见
			public int FramesLeft;      // 剩余帧数
			public int PerFrame;        // 每帧数量
		}

		// ════════════════════════════════════════════
		//  生命周期
		// ════════════════════════════════════════════

		public static void Initialize(TerrariaPlugin plugin)
		{
			if (_initialized)
				return;

			_plugin = plugin;

			// 拦截点：NetParticlesModule.Deserialize。
			// 引擎在 NetManager.Read 中按 moduleId 分派，任何客户端粒子包必然走到此 override ——
			// 不依赖 NetworkInitializer 模块注册时序（1.4.5.8 曾因插件加载早于模块注册、
			// GetId<NetParticlesModule>() 返回 0 且不抛异常、fallback 永不触发而静默失效）。
			var method = typeof(NetParticlesModule).GetMethod("Deserialize",
				BindingFlags.Public | BindingFlags.Instance,
				null,
				new[] { typeof(BinaryReader), typeof(int) },
				null);

			if (method == null)
			{
				TShock.Log.ConsoleError("[ParticleGuard] 未找到 NetParticlesModule.Deserialize 方法，粒子防线未启用");
				return;
			}

			try
			{
				var loadoutMethod = typeof(Player).GetMethod(nameof(Player.TrySwitchingLoadout), new[] { typeof(int) })
					?? throw new MissingMethodException("Player.TrySwitchingLoadout");
				var killMethod = typeof(Projectile).GetMethod(nameof(Projectile.Kill), Type.EmptyTypes)
					?? throw new MissingMethodException("Projectile.Kill");
				_hook = new Hook(method, OnNetParticlesDeserialize);
				_loadoutHook = new Hook(loadoutMethod, OnSwitchingLoadout);
				_projectileKillHook = new Hook(killMethod, OnProjectileKill);
			}
			catch (Exception ex)
			{
				_hook?.Dispose();
				_loadoutHook?.Dispose();
				_projectileKillHook?.Dispose();
				_hook = _loadoutHook = _projectileKillHook = null;
				TShock.Log.ConsoleError($"[ParticleGuard] Hook 注册失败: {ex.Message}");
				return;
			}

			// 持续劈闪的帧驱动
			ServerApi.Hooks.GameUpdate.Register(plugin, OnGameUpdate);
			// Missing platform support must never disable particle filtering.
			try
			{
				var receive = typeof(MessageBuffer).GetMethod("GetData", [typeof(int), typeof(int), typeof(int).MakeByRefType()])
					?? throw new MissingMethodException("MessageBuffer.GetData");
				_platformHook = new Hook(receive, new ObserveData(ObservePlatform),
					new DetourConfig("TSWeb.ParticlePlatform", priority: int.MaxValue));
			}
			catch (Exception ex)
			{
				TShock.Log.ConsoleError($"[ParticleGuard] 无法读取客户端平台，粒子违规仅静默拦截。{ex.Message}");
			}
			ServerApi.Hooks.ServerJoin.Register(plugin, OnPlayerJoin);
			ServerApi.Hooks.ServerLeave.Register(plugin, OnPlayerLeave);
			ObserveRainbowBoulders();

			_initialized = true;
			TShock.Log.ConsoleInfo("[ParticleGuard] 粒子防线已启用（拦截点: NetParticlesModule.Deserialize）");
		}

		public static void Dispose()
		{
			if (!_initialized)
				return;

			try { _platformHook?.Dispose(); }
			catch { }
			_platformHook = null;
			Array.Clear(KickEligible);
			try { _hook?.Dispose(); }
			catch { }
			_hook = null;
			try { _loadoutHook?.Dispose(); }
			catch { }
			_loadoutHook = null;
			try { _projectileKillHook?.Dispose(); }
			catch { }
			_projectileKillHook = null;

			if (_session != null)
			{
				_session = null;
				TShock.Log.ConsoleInfo("[ParticleGuard] 劈闪会话已终止");
			}
			if (_plugin != null)
			{
				ServerApi.Hooks.GameUpdate.Deregister(_plugin, OnGameUpdate);
				ServerApi.Hooks.ServerJoin.Deregister(_plugin, OnPlayerJoin);
				ServerApi.Hooks.ServerLeave.Deregister(_plugin, OnPlayerLeave);
			}
			_plugin = null;

			RequestPolicy.Clear();
			LoadoutPolicy.Clear();
			FrequencyPolicy.Clear();
			BoulderSourcePolicy.Clear();
			_initialized = false;
			TShock.Log.ConsoleInfo("[ParticleGuard] 粒子防线已卸载");
		}

		// ════════════════════════════════════════════
		//  拦截逻辑
		// ════════════════════════════════════════════

		/// <summary>
		/// MonoMod RuntimeDetour 委托挂钩。注意：返回值必须与源方法 Deserialize 同为 bool ——
		/// MonoMod 的 Hook.PrepareRealTarget 要求挂钩方法返回类型与源方法兼容（IsCompatibleWith），
		/// 返回 void 会在注册时抛 "Target method is not compatible with source method" 导致防线静默失效。
		/// 调用方 NetManager.Read 忽略该返回值，放行时透传 orig 结果、丢弃时返回 false 即可。
		/// </summary>
		private static bool OnNetParticlesDeserialize(OrigNetParticlesDeserialize orig, NetParticlesModule self, BinaryReader reader, int userId)
		{
			// 引擎已在 NetManager.Read 内消费 moduleId，此处 reader 位置恰为粒子类型字节
			long start = reader.BaseStream.Position;

			// 防线关闭 → 原样放行
			if (!Enabled)
			{
				reader.BaseStream.Position = start;
				return orig(self, reader, userId);
			}

			// 读取粒子类型（载荷首字节）
			byte particleType;
			try
			{
				particleType = reader.ReadByte();
			}
			catch
			{
				// 畸形包：复位交回原逻辑，保持与原版一致的行为
				reader.BaseStream.Position = start;
				return orig(self, reader, userId);
			}
			// PE 完美重铸会上行该本地特效：不处罚、不累计证据，也不交给原版转发。
			if (particleType == (byte)ParticleOrchestraType.BestReforge) return false;

			if (!ParticleRequestPolicy.IsAllowed(particleType))
			{
				if (BlacklistKickEnabled)
				{
					if (CanKick(userId)) HandleViolation(userId, particleType);
					return false;
				}
			}
			else if (WhitelistReviewEnabled)
			{
				var player = userId >= 0 && userId < TShock.Players.Length ? TShock.Players[userId]?.TPlayer : null;
				bool allowKick = CanKick(userId);
				// 独立统计原始请求，必须先于 500/s 过滤，否则已丢弃的洪泛会漏记。
				if (player != null && !FrequencyPolicy.Check(userId, particleType, out var frequencyViolation, allowKick))
				{
					if (frequencyViolation is { } violation) HandleFrequencyViolation(violation);
					return false;
				}
				if (particleType == (byte)ParticleOrchestraType.RainbowBoulder4
					&& !BoulderSourcePolicy.Allows(userId, ParticleSourcePolicy.HasOwnedRainbowBoulder(userId)))
				{
					if (allowKick && FrequencyPolicy.TryBlock(userId))
						HandleWhitelistViolation(userId, "发送粒子 50，但地图中没有所属彩虹巨石（1047），也无 2 秒内的所属巨石记录");
					return false;
				}
				int uniqueInfoPiece = 0;
				if (particleType is (byte)ParticleOrchestraType.LoadoutChange or (byte)ParticleOrchestraType.PlayerVoiceOverrideSound
					or (byte)ParticleOrchestraType.DeadCellsDownDashExplosion)
				{
					ParticleOrchestraSettings settings = default;
					try { settings.DeserializeFrom(reader); }
					catch (IOException) { return false; }
					if (settings.IndexOfPlayerWhoInvokedThis != userId) return false;
					uniqueInfoPiece = settings.UniqueInfoPiece;
					if (particleType == (byte)ParticleOrchestraType.DeadCellsDownDashExplosion)
					{
						if (player == null) return false;
						double dx = (double)settings.PositionInWorld.X - player.Center.X;
						double dy = (double)settings.PositionInWorld.Y - player.Center.Y;
						bool withinRange = double.IsFinite(dx) && double.IsFinite(dy) && dx * dx + dy * dy <= 80d * 80d;
						if (!allowKick && !withinRange) return false;
						if (!FrequencyPolicy.CheckDownDashDistance(userId, withinRange, out int violations))
						{
							if (violations == 3) HandleWhitelistViolation(userId, "粒子 35 发送位置离玩家中心超过 5 格，累计第 3 次，立即踢出");
							return false;
						}
					}
					if (particleType == (byte)ParticleOrchestraType.LoadoutChange
						&& (player == null || uniqueInfoPiece < 0 || uniqueInfoPiece >= player.Loadouts.Length
							|| !LoadoutPolicy.Consume(userId, uniqueInfoPiece))) return false;
				}
				if (!ParticleSourcePolicy.Allows(player, particleType, uniqueInfoPiece)) return false;
				if (RequestPolicy.Check(userId, particleType) == ParticleRequestDecision.RateLimited) return false;
			}

			reader.BaseStream.Position = start;
			return orig(self, reader, userId);
		}

		private static void OnSwitchingLoadout(OrigSwitchingLoadout orig, Player self, int loadoutIndex)
		{
			int previous = self.CurrentLoadoutIndex;
			orig(self, loadoutIndex);
			if (!WhitelistReviewEnabled || loadoutIndex < 0 || loadoutIndex >= self.Loadouts.Length
				|| previous == self.CurrentLoadoutIndex || self.CurrentLoadoutIndex != loadoutIndex) return;
			int userId = self.whoAmI;
			if (userId >= 0 && userId < TShock.Players.Length && ReferenceEquals(TShock.Players[userId]?.TPlayer, self))
				LoadoutPolicy.Record(userId, loadoutIndex);
		}

		private static void OnProjectileKill(OrigProjectileKill orig, Projectile self)
		{
			// 在原版清除 active 或复用槽位之前记录，覆盖生成、销毁均发生在两帧之间的情况。
			ObserveRainbowBoulder(self);
			orig(self);
		}

		private static void ClearPlayer(int player)
		{
			if ((uint)player < KickEligible.Length) Volatile.Write(ref KickEligible[player], null);
			RequestPolicy.ClearPlayer(player);
			LoadoutPolicy.ClearPlayer(player);
			FrequencyPolicy.ClearPlayer(player);
			BoulderSourcePolicy.ClearPlayer(player);
		}
		private static void OnPlayerJoin(JoinEventArgs args) => ClearPlayer(args.Who);
		private static void OnPlayerLeave(LeaveEventArgs args) => ClearPlayer(args.Who);

		private static void HandleFrequencyViolation(ParticleFrequencyViolation violation)
		{
			string detail = $"白名单粒子 {violation.Type} 滚动 {ParticleFrequencyPolicy.WindowSeconds(violation.Group)} 秒超过 {ParticleFrequencyPolicy.Limit(violation.Group)} 包"
				+ $"（收到第 {violation.Count} 包，立即踢出）";
			HandleWhitelistViolation(violation.Player, detail);
		}

		private static void HandleWhitelistViolation(int userId, string detail)
		{
			var player = userId >= 0 && userId < TShock.Players.Length ? TShock.Players[userId] : null;
			if (player == null) return;
			TShock.Log.ConsoleInfo($"[ParticleGuard] 玩家 {player.Name} {detail}，踢出服务器");
			AntiCheatLog.Record(player.Name, player.Account?.ID ?? 0, "particle", "kick", detail);
			try { player.Kick("恶意粒子数据", true); }
			catch { }
		}

		private static void HandleViolation(int userId, byte particleType)
		{
			var player = userId >= 0 && userId < TShock.Players.Length ? TShock.Players[userId] : null;
			string name = player?.Name ?? $"#{userId}";

			string typeName = Enum.IsDefined(typeof(ParticleOrchestraType), particleType)
				? $"{Enum.GetName(typeof(ParticleOrchestraType), particleType)}({particleType})"
				: $"未知类型({particleType})";

			TShock.Log.ConsoleInfo($"[ParticleGuard] 玩家 {name} 发送非白名单粒子数据包 Type={typeName}，踢出服务器");
			AntiCheatLog.Record(name, player?.Account?.ID ?? 0, "particle", "kick",
				$"发送非白名单粒子数据包 {typeName}");
			try
			{
				player?.Kick("恶意粒子数据", true);
			}
			catch { }
		}

		// ════════════════════════════════════════════
		//  /lightning 指令：持续劈闪
		// ════════════════════════════════════════════

		/// <summary>
		/// /lightning <玩家> [时长=120f] [每帧=5] [all|self]
		/// /lightning stop
		///
		/// 持续劈闪模式：
		///   时长    —— 帧数后缀 f（如 120f = 120 帧 = 2 秒），秒数后缀 s 或无后缀（如 10s / 10 = 10 秒）
		///   每帧    —— 每帧发送的闪电数量，上限 100
		///   可见性  —— self（默认，仅目标玩家可见）/ all（全服可见）
		/// 例：/lightning 玩家 120f 5 self = 劈 2 秒，每帧 5 道，仅该玩家可见
		/// 服务端广播走 NetManager.Broadcast / SendToClient，不经过 NetManager.Read，
		/// 不受防线拦截影响 —— 同时作为反制是否误伤广播通道的验证工具。
		/// </summary>
		public static void LightningCommand(CommandArgs args)
		{
			// lightning 子功能开关：粒子防线关闭时禁止劈闪（与 BugFixes 配置联动）
			if (!Enabled)
			{
				args.Player.SendErrorMessage("粒子防线已关闭，无法使用劈闪指令。可在服务器设置中开启任一粒子防护开关后重试。");
				return;
			}

			if (args.Parameters.Count < 1)
			{
				args.Player.SendInfoMessage(
					"用法: /lightning <玩家> [时长=120f] [每帧=5] [all|self]  —— 持续劈闪；/lightning stop 停止");
				args.Player.SendInfoMessage(
					"  时长: 帧数加 f（120f=2秒）或秒数（10s/10=10秒）；每帧上限 100；默认仅目标玩家可见（self）");
				return;
			}

			// stop：停止当前劈闪
			if (args.Parameters[0].Equals("stop", StringComparison.OrdinalIgnoreCase))
			{
				if (_session == null)
				{
					args.Player.SendInfoMessage("当前没有进行中的劈闪。");
					return;
				}
				var old = _session;
				_session = null;
				args.Player.SendSuccessMessage($"已停止劈闪（剩余 {old.FramesLeft * old.PerFrame} 道未劈）。");
				TShock.Log.ConsoleInfo($"[ParticleGuard] {args.Player.Name} 停止了劈闪");
				return;
			}

			var players = TSPlayer.FindByNameOrID(args.Parameters[0]);
			if (players.Count == 0)
			{
				args.Player.SendErrorMessage("玩家不存在。");
				return;
			}
			if (players.Count > 1)
			{
				args.Player.SendMultipleMatchError(players.Select(p => p.Name));
				return;
			}

			var target = players[0];
			if (!target.Active)
			{
				args.Player.SendErrorMessage($"玩家 {target.Name} 不在线，无法在其位置召唤闪电。");
				return;
			}

			// 时长：默认 120f（2 秒），支持 f（帧）/ s 或无后缀（秒）
			int frames = DefaultDurationFrames;
			if (args.Parameters.Count >= 2)
			{
				if (!TryParseDuration(args.Parameters[1], out frames))
				{
					args.Player.SendErrorMessage("时长格式无效。示例: 120f（帧）/ 10s 或 10（秒）。");
					return;
				}
			}
			frames = Math.Clamp(frames, 1, MaxFrames);

			// 每帧数量：默认 5，钳制 1~MaxPerFrame
			int perFrame = DefaultPerFrame;
			if (args.Parameters.Count >= 3 && !int.TryParse(args.Parameters[2], out perFrame))
			{
				args.Player.SendErrorMessage("每帧数量必须是整数。");
				return;
			}
			perFrame = Math.Clamp(perFrame, 1, MaxPerFrame);

			// 可见性：默认 self（仅目标玩家可见），显式 all 才全服可见
			bool targetOnly = true;
			if (args.Parameters.Count >= 4)
			{
				var vis = args.Parameters[3].ToLowerInvariant();
				if (vis == "all")
					targetOnly = false;
				else if (vis != "self")
				{
					args.Player.SendErrorMessage("可见性参数无效，仅支持 self / all。");
					return;
				}
			}

			// 总道数兜底：帧 × 每帧超过上限时压缩帧数
			long totalBolts = (long)frames * perFrame;
			if (totalBolts > MaxTotalBolts)
			{
				frames = (int)Math.Max(1, MaxTotalBolts / perFrame);
				totalBolts = (long)frames * perFrame;
				args.Player.SendInfoMessage($"总道数超过上限 {MaxTotalBolts}，时长已压缩为 {frames} 帧。");
			}

			// 替换旧会话，启动新劈闪
			_session = new LightningSession
			{
				TargetIndex = target.Index,
				TargetOnly = targetOnly,
				FramesLeft = frames,
				PerFrame = perFrame
			};

			double seconds = frames / (double)FrameRate;
			args.Player.SendSuccessMessage(
				$"开始劈闪玩家 {target.Name}：时长 {frames} 帧（{seconds:F1} 秒），每帧 {perFrame} 道（共 {totalBolts} 道，≈{perFrame * FrameRate} 道/秒）。" +
				(targetOnly ? "（仅该玩家可见）" : "（全服可见）"));
			if (perFrame > 20)
				args.Player.SendInfoMessage("提示: 每帧 >20 道时客户端渲染负担较重，建议降低或使用 self。");
			TShock.Log.ConsoleInfo($"[ParticleGuard] {args.Player.Name} 启动劈闪: 目标={target.Name}, 帧={frames}, 每帧={perFrame}, 可见={(!targetOnly ? "all" : "self")}");
		}

		/// <summary>
		/// 解析时长字符串 → 帧数。
		///   120f → 120 帧；10s / 10 → 10 秒 = 600 帧。
		/// </summary>
		private static bool TryParseDuration(string raw, out int frames)
		{
			frames = 0;
			if (string.IsNullOrWhiteSpace(raw))
				return false;

			var t = raw.Trim();
			if (t.EndsWith("f", StringComparison.OrdinalIgnoreCase))
			{
				if (!int.TryParse(t[..^1], out frames) || frames <= 0)
					return false;
				return true;
			}

			string numPart = t.EndsWith("s", StringComparison.OrdinalIgnoreCase) ? t[..^1] : t;
			if (!int.TryParse(numPart, out int sec) || sec <= 0)
				return false;

			frames = sec * FrameRate;
			return true;
		}

		/// <summary>
		/// 游戏主循环驱动：每帧发送指定数量的闪电，直到时长（帧数）耗尽。
		/// GameUpdate 约每秒触发 60 次（每 tick 一次）。
		/// </summary>
		private static void ObserveRainbowBoulders()
		{
			if (!WhitelistReviewEnabled) return;
			// 每帧只扫描一次弹幕池，为尚未发过粒子的巨石也记录来源；不按玩家重复扫描。
			for (int i = 0; i < Main.maxProjectiles; i++)
				ObserveRainbowBoulder(Main.projectile[i]);
		}

		private static void ObserveRainbowBoulder(Projectile? projectile)
		{
			if (!WhitelistReviewEnabled || projectile == null || !projectile.active || projectile.type != ParticleSourcePolicy.RainbowBoulderType) return;
			int owner = projectile.owner;
			if (owner >= 0 && owner < Main.maxPlayers && TShock.Players[owner] is { Active: true })
				BoulderSourcePolicy.Observe(owner);
		}

		private static void OnGameUpdate(EventArgs args)
		{
			ObserveRainbowBoulders();
			var session = _session;
			if (session == null)
				return;

			// 目标下线 → 自动停止
			var target = session.TargetIndex >= 0 && session.TargetIndex < TShock.Players.Length
				? TShock.Players[session.TargetIndex]
				: null;
			if (target == null || !target.Active)
			{
				_session = null;
				TShock.Log.ConsoleInfo($"[ParticleGuard] 劈闪目标 #{session.TargetIndex} 已下线，自动停止");
				return;
			}

			for (int i = 0; i < session.PerFrame; i++)
				SendLightningOnce(target, session.TargetOnly);
			session.FramesLeft--;

			if (session.FramesLeft <= 0)
			{
				_session = null;
				TShock.Log.ConsoleInfo("[ParticleGuard] 劈闪完成");
			}
		}

		/// <summary>发送单道闪电（复刻 TerraAngel LightningTool 的随机参数生成逻辑）</summary>
		private static void SendLightningOnce(TSPlayer target, bool targetOnly)
		{
			int direction = Main.rand.Next(0, 2) == 0 ? -1 : 1;
			var settings = new ParticleOrchestraSettings
			{
				PositionInWorld = target.TPlayer.position + new Vector2(Main.rand.Next(60 * 16) * direction, 0),
				UniqueInfoPiece = (int)new Color(Main.rand.Next(0, 255), Main.rand.Next(0, 255), Main.rand.Next(0, 255)).PackedValue,
				MovementVector = new Vector2(Main.rand.Next(0, 1145), 0f),
				IndexOfPlayerWhoInvokedThis = (byte)target.Index
			};

			var packet = NetParticlesModule.Serialize(ParticleOrchestraType.StormLightning, settings);
			if (targetOnly)
				NetManager.Instance.SendToClient(packet, target.Index);
			else
				NetManager.Instance.Broadcast(packet);
		}
	}
}
