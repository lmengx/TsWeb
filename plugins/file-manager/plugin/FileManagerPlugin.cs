using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWeb.FileManagement;

[ApiVersion(2, 1)]
public sealed class FileManagerPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "FileManager";
    public override string Author => "TSWeb";
    public override string Description => "独立文件管理：浏览、编辑、分块传输与删除";
    public override Version Version => new(1, 1, 0);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly FileStore store = new(AppDomain.CurrentDomain.BaseDirectory);

    public override void Initialize()
    {
        Route("list", a => store.List(a["path"]));
        Route("tree", a => store.Tree(a["path"], int.Parse(a["depth"] ?? "2")));
        Route("read", a => store.Read(Required(a, "path")));
        Route("write", a => store.Write(Required(a, "path"), a["content"] ?? "", Required(a, "version")));
        Route("delete", a => store.Delete(Required(a, "path"), Required(a, "version")));
        Route("create", a => store.Create(Required(a, "path"), a["directory"] == "true"));
        Route("move", a => store.Relocate(Required(a, "path"), Required(a, "destination"), Required(a, "version"), false));
        Route("copy", a => store.Relocate(Required(a, "path"), Required(a, "destination"), Required(a, "version"), true));
        Route("download", a => store.Download(Required(a, "path"), long.Parse(a["offset"] ?? "0"),
            int.Parse(a["length"] ?? FileStore.ChunkSize.ToString()), a["version"]));
        Route("upload/start", a => new { id = store.Begin(Required(a, "path"), long.Parse(Required(a, "total")),
            a["overwrite"] == "true", a["version"]) });
        Route("upload/chunk", a => store.Append(Required(a, "id"), long.Parse(Required(a, "offset")), Required(a, "data")));
        Route("upload/finish", a => store.Finish(Required(a, "id")));
        Route("upload/cancel", a => { store.Cancel(Required(a, "id")); return new { cancelled = true }; });
    }

    private sealed class RequestFields : Dictionary<string, string?>
    {
        public new string? this[string name] { get => this.GetValueOrDefault(name); set => base[name] = value; }
    }

    private static RequestFields ReadFields(RestRequestArgs args)
    {
        var fields = new RequestFields();
        foreach (var parameter in args.Request.QueryString) fields[parameter.Name] = parameter.Value;
        // 原生 TShock 直接使用 HttpListener，不会执行 Server 的表单解析。
        // 在本插件内解析表单，保留原生监听器并避免对参数二次解码。
        if (args.Request.Body.Length > 0)
        {
            if (args.Request.Body.Length > (FileStore.MaxText + 1024) * 3)
                throw new ArgumentException("请求体过大");
            if (args.Request.ContentType?.Value != "application/x-www-form-urlencoded")
                throw new ArgumentException("请使用表单编码提交文件操作");
            args.Request.Body.Position = 0;
            var decoded = new HttpServer.BodyDecoders.UrlDecoder().Decode(args.Request.Body,
                args.Request.ContentType, System.Text.Encoding.UTF8);
            foreach (var parameter in decoded.Parameters) fields[parameter.Name] = parameter.Value;
        }
        return fields;
    }

    private static string Required(RequestFields a, string name) => a[name]
        ?? throw new ArgumentException($"缺少参数：{name}");
    private void Route(string path, Func<RequestFields, object> handler)
    {
        var command = new SecureRestCommand("/data/file-manager/" + path, a =>
        {
            try { return new RestObject("200") { { "result", handler(ReadFields(a)) } }; }
            catch (FileNotFoundException ex) { return Error("404", ex.Message); }
            catch (DirectoryNotFoundException ex) { return Error("404", ex.Message); }
            catch (InvalidOperationException ex) { return Error("409", ex.Message); }
            catch (ArgumentException ex) { return Error("400", ex.Message); }
            catch (FormatException ex) { return Error("400", ex.Message); }
            catch (Exception ex) { return Error("500", ex.Message); }
        }, "tsweb.files.manage");
        TShock.RestApi.Register(command);
        routes.Add(command);
    }
    private static RestObject Error(string status, string error) => new(status) { { "error", error } };

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            store.Dispose();
            var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
            if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands)
                commands.RemoveAll(command => routes.Contains(command));
            routes.Clear();
        }
        base.Dispose(disposing);
    }
}
