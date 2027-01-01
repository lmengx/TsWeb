using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Loader;
using System.Threading;

namespace TsWeb.LocalHotload.Bootstrap;

public static class Entry
{
	private sealed class SharedContext(string directory, string hostPath, string hostModuleId)
		: AssemblyLoadContext("tsweb-local-hotload:" + Guid.NewGuid().ToString("N"))
	{
		protected override Assembly? Load(AssemblyName name)
		{
			Assembly[] array = (from a in AppDomain.CurrentDomain.GetAssemblies()
				where a.GetName().Name == name.Name
				select a).ToArray();
			Assembly assembly = array.FirstOrDefault((Assembly a) => a.GetName().FullName == name.FullName);
			// 接收端属于"可被面板整批替换"的程序集：本进程里已有同 MVID 的实例才复用，
			// 否则必须从发行包路径装载。旧版已经加载时不能抛身份不匹配而放弃升级。
			if (name.Name == "TsWebHost")
			{
				if (assembly != null && string.Equals(assembly.ManifestModule.ModuleVersionId.ToString("D"), hostModuleId,
					StringComparison.OrdinalIgnoreCase))
				{
					return assembly;
				}
				return LoadFromAssemblyPath(hostPath);
			}
			if (assembly != null)
			{
				return assembly;
			}
			if (array.Length != 0)
			{
				throw new FileLoadException("运行中的共享程序集身份不匹配：" + name.FullName);
			}
			if (name.Name == "TsWeb.LocalHotload.Adapter")
			{
				return LoadFromAssemblyPath(Path.Combine(directory, name.Name + ".dll"));
			}
			return null;
		}
	}

	private static readonly object ContextGate = new object();

	public static int Enter(nint argument, int bytes)
	{
		Request request = null;
		SemaphoreSlim semaphoreSlim = null;
		bool flag = false;
		try
		{
			if (bytes < 4 || bytes > 65536)
			{
				return 400;
			}
			string text = Marshal.PtrToStringUni(argument, bytes / 2 - 1);
			request = Request.Read(text);
			using Process process = Process.GetCurrentProcess();
			if (process.Id != request.Pid || process.StartTime.ToUniversalTime().Ticks.ToString() != request.StartedAt || !Request.SamePath(process.MainModule.FileName, request.ExecutablePath))
			{
				return 403;
			}
			if (Environment.Version.Major != 9)
			{
				throw new NotSupportedException("热接入当前只支持 .NET 9");
			}
			if (!Guid.TryParse(request.OperationId, out var _) || request.Token.Length < 32 || !Request.SamePath(Path.GetDirectoryName(typeof(Entry).Assembly.Location), request.BundleDirectory) || Request.Hash(request.HostPath) != request.HostSha256)
			{
				throw new InvalidDataException("热接入资源或请求身份无效");
			}
			object data = AppDomain.CurrentDomain.GetData("TsWeb.LocalHotload.Tainted.v1");
			if (data is bool && (bool)data)
			{
				throw new InvalidOperationException("此前热接入的回滚未完整完成，拒绝重复附加；请检查游戏日志");
			}
			semaphoreSlim = Request.ProcessGate();
			flag = semaphoreSlim.Wait(0);
			if (!flag)
			{
				request.Save(new
				{
					success = false,
					phase = "busy",
					message = "该游戏进程已有热接入操作，未重复执行",
					retryable = false
				});
				return 0;
			}
			// 旧版接收端在运行时不再提前放弃：由 Activation 按 MVID 决定"复用"还是
			// "卸载旧实例并装载本发行包的配套接收端"。每次注入都用独立 ALC，避免上一批
			// Adapter/Host 程序集把新版本绑死。
			SharedContext context = new SharedContext(request.BundleDirectory, request.HostPath, request.HostModuleId);
			lock (ContextGate)
			{
				context.LoadFromAssemblyPath(Path.Combine(request.BundleDirectory, "TsWeb.LocalHotload.Adapter.dll"))
					.GetType("TsWeb.LocalHotload.Adapter.Activation", throwOnError: true).GetMethod("Start").Invoke(null, new object[1] { text });
			}
			return 0;
		}
		catch (Exception ex)
		{
			if (flag)
			{
				semaphoreSlim?.Release();
			}
			request?.Save(new
			{
				success = false,
				phase = "bootstrap-failed",
				message = ex.GetBaseException().Message,
				retryable = false
			});
			return 500;
		}
	}
}
