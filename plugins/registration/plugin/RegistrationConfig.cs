using Newtonsoft.Json.Linq;

namespace TsWebRegistration;

public sealed record RegistrationConfig(string Mode, bool LoginFix, string KickPasswordMessage)
{
    public const string DefaultMessage = "密码错误\n你正在尝试登录一个已有的账号，请输入角色密码。遗忘密码联系管理员\n如果这是你第一次进服，说明你的角色名已被占用，请更换";
}

public sealed class RegistrationConfigStore(Func<string> savePath)
{
    private readonly object _gate = new();
    private RegistrationConfig _current = new("default", true, RegistrationConfig.DefaultMessage);
    public RegistrationConfig Current => Volatile.Read(ref _current);
    private string FilePath => Path.Combine(savePath(), "TSWeb", "Registration.json");
    public void Load()
    {
        lock (_gate)
        {
            if (!File.Exists(FilePath))
            {
                Persist(new("default", true, RegistrationConfig.DefaultMessage));
                return;
            }
            var document = JObject.Parse(File.ReadAllText(FilePath));
            if (document.Value<int?>("schema") != 2) throw new InvalidDataException("不支持此注册登录配置版本，请使用本版本配置格式");
            if (document["mode"]?.Type != JTokenType.String || document["loginFix"]?.Type != JTokenType.Boolean || document["kickPasswordMessage"]?.Type != JTokenType.String)
                throw new InvalidDataException("注册登录配置字段缺失");
            var mode = document.Value<string>("mode")!;
            if (mode is not ("default" or "auto" or "block")) throw new InvalidDataException("无效的注册模式");
            var text = document.Value<string>("kickPasswordMessage")!;
            var loginFix = document.Value<bool>("loginFix");
            if (string.IsNullOrWhiteSpace(text) || text.Length > 2000) throw new InvalidDataException("无效的密码提示文本");
            Volatile.Write(ref _current, new(mode, loginFix, text));
        }
    }
    public void Update(string? mode = null, string? text = null, bool? loginFix = null)
    {
        lock (_gate)
        {
            var next = Current with { Mode = mode ?? Current.Mode, KickPasswordMessage = text ?? Current.KickPasswordMessage, LoginFix = loginFix ?? Current.LoginFix };
            if (next.Mode is not ("default" or "auto" or "block") || string.IsNullOrWhiteSpace(next.KickPasswordMessage) || next.KickPasswordMessage.Length > 2000)
                throw new InvalidDataException("无效的注册登录配置");
            Persist(next);
        }
    }
    private void Persist(RegistrationConfig value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
        var document = File.Exists(FilePath) ? JObject.Parse(File.ReadAllText(FilePath)) : new JObject();
        document["schema"] = 2; document["mode"] = value.Mode;
        document["loginFix"] = value.LoginFix; document["kickPasswordMessage"] = value.KickPasswordMessage;
        var temporary = FilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try { File.WriteAllText(temporary, document.ToString()); File.Move(temporary, FilePath, true); Volatile.Write(ref _current, value); }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}
