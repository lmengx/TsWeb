using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text.Json;
using System.Threading;
using HttpServer;
using Rests;
using TShockAPI;
using TShockAPI.Configuration;
using Terraria;
using TerrariaApi.Server;
using TsWebHost;
// Rests.SecureRest.TokenData 是嵌套结构体；HttpServer/System.Net 都有 HttpListener，
// 这里显式指向 TShock 自己的实现，避免歧义。
using TokenData = Rests.SecureRest.TokenData;
using HttpListener = HttpServer.HttpListener;

namespace TsWeb.LocalHotload.Adapter;

public static class Activation
{
	private sealed class Operation(Request request)
	{
		private readonly BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;

		private int claim;

		private int finished;

		private Timer? deadline;

		private Timer? bucketTimer;

		private SecureRest? rest;

		private HttpListener? createdListener;

		private EventHandler<RequestEventArgs>? originalHandler;

		private Dictionary<string, TokenData>? oldTokens;

		private Dictionary<string, TokenData>? newTokens;

		private bool oldEnabled;

		private bool mutated;

		private bool createdHost;

		private TsWebHostPlugin? host;

		private PluginContainer? container;

		private int bootstrapThread;

		private bool activatedBeforeWorld;

		private bool activatedOnGameThread;

		private int activeRestPort;

		private bool replaceOld;

		private bool replacedReceivers;

		private readonly List<string> retiredModuleIds = new List<string>();

		private static List<PluginContainer> Plugins()
		{
			return (List<PluginContainer>)(typeof(ServerApi).GetField("plugins", BindingFlags.Static | BindingFlags.NonPublic)?.GetValue(null) ?? throw new MissingFieldException("ServerApi.plugins"));
		}

		public void Start()
		{
			try
			{
				Validate();
				bootstrapThread = Environment.CurrentManagedThreadId;
				PluginContainer[] existing = Receivers().ToArray();
				PluginContainer[] matching = existing.Where(IsBundleReceiver).ToArray();
				if (existing.Length == 1 && matching.Length == 1)
				{
					Reuse(matching[0]);
					return;
				}
				if (existing.Length > 0)
				{
					if (matching.Length > 0)
					{
						throw new InvalidOperationException("检测到多个 Host 实例（含与发行包不一致的旧版本），未改动现有实例；请重启一次 TShock 清理");
					}
					// 运行中的是旧版接收端：卸载旧实例并装载本发行包的配套版本，不再要求重启。
					replaceOld = true;
				}
				StartActivation();
			}
			catch (Exception error)
			{
				Fail(error);
			}
		}

		private static bool IsReceiver(PluginContainer container) =>
			((object)container.Plugin).GetType().Assembly.GetName().Name == "TsWebHost";

		private static List<PluginContainer> Receivers() => Plugins().Where(IsReceiver).ToList();

		private bool IsBundleReceiver(PluginContainer container) => string.Equals(
			((object)container.Plugin).GetType().Assembly.ManifestModule.ModuleVersionId.ToString("D"),
			request.HostModuleId, StringComparison.OrdinalIgnoreCase);

		private void Reuse(PluginContainer existing)
		{
			container = existing;
			TerrariaPlugin plugin = container.Plugin;
			host = (TsWebHostPlugin?)(object)(((plugin is TsWebHostPlugin) ? plugin : null) ?? throw new InvalidOperationException("Host 类型身份不匹配"));
			if (!container.Initialized)
			{
				throw new InvalidOperationException("现有 Host 尚未完成初始化");
			}
			if (typeof(Rest).GetField("listener", flags).GetValue(TShock.RestApi) == null)
			{
				throw new InvalidOperationException("现有 Host 的 REST 尚未启动，未接管不完整的实例");
			}
			ConfigureRest();
			VerifyTransport();
			Complete(success: true, "host-ready", "已复用运行中的配套 Host 并同步内存授权", retryable: false);
		}

		private void StartActivation()
		{
			if (Main.dedServ && Main.gameMenu && string.IsNullOrEmpty(Main.worldPathName) && Plugins().Count > 0 && Plugins().All((PluginContainer c) => c.Initialized))
			{
				Activate(beforeWorld: true);
			}
			else
			{
				request.Save(new
				{
					success = false,
					phase = "scheduled",
					operationId = request.OperationId,
					message = "等待 TShock 初始化完成或游戏线程执行热接入"
				});
				deadline = new Timer(delegate
				{
					Cancel();
				}, null, 20000, -1);
				Main.OnTickForThirdPartySoftwareOnly += Tick;
			}
		}

		private void Validate()
		{
			Version? version = typeof(TShock).Assembly.GetName().Version;
			if ((object)version == null || version.Major != 6 || Environment.Version.Major != 9)
			{
				throw new NotSupportedException("当前热接入仅支持配套 TShock 6 / .NET 9 Windows x64");
			}
			string fullPath = Path.GetFullPath(Path.Combine(TShock.SavePath, "config.json"));
			if (!Request.SamePath(fullPath, request.ConfigPath))
			{
				throw new InvalidOperationException("游戏实际配置目录与所选配置不一致，未执行激活：" + fullPath);
			}
			using JsonDocument jsonDocument = JsonDocument.Parse(File.ReadAllText(Path.Combine(request.BundleDirectory, "manifest.json")));
			foreach (JsonElement item in jsonDocument.RootElement.GetProperty("apis").EnumerateArray())
			{
				string name = item.GetProperty("name").GetString() ?? "";
				string expected = item.GetProperty("moduleId").GetString() ?? "";
				string recordedVersion = item.TryGetProperty("version", out JsonElement value) ? value.GetString() ?? "" : "";
				Assembly[] array = (from a in AppDomain.CurrentDomain.GetAssemblies()
					where a.GetName().Name == name
					select a).ToArray();
				if (array.Length == 0)
				{
					throw new NotSupportedException("运行中的游戏框架缺少程序集：" + name);
				}
				if (array.Length > 1)
				{
					throw new NotSupportedException("运行中的游戏框架存在多个同名程序集：" + name);
				}
				if (string.Equals(array[0].ManifestModule.ModuleVersionId.ToString("D"), expected, StringComparison.OrdinalIgnoreCase))
				{
					continue;
				}
				// 同一条 TShock 版本线的重编译/打补丁会改变 MVID，但适配器用到的私有字段布局一致；
				// 这里按版本前缀放行并留下告警，避免把可用环境直接挡死（字段真缺失时下面的检查会报出来）。
				Version? actual = array[0].GetName().Version;
				string expectedLine = string.Join('.', recordedVersion.Split('.').Take(2));
				string actualLine = actual == null ? "" : $"{actual.Major}.{actual.Minor}";
				if (expectedLine != actualLine)
				{
					throw new NotSupportedException("运行中的游戏框架与热接入适配器不匹配：" + name + "（运行 " + actual + "，适配器按 " + recordedVersion + " 构建）");
				}
				TShock.Log.ConsoleWarn($"[TsWebHost] 热接入适配器记录的是 {name} {recordedVersion}（MVID 不同），按同版本线继续；如后续报字段缺失，请改用与服务器同版构建的发行包");
			}
			if (TShock.RestApi == null)
			{
				throw new InvalidOperationException("TShock 尚未初始化 REST 对象，请先完成游戏服启动");
			}
			if ((object)typeof(Rest).GetField("listener", flags) == null)
			{
				throw new MissingFieldException("Rest.listener");
			}
			if ((object)typeof(Rest).GetField("tokenBucketTimer", flags) == null)
			{
				throw new MissingFieldException("Rest.tokenBucketTimer");
			}
			if ((object)typeof(Rest).GetMethod("OnRequest", flags) == null)
			{
				throw new MissingMethodException("Rest.OnRequest");
			}
			if ((object)typeof(Rest).GetMethod("DegradeBucket", flags) == null)
			{
				throw new MissingMethodException("Rest.DegradeBucket");
			}
		}

		private void Cancel()
		{
			if (Interlocked.CompareExchange(ref claim, 2, 0) == 0)
			{
				Main.OnTickForThirdPartySoftwareOnly -= Tick;
				deadline?.Dispose();
				Complete(success: false, "waiting-initialization", (replaceOld
					? "TShock 尚未进入可接入的初始化状态，或游戏线程无响应；未改动运行中的旧版接收端，也不会在超时后延迟替换。请稍后重新扫描"
					: "TShock 尚未进入可接入的初始化状态，或游戏线程无响应；请稍后重新扫描。未重启游戏服，也不会在超时后延迟激活"), retryable: true);
			}
		}

		private void Tick()
		{
			if (Interlocked.CompareExchange(ref claim, 1, 0) == 0)
			{
				Main.OnTickForThirdPartySoftwareOnly -= Tick;
				deadline?.Dispose();
				Activate(beforeWorld: false);
			}
		}

		private void Activate(bool beforeWorld)
		{
			try
			{
				Validate();
				if (replaceOld)
				{
					// 先把运行中的旧版接收端整体退役（停 REST 传输、注销钩子、移出插件容器），
					// 再装载配套新版；新版装载失败时如实报错，绝不静默保留半套状态。
					RetireOldReceivers();
				}
				else if (Plugins().Any((PluginContainer c) => ((object)c.Plugin).GetType().Assembly.GetName().Name == "TsWebHost"))
				{
					throw new InvalidOperationException("等待期间已出现其他 Host，未重复初始化");
				}
				Main val = (Main)(typeof(ServerApi).GetField("game", BindingFlags.Static | BindingFlags.NonPublic)?.GetValue(null));
				if (val is null)
				{
					throw new InvalidOperationException("未取得当前游戏实例");
				}
				Main val2 = val;
				ConfigureRest();
				host = new TsWebHostPlugin(val2);
				container = new PluginContainer((TerrariaPlugin)(object)host);
				createdHost = true;
				Plugins().Add(container);
				container.Initialize();
				VerifyTransport();
				activatedBeforeWorld = beforeWorld;
				activatedOnGameThread = !beforeWorld;
				string message = replaceOld
					? (beforeWorld
						? "已在选世界阶段卸载旧版接收端并装载配套新版，无需启动世界或重启；继续部署 Base"
						: "已在原游戏进程卸载旧版接收端并装载配套新版，无需重启；继续验证接收端与 Base")
					: (beforeWorld
						? "已在选世界阶段热接入 TsWebHost，无需启动世界或重启；继续部署 Base"
						: "已在原游戏进程热接入 TsWebHost，无需重启；继续验证接收端与 Base");
				Complete(success: true, "host-ready", message, retryable: false);
			}
			catch (Exception error)
			{
				Fail(error);
			}
		}

		/// <summary>
		/// 退役本进程里所有 TsWebHost 容器（旧版可能不止一个）。
		/// 程序集本身无法真正卸载，但插件级退役必须完整：停 REST 传输、注销钩子、
		/// 排空待执行动作并移出 ServerApi 容器列表；旧宿主下的业务插件容器保留在
		/// 容器列表里，由新版 Host.Initialize 接管（AdoptRunningPlugins）。
		/// </summary>
		private void RetireOldReceivers()
		{
			PluginContainer[] receivers = Receivers().ToArray();
			if (receivers.Length == 0)
			{
				return;
			}
			var failures = new List<Exception>();
			foreach (PluginContainer item in receivers)
			{
				retiredModuleIds.Add(((object)item.Plugin).GetType().Assembly.ManifestModule.ModuleVersionId.ToString("D"));
				try
				{
					item.Plugin.Dispose();
				}
				catch (Exception error)
				{
					failures.Add(error);
				}
				Plugins().Remove(item);
			}
			replacedReceivers = true;
			if (failures.Count > 0)
			{
				throw new AggregateException("旧版接收端卸载未完整完成：" + string.Join("；", failures.Select(failure => failure.Message)), failures);
			}
		}

		private void ConfigureRest()
		{
			rest = TShock.RestApi;
			int num = (activeRestPort = request.RestPort.GetValueOrDefault(((Rest)rest).Port));
			if ((num < 1 || num > 65535) ? true : false)
			{
				throw new InvalidOperationException("REST 端口需为 1-65535 的整数");
			}
			if (request.RestPort.HasValue && typeof(Rest).GetField("listener", flags).GetValue(rest) != null && ((Rest)rest).Port != num)
			{
				throw new InvalidOperationException($"现有 REST 已监听端口 {((Rest)rest).Port}，无法在运行中切换到 {num}；请先停止占用服务后重新扫描。游戏服未重启。 ");
			}
			oldEnabled = ((ConfigFile<TShockSettings>)(object)TShock.Config).Settings.RestApiEnabled;
			PropertyInfo property = typeof(SecureRest).GetProperty("AppTokens");
			oldTokens = (Dictionary<string, TokenData>)property.GetValue(rest);
			Dictionary<string, TokenData> dictionary = new Dictionary<string, TokenData>(oldTokens);
			string token = request.Token;
			TokenData value = default(TokenData);
			value.Username = "TSWeb";
			value.UserGroupName = "superadmin";
			dictionary[token] = value;
			newTokens = dictionary;
			mutated = true;
			Thread.MemoryBarrier();
			property.GetSetMethod(nonPublic: true).Invoke(rest, new object[1] { newTokens });
			Thread.MemoryBarrier();
			FieldInfo field = typeof(Rest).GetField("listener", flags);
			if (field.GetValue(rest) == null)
			{
				FieldInfo field2 = typeof(Rest).GetField("tokenBucketTimer", flags);
				if (field2.GetValue(rest) != null)
				{
					throw new InvalidOperationException("REST timer 状态不一致，拒绝接管");
				}
				originalHandler = (EventHandler<RequestEventArgs>)Delegate.CreateDelegate(typeof(EventHandler<RequestEventArgs>), rest, typeof(Rest).GetMethod("OnRequest", flags));
				try
				{
					createdListener = HttpListener.Create(((Rest)rest).Ip, num);
					createdListener.RequestReceived += originalHandler;
					field.SetValue(rest, createdListener);
					createdListener.Start(int.MaxValue);
				}
				catch (SocketException ex) when (ex.SocketErrorCode == SocketError.AddressAlreadyInUse || ex.ErrorCode == 10048)
				{
					throw new InvalidOperationException($"REST 端口 {num} 已被其他进程占用，无法热接入。请修改所选 TShock 实例的 RestApiPort，或停止占用该端口的其他 REST 服务后重新扫描。游戏服未重启，配置未作为运行成功处理。", ex);
				}
				MethodInfo degrade = typeof(Rest).GetMethod("DegradeBucket", flags);
				bucketTimer = new Timer(delegate
				{
					try
					{
						degrade.Invoke(rest, null);
					}
					catch (Exception ex2)
					{
						TShock.Log.Error(ex2.ToString());
					}
				}, null, TimeSpan.Zero, TimeSpan.FromMinutes(Math.Max(1, ((ConfigFile<TShockSettings>)(object)TShock.Config).Settings.RESTRequestBucketDecreaseIntervalMinutes)));
				field2.SetValue(rest, bucketTimer);
			}
			((ConfigFile<TShockSettings>)(object)TShock.Config).Settings.RestApiEnabled = true;
		}

		private void VerifyTransport()
		{
			if (host == null || Plugins().Count((PluginContainer c) => ((object)c.Plugin).GetType().Assembly.GetName().Name == "TsWebHost") != 1)
			{
				throw new InvalidOperationException("Host 实例数校验失败");
			}
			Type typeFromHandle = typeof(TsWebHostPlugin);
			object value = typeof(Rest).GetField("listener", flags).GetValue(rest);
			if ((bool?)typeFromHandle.GetField("_attachFailed", flags)?.GetValue(host) != false || typeFromHandle.GetField("_restListener", flags)?.GetValue(host) != value)
			{
				throw new InvalidOperationException("Host 未接入当前 TShock REST listener");
			}
		}

		private void Fail(Exception error)
		{
			List<string> list = new List<string>();
			if (createdHost)
			{
				try
				{
					TsWebHostPlugin? obj = host;
					if (obj != null)
					{
						((TerrariaPlugin)obj).Dispose();
					}
				}
				catch (Exception ex)
				{
					list.Add(ex.Message);
				}
				if (container != null)
				{
					Plugins().Remove(container);
				}
			}
			if (mutated && rest != null)
			{
				try
				{
					bucketTimer?.Dispose();
					if (createdListener != null)
					{
						if (originalHandler != null)
						{
							createdListener.RequestReceived -= originalHandler;
						}
						try
						{
							createdListener.Stop();
						}
						finally
						{
							typeof(Rest).GetField("listener", flags).SetValue(rest, null);
							typeof(Rest).GetField("tokenBucketTimer", flags).SetValue(rest, null);
						}
					}
				}
				catch (Exception ex2)
				{
					list.Add(ex2.Message);
				}
				try
				{
					PropertyInfo property = typeof(SecureRest).GetProperty("AppTokens");
					if (property.GetValue(rest) == newTokens)
					{
						property.GetSetMethod(nonPublic: true).Invoke(rest, new object[1] { oldTokens });
					}
					((ConfigFile<TShockSettings>)(object)TShock.Config).Settings.RestApiEnabled = oldEnabled;
				}
				catch (Exception ex3)
				{
					list.Add(ex3.Message);
				}
			}
			if (mutated || createdHost || replacedReceivers)
			{
				AppDomain.CurrentDomain.SetData("TsWeb.LocalHotload.Tainted.v1", true);
			}
			Complete(success: false, "activation-failed", error.GetBaseException().Message
				+ ((list.Count > 0) ? ("；回滚异常：" + string.Join("；", list)) : "")
				+ (replacedReceivers ? "；旧版接收端已卸载，请重启一次 TShock 恢复接收端" : ""), retryable: false);
		}

		private void Complete(bool success, string phase, string message, bool retryable)
		{
			if (Interlocked.Exchange(ref finished, 1) != 0)
			{
				return;
			}
			try
			{
				SecureRest? obj = rest;
				IPAddress iPAddress = ((obj != null) ? ((Rest)obj).Ip : null) ?? IPAddress.Loopback;
				Request obj2 = request;
				string operationId = request.OperationId;
				int processId = Environment.ProcessId;
				int? restPort;
				if (activeRestPort <= 0)
				{
					SecureRest? obj3 = rest;
					restPort = ((obj3 != null) ? new int?(((Rest)obj3).Port) : ((int?)null));
				}
				else
				{
					restPort = activeRestPort;
				}
				obj2.Save(new
				{
					success = success,
					phase = phase,
					message = message,
					retryable = retryable,
					operationId = operationId,
					pid = processId,
					restPort = restPort,
					connectHost = ((iPAddress.Equals(IPAddress.Any) || iPAddress.Equals(IPAddress.IPv6Any)) ? "127.0.0.1" : iPAddress.ToString()),
					reused = (!createdHost && host != null),
					initializedOnGameThread = activatedOnGameThread,
					activatedBeforeWorld = activatedBeforeWorld,
					activationMode = ((!createdHost) ? "reuse" : (activatedBeforeWorld ? "before-world" : "game-thread")),
					pluginDirectory = Path.GetFullPath(ServerApi.ServerPluginsDirectoryPath),
					bootstrapThread = bootstrapThread,
					activationThread = Environment.CurrentManagedThreadId,
					receiverModuleId = ((object)host)?.GetType().Assembly.ManifestModule.ModuleVersionId.ToString("D"),
					receiverInstances = ((host != null) ? 1 : 0),
					replaced = replacedReceivers,
					retiredReceivers = retiredModuleIds.ToArray()
				});
			}
			finally
			{
				Request.ProcessGate().Release();
			}
		}
	}

	public static void Start(string file)
	{
		new Operation(Request.Read(file)).Start();
	}
}
