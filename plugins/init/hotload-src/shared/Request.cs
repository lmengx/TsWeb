using System;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;

namespace TsWeb.LocalHotload;

internal sealed class Request
{
	public const string GateKey = "TsWeb.LocalHotload.Gate.v1";

	public const string TaintedKey = "TsWeb.LocalHotload.Tainted.v1";

	public static readonly JsonSerializerOptions Json = new JsonSerializerOptions
	{
		PropertyNameCaseInsensitive = true,
		PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
		WriteIndented = true
	};

	public string OperationId { get; set; } = "";

	public int Pid { get; set; }

	public string StartedAt { get; set; } = "";

	public string ExecutablePath { get; set; } = "";

	public string ConfigPath { get; set; } = "";

	public string HostPath { get; set; } = "";

	public string HostModuleId { get; set; } = "";

	public string HostSha256 { get; set; } = "";

	public string BundleDirectory { get; set; } = "";

	public string ReceiptPath { get; set; } = "";

	public string Token { get; set; } = "";

	public int? RestPort { get; set; }

	public static Request Read(string file)
	{
		return JsonSerializer.Deserialize<Request>(File.ReadAllText(file), Json) ?? throw new InvalidDataException("Missing request");
	}

	public void Save(object state)
	{
		string text = ReceiptPath + ".pending";
		File.WriteAllText(text, JsonSerializer.Serialize(state, Json));
		File.Move(text, ReceiptPath, overwrite: true);
	}

	public static string Hash(string file)
	{
		return Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();
	}

	public static bool SamePath(string left, string right)
	{
		return string.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(left)), Path.TrimEndingDirectorySeparator(Path.GetFullPath(right)), StringComparison.OrdinalIgnoreCase);
	}

	public static SemaphoreSlim ProcessGate()
	{
		lock (AppDomain.CurrentDomain)
		{
			SemaphoreSlim semaphoreSlim = AppDomain.CurrentDomain.GetData("TsWeb.LocalHotload.Gate.v1") as SemaphoreSlim;
			if (semaphoreSlim == null)
			{
				semaphoreSlim = new SemaphoreSlim(1, 1);
				AppDomain.CurrentDomain.SetData("TsWeb.LocalHotload.Gate.v1", semaphoreSlim);
			}
			return semaphoreSlim;
		}
	}
}
