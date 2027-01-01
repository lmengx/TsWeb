using System;
using System.Collections;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace TsWeb.LocalHotload.Injector;

internal static class Program
{
	[DllImport("kernel32.dll", SetLastError = true)]
	private static extern nint VirtualAllocEx(SafeProcessHandle process, nint address, nuint size, uint allocation, uint protect);

	[DllImport("kernel32.dll", SetLastError = true)]
	private static extern bool VirtualFreeEx(SafeProcessHandle process, nint address, nuint size, uint kind);

	[DllImport("kernel32.dll", SetLastError = true)]
	private static extern bool WriteProcessMemory(SafeProcessHandle process, nint address, byte[] data, nuint size, out nuint written);

	[DllImport("kernel32.dll", SetLastError = true)]
	private static extern SafeWaitHandle CreateRemoteThread(SafeProcessHandle process, nint attributes, nuint stack, nint start, nint argument, uint flags, out uint id);

	[DllImport("kernel32.dll", SetLastError = true)]
	private static extern uint WaitForSingleObject(SafeWaitHandle handle, uint milliseconds);

	[DllImport("kernel32.dll", SetLastError = true)]
	private static extern bool GetExitCodeThread(SafeWaitHandle handle, out uint code);

	private static void Check(bool value, string message)
	{
		if (!value)
		{
			throw new InvalidOperationException(message);
		}
	}

	private static uint CallTarget(Process owned, string expectedExe, nint function, string argument)
	{
		Check(!owned.HasExited && string.Equals(owned.MainModule.FileName, expectedExe, StringComparison.OrdinalIgnoreCase), "目标进程身份已变化");
		byte[] bytes = Encoding.Unicode.GetBytes(argument + "\0");
		nint num = VirtualAllocEx(owned.SafeHandle, IntPtr.Zero, (nuint)bytes.Length, 12288u, 4u);
		if (num == IntPtr.Zero)
		{
			throw new Win32Exception(Marshal.GetLastWin32Error());
		}
		bool flag = true;
		try
		{
			if (!WriteProcessMemory(owned.SafeHandle, num, bytes, (nuint)bytes.Length, out var written) || written != (nuint)bytes.Length)
			{
				throw new Win32Exception(Marshal.GetLastWin32Error());
			}
			uint id;
			using SafeWaitHandle safeWaitHandle = CreateRemoteThread(owned.SafeHandle, IntPtr.Zero, 0u, function, num, 0u, out id);
			if (safeWaitHandle.IsInvalid)
			{
				throw new Win32Exception(Marshal.GetLastWin32Error());
			}
			if (WaitForSingleObject(safeWaitHandle, 10000u) != 0)
			{
				flag = false;
				throw new TimeoutException("原生附加超时；未重试，也未停止游戏进程");
			}
			if (!GetExitCodeThread(safeWaitHandle, out var code))
			{
				throw new Win32Exception(Marshal.GetLastWin32Error());
			}
			return code;
		}
		finally
		{
			if (flag)
			{
				VirtualFreeEx(owned.SafeHandle, num, 0u, 32768u);
			}
		}
	}

	private static ProcessModule[] Modules(Process process)
	{
		process.Refresh();
		return ((IEnumerable)process.Modules).Cast<ProcessModule>().ToArray();
	}

	private static nint RemoteLoadLibrary(Process target)
	{
		nint handle = NativeLibrary.Load("kernel32.dll");
		try
		{
			nint address = NativeLibrary.GetExport(handle, "LoadLibraryW");
			using Process process = Process.GetCurrentProcess();
			ProcessModule local = Modules(process).Single((ProcessModule m) => ((IntPtr)address).ToInt64() >= ((IntPtr)m.BaseAddress).ToInt64() && ((IntPtr)address).ToInt64() < ((IntPtr)m.BaseAddress).ToInt64() + m.ModuleMemorySize);
			return new IntPtr(((IntPtr)Modules(target).Single((ProcessModule m) => string.Equals(m.FileName, local.FileName, StringComparison.OrdinalIgnoreCase)).BaseAddress).ToInt64() + ((IntPtr)address).ToInt64() - ((IntPtr)local.BaseAddress).ToInt64());
		}
		finally
		{
			NativeLibrary.Free(handle);
		}
	}

	public static async Task Main(string[] args)
	{
		try
		{
			Check(OperatingSystem.IsWindows() && Environment.Is64BitProcess && Environment.Version.Major == 9, "热接入工具需要 Windows x64 / .NET 9");
			Check(args.Length == 1 && Path.IsPathFullyQualified(args[0]), "必须提供绝对路径的请求文件");
			Request request = Request.Read(args[0]);
			Check(request.Pid > 0 && Guid.TryParse(request.OperationId, out var _) && long.TryParse(request.StartedAt, out var _), "进程身份或操作编号无效");
			Check(request.ExecutablePath.IndexOfAny(new char[2] { '\r', '\n' }) < 0 && request.BundleDirectory.IndexOfAny(new char[2] { '\r', '\n' }) < 0, "路径无效");
			Check(Path.GetFileName(request.ExecutablePath).Equals("TShock.Server.exe", StringComparison.OrdinalIgnoreCase), "当前热接入仅支持 TShock.Server.exe");
			Check(Request.SamePath(AppContext.BaseDirectory, request.BundleDirectory), "工具资源目录不匹配");
			using JsonDocument manifest = JsonDocument.Parse(await File.ReadAllTextAsync(Path.Combine(request.BundleDirectory, "manifest.json")));
			foreach (JsonProperty item in manifest.RootElement.GetProperty("files").EnumerateObject())
			{
				Check(Path.GetFileName(item.Name) == item.Name, "资源清单路径无效");
				Check(Request.Hash(Path.Combine(request.BundleDirectory, item.Name)) == item.Value.GetString(), "热接入组件校验失败：" + item.Name);
			}
			JsonElement property = manifest.RootElement.GetProperty("receiver");
			Check(request.HostSha256 == property.GetProperty("sha256").GetString() && Request.Hash(request.HostPath) == request.HostSha256 && request.HostModuleId == property.GetProperty("moduleId").GetString(), "Host 与热接入组件不是同一套发行资源");
			using Process target = Process.GetProcessById(request.Pid);
			Check(!target.HasExited && Request.SamePath(target.MainModule.FileName, request.ExecutablePath) && target.StartTime.ToUniversalTime().Ticks.ToString() == request.StartedAt, "所选进程已变化，请重新扫描");
			Check(IsWow64Process(target.SafeHandle, out var wow) && !wow, "目标不是可核验的 Windows x64 进程");
			ProcessModule processModule = Modules(target).SingleOrDefault((ProcessModule m) => m.ModuleName.Equals("coreclr.dll", StringComparison.OrdinalIgnoreCase));
			Check(processModule != null && processModule.FileVersionInfo.FileMajorPart == 9, "目标不是已运行的 .NET 9 CoreCLR");
			string native = Path.GetFullPath(Path.Combine(request.BundleDirectory, "TsWeb.LocalHotload.Native.dll"));
			string fullPath = Path.GetFullPath(Path.Combine(request.BundleDirectory, "TsWeb.LocalHotload.Bootstrap.dll"));
			nint handle = NativeLibrary.Load(native);
			long num;
			try
			{
				num = ((IntPtr)NativeLibrary.GetExport(handle, "FirstLoadBootstrap")).ToInt64() - ((IntPtr)handle).ToInt64();
			}
			finally
			{
				NativeLibrary.Free(handle);
			}
			CallTarget(target, request.ExecutablePath, RemoteLoadLibrary(target), native);
			ProcessModule processModule2 = Modules(target).SingleOrDefault((ProcessModule m) => Request.SamePath(m.FileName, native));
			Check(processModule2 != null, "原生桥接未载入；未执行托管初始化");
			uint num2 = CallTarget(target, request.ExecutablePath, new IntPtr(((IntPtr)processModule2.BaseAddress).ToInt64() + num), fullPath + "\n" + Path.GetFullPath(args[0]));
			if (num2 != 0 && !File.Exists(request.ReceiptPath))
			{
				throw new InvalidOperationException($"托管引导失败：0x{num2:x8}");
			}
			Stopwatch elapsed = Stopwatch.StartNew();
			while (true)
			{
				Check(!target.HasExited && target.StartTime.ToUniversalTime().Ticks.ToString() == request.StartedAt, "游戏进程已退出或变化；未执行重启");
				if (File.Exists(request.ReceiptPath))
				{
					using JsonDocument receipt = JsonDocument.Parse(await File.ReadAllTextAsync(request.ReceiptPath));
					JsonElement state = receipt.RootElement;
					if (state.GetProperty("phase").GetString() != "scheduled")
					{
						if (state.GetProperty("success").GetBoolean())
						{
							using HttpClient http = new HttpClient(new HttpClientHandler
							{
								UseProxy = false
							})
							{
								Timeout = TimeSpan.FromSeconds(5L)
							};
							string host = state.GetProperty("connectHost").GetString();
							UriBuilder uriBuilder = new UriBuilder("http", host, state.GetProperty("restPort").GetInt32(), "/v2/server/status")
							{
								Query = "token=" + Uri.EscapeDataString(request.Token)
							};
							using JsonDocument jsonDocument = JsonDocument.Parse(await http.GetStringAsync(uriBuilder.Uri));
							Check(jsonDocument.RootElement.GetProperty("status").ToString() == "200", "Host 已激活，但认证 REST 验证未通过；请检查游戏日志");
						}
						Console.WriteLine(state.GetRawText());
						return;
					}
				}
				if (elapsed.Elapsed > TimeSpan.FromSeconds(25L))
				{
					break;
				}
				await Task.Delay(50);
			}
			throw new TimeoutException("等待热接入回执超时；未停止游戏进程，也不会自动重试。请先检查日志");
		}
		catch (Exception ex)
		{
			Console.WriteLine(JsonSerializer.Serialize(new
			{
				success = false,
				phase = "helper-failed",
				message = ex.GetBaseException().Message,
				retryable = false
			}, Request.Json));
		}
	}

	[DllImport("kernel32.dll", SetLastError = true)]
	private static extern bool IsWow64Process(SafeProcessHandle process, out bool wow64);
}
