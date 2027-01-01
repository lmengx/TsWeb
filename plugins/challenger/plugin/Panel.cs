using System.Collections.Concurrent;
using System.Reflection;
using System.Text;
using System.Web;
using Newtonsoft.Json;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace Challenger;

public partial class Challenger
{
    private sealed class Work(string? json, string? revision)
    {
        internal readonly string? Json = json, Revision = revision;
        internal readonly TaskCompletionSource<object> Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int State;
    }
    private readonly object gate = new();
    private readonly SettingsStore settings = new(Config.FilePath);
    private readonly ConcurrentQueue<Work> requests = new();
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private bool live;
    private const string Route = "/data/challenger/config";
    private static List<RestCommand>? Registry =>
        typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) as List<RestCommand>;

    private void StartPanel()
    {
        if (ServerApi.Plugins.Any(p => p.Plugin != this && (p.Plugin.Name is "Challenger" or "TsWebChallenger" or "bossAIModded"
                || p.Plugin.GetType().FullName == typeof(Challenger).FullName))
            || Commands.ChatCommands.Any(c => c.Names.Any(n => n is "cenable" or "ctip" or "cf" or "bossai")))
            throw new InvalidOperationException("挑战者已加载或命令冲突，请先停用独立版 Challenger.dll 和 bossAIModded.dll");
        if (Registry == null || Registry.Any(x => x.UriTemplate is Route or Route + "/set"))
            throw new InvalidOperationException("挑战者 REST 未就绪或路由冲突");
        config = settings.Reload();
        foreach (bool write in new[] { false, true })
        {
            var route = new SecureRestCommand(Route + (write ? "/set" : ""), a => Request(a, write), "tsweb.challenger.manage");
            TShock.RestApi.Register(route);
            routes.Add(route);
        }
        Main.OnTickForThirdPartySoftwareOnly += Drain;
        live = true;
    }

    private object Request(RestRequestArgs args, bool write)
    {
        string? json = null, expected = null;
        if (write)
        {
            var req = args.Request;
            if (req == null || !string.Equals(req.Method, "POST", StringComparison.OrdinalIgnoreCase))
                return new { status = "405", error = "写入只接受 POST" };
            if (!string.Equals(req.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
                return new { status = "400", error = "请使用表单编码" };
            if (req.Form != null)
            {
                json = req.Form["config"];
                expected = req.Form["expectedRevision"];
            }
            else
            {
                var body = req.Body;
                long pos = body.CanSeek ? body.Position : 0;
                try
                {
                    if (body.CanSeek) body.Position = 0;
                    using var reader = new StreamReader(body, Encoding.UTF8, true, 1024, leaveOpen: true);
                    char[] chars = new char[262145];
                    int n = reader.ReadBlock(chars, 0, chars.Length);
                    if (n == chars.Length) return new { status = "400", error = "表单过长" };
                    var form = HttpUtility.ParseQueryString(new string(chars, 0, n));
                    json = form["config"];
                    expected = form["expectedRevision"];
                }
                finally { if (body.CanSeek) body.Position = pos; }
            }
            if (json == null || json.Length > 262144 || expected?.Length != 64 || !expected.All(char.IsAsciiHexDigit))
                return new { status = "400", error = "配置或版本号无效" };
        }
        var work = new Work(json, expected);
        lock (gate)
        {
            if (!live || requests.Count >= 16) return new { status = "503", error = "挑战者暂不可用" };
            requests.Enqueue(work);
        }
        if (work.Done.Task.Wait(8000)) return work.Done.Task.Result;
        bool cancelled = Interlocked.CompareExchange(ref work.State, 2, 0) == 0;
        return new { status = "504", error = cancelled ? "请求超时，已取消" : "保存结果待确认，请重新读取" };
    }

    private void Drain()
    {
        if (requests.IsEmpty) return;
        lock (gate)
        {
            if (!live) return;
            while (requests.TryDequeue(out var work))
            {
                if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
                try
                {
                    if (work.Json != null) Apply(settings.Save(work.Json, work.Revision!));
                    work.Done.TrySetResult(new { status = "200", plugin = Name, version = Version.ToString(),
                        itemBalanceConnected = balance?.Connected == true,
                        revision = settings.Revision, config = SettingsStore.Export(config) });
                }
                catch (SettingsConflict) { work.Done.TrySetResult(new { status = "409", error = "配置已变更，请先重读。若手动修改了文件，请先执行 /reload。" }); }
                catch (JsonException) { work.Done.TrySetResult(new { status = "400", error = "配置数据不符合要求" }); }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError("[挑战者] " + ex.Message);
                    work.Done.TrySetResult(new { status = "500", error = "配置处理失败，请重新读取核对" });
                }
            }
        }
    }

    private void StopPanel()
    {
        lock (gate)
        {
            live = false;
            Main.OnTickForThirdPartySoftwareOnly -= Drain;
            Registry?.RemoveAll(routes.Contains);
            routes.Clear();
            while (requests.TryDequeue(out var w)) w.Done.TrySetResult(new { status = "503", error = "挑战者已卸载" });
        }
    }

    private void Apply(Config next)
    {
        var previous = config;
        config = next;
        bossModule?.Reconfigure(previous);
        veins.Clear();
        bonusLoot.Clear();
        ResetSurvivalCharges();
        if (!next.enableChallenge || !next.enableMonsterSucksBlood) BloodBagProj.ClearAll();
        if (!next.enableChallenge || !next.enableArmorEffect) Collect.worldevent = 0;
    }

    private void LoadConfig(ReloadEventArgs args)
    {
        lock (gate)
        {
            if (!live) return;
            try
            {
                Apply(settings.Reload());
                args.Player?.SendSuccessMessage("挑战者配置已重新加载");
            }
            catch (Exception e)
            {
                TShock.Log.ConsoleError("[挑战者] " + e.Message);
                args.Player?.SendErrorMessage("挑战者重载失败，请检查配置文件");
            }
        }
    }

    private void BossCommand(CommandArgs args)
    {
        string command = args.Parameters.Count == 0 ? "toggle" : args.Parameters[0].ToLowerInvariant();
        if (args.Parameters.Count > 1 || command is not ("toggle" or "status" or "状态"))
        {
            args.Player.SendInfoMessage("用法 /bossai 或 /bossai status");
            return;
        }
        lock (gate)
        {
            if (!live) return;
            if (command == "toggle")
            {
                var next = SettingsStore.Export(config);
                next["BossModEnabled"] = !config.BossModEnabled;
                try { Apply(settings.Save(next.ToString(), settings.Revision)); }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError("[挑战者] " + ex.Message);
                    args.Player.SendErrorMessage("请先核对配置并重新加载");
                    return;
                }
            }
            args.Player.SendInfoMessage($"挑战模式{(config.enableChallenge ? "已开启" : "已关闭")}，Boss AI 魔改{(config.BossModEnabled ? "已开启" : "已关闭")}。");
        }
    }

    private void EnableModel(CommandArgs args)
    {
        if (args.Parameters.Count != 0) { args.Player.SendInfoMessage("使用 /cenable 切换挑战模式"); return; }
        lock (gate)
        {
            if (!live) return;
            var next = SettingsStore.Export(config);
            next["enableChallenge"] = !config.enableChallenge;
            try { Apply(settings.Save(next.ToString(), settings.Revision)); }
            catch (Exception ex) { TShock.Log.ConsoleError("[挑战者] " + ex.Message); args.Player.SendErrorMessage("请先核对配置并重新加载"); return; }
            TSPlayer.All.SendInfoMessage("挑战模式已" + (config.enableChallenge ? "开启" : "关闭"));
        }
    }
}
