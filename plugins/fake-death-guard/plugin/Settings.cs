using System.Text;
using System.Text.Json;
using System.Web;
using Rests;
using TShockAPI;

namespace TsWeb.FakeDeath;

internal sealed record Settings(string Mode, int[] Accounts)
{
    internal string? Reason(int account) => Mode != "auto" ? "仅记录" :
        Accounts.Length != 0 && !Accounts.Contains(account) ? "不在试用范围" : null;

    internal static Settings Parse(string value)
    {
        using var doc = JsonDocument.Parse(value);
        var o = doc.RootElement;
        var mode = o.GetProperty("mode").GetString();
        var ids = o.GetProperty("accounts").EnumerateArray().Select(n=>n.GetInt32()).ToArray();
        if (mode is not ("auto" or "observe" or "off") || ids.Length > 100 ||
            ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Length) throw new FormatException();
        return new(mode,ids);
    }
    internal string Json() => JsonSerializer.Serialize(new { mode=Mode, accounts=Accounts });
}

public sealed partial class GuardPlugin
{
    readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    readonly Queue<object> recent = new();
    Settings settings = new("observe",[]);
    string revision = Guid.NewGuid().ToString("N");
    string configPath = "";
    string warning = "";

    void LoadSettings()
    {
        configPath = Path.Combine(TShock.SavePath,"TSWeb","FakeDeathGuard","config.json");
        try
        {
            if (File.Exists(configPath)) settings = Settings.Parse(File.ReadAllText(configPath));
        }
        catch
        {
            settings = new("observe",[]);
            warning = "配置读取失败，已回退到仅记录。请核对后重新保存。";
            TShock.Log.ConsoleWarn("[FakeDeathGuard] "+warning);
        }
    }

    void Record(Session s,string result)
    {
        if (recent.Count == 30) recent.Dequeue();
        recent.Enqueue(new { time=DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), account=s.Account,
            frames=s.State.Frames, source=s.State.Source, result });
        TShock.Log.ConsoleInfo($"[FakeDeathGuard] 账号 {s.Account}，{s.State.Source}，计时 {s.State.Frames} 帧，{result}");
    }

    object Snapshot() => new { status="200", version=Version.ToString(), revision, mode=settings.Mode, accounts=settings.Accounts,
        warning, events=recent.Reverse().ToArray() };

    void RegisterRoutes()
    {
        foreach (var write in new[]{false,true})
        {
            var route = new SecureRestCommand("/data/fake-death-guard/config"+(write?"/set":""), args =>
            {
                if (!write) { lock (gate) return Snapshot(); }
                Settings next;
                string? expected;
                try
                {
                    var req = args.Request;
                    if (req?.Method != "POST" || req.ContentType?.Value != "application/x-www-form-urlencoded")
                        return new {status="400", error="需要表单请求"};
                    if (req.Form != null)
                    {
                        next=Settings.Parse(req.Form["config"] ?? "");
                        expected=req.Form["expectedRevision"];
                    }
                    else
                    {
                        var body = req.Body;
                        long pos=body.CanSeek ? body.Position : 0;
                        try
                        {
                            if (body.CanSeek) body.Position=0;
                            using var reader=new StreamReader(body,Encoding.UTF8,true,1024,true);
                            var form=HttpUtility.ParseQueryString(reader.ReadToEnd());
                            next=Settings.Parse(form["config"] ?? "");
                            expected=form["expectedRevision"];
                        }
                        finally { if (body.CanSeek) body.Position=pos; }
                    }
                }
                catch { return new {status="400",error="请核对模式和账号 ID"}; }
                lock (gate)
                {
                    if (!active || expected!=revision) return new {status="409",error="配置已变化，请重新读取"};
                    try
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(configPath)!);
                        File.WriteAllText(configPath+".tmp", next.Json());
                        File.Move(configPath+".tmp",configPath,true);
                    }
                    catch { return new {status="500",error="保存失败，原设置仍有效"}; }
                    settings=next;
                    revision=Guid.NewGuid().ToString("N");
                    if (next.Mode == "off") watching.Clear();
                    else foreach (var session in watching.Values) session.State.RecheckAt = 0;
                    warning="";
                    return Snapshot();
                }
            }, "tsweb.fake-death-guard.manage");
            TShock.RestApi.Register(route);
            routes.Add(route);
        }
    }
}
