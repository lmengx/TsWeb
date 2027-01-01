// Game/API stand-ins for isolated receiver tests. HTTP parsing, sockets and the
// request event pipeline use the real HttpServer.dll shipped with TShock.
using System.Net;
using System.Text;
using HttpServer;
using HttpServer.Headers;
using Newtonsoft.Json;

namespace Rests;

public class RestObject : Dictionary<string, object?>
{
    public RestObject(string status = "200") { this["status"] = status; }
    [JsonIgnore] public string Status => (string)this["status"]!;
    [JsonIgnore] public string Error { set => this["error"] = value; }
}
public class RestRequestArgs(IRequest request, IHttpContext context)
{
    public IRequest Request => request;
    public IHttpContext Context => context;
    public IParameterCollection Parameters => request.Parameters;
}
public class RestCommand(string uri, Func<RestRequestArgs, object> callback)
{
    public string UriTemplate => uri;
    public bool DoLog { get; set; }
    public Func<RestRequestArgs, object> Callback => callback;
}
public class SecureRestCommand(string uri, Func<RestRequestArgs, object> callback, params string[] permissions)
    : RestCommand(uri, callback)
{
    public string[] Permissions => permissions;
}
public class Rest
{
    private readonly List<RestCommand> commands = new();
    private HttpServer.HttpListener? listener;
    public bool Revoked;
    public int Port { get; private set; }
    public void Register(RestCommand command) => commands.Add(command);
    public void Start()
    {
        // Isolated ephemeral port only; never use a running game or panel.
        listener = HttpServer.HttpListener.Create(IPAddress.Loopback, 0);
        listener.RequestReceived += OnRequest;
        listener.Start(int.MaxValue);
        Port = listener.Port;
    }
    public void Stop() => listener?.Stop();
    private void OnRequest(object? sender, RequestEventArgs args)
    {
        var result = ProcessRequest(sender, args);
        args.Response.ContentType = new ContentTypeHeader("application/json; charset=utf-8");
        if (result is RestObject response && int.TryParse(response.Status, out var status)) args.Response.Status = (HttpStatusCode)status;
        var bytes = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(result));
        args.Response.Body.Write(bytes, 0, bytes.Length);
    }
    protected virtual object ProcessRequest(object? sender, RequestEventArgs args)
    {
        var path = args.Request.Uri.AbsolutePath.TrimEnd('/');
        if (path == "/fixture/revoke") { Revoked = true; return new RestObject(); }
        var command = commands.FirstOrDefault(c => string.Equals(c.UriTemplate, path, StringComparison.OrdinalIgnoreCase));
        if (command == null && path != "/tokentest" && path != "/v2/server/status" && path != "/v2/players/list")
            return new RestObject("404");
        var token = args.Request.Parameters["token"];
        if (string.IsNullOrEmpty(token)) return new RestObject("401");
        if (Revoked || (token != "test-token" && token != "read-only")) return new RestObject("403");
        if (command is SecureRestCommand secure && secure.Permissions.Contains("tshock.rest.manage") && token == "read-only")
            return new RestObject("403");
        return command?.Callback(new RestRequestArgs(args.Request, args.Context))
            ?? new RestObject { { "players", Array.Empty<object>() } };
    }
}
