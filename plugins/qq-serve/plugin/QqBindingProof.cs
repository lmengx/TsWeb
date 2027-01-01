using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebQqBind;

// The proof comes from the authenticated in-game account, never from a role name
// submitted in QQ. Tokens expire and are valid only for the exact pending role.
public sealed class QqBindingProof : IDisposable
{
    private sealed record Proof(string Username, string Uuid, DateTime At);
    private readonly ConcurrentDictionary<string, Proof> _proofs = new();
    private readonly Command _command;
    public QqBindingProof()
    {
        _command = new Command(new List<string>(), Verify, "qqbind") { AllowServer = false, DoLog = false };
        Commands.ChatCommands.Add(_command);
    }
    private void Verify(CommandArgs args)
    {
        foreach (var entry in _proofs)
            if (DateTime.UtcNow - entry.Value.At > TimeSpan.FromMinutes(3)) _proofs.TryRemove(entry.Key, out _);
        var player = args.Player;
        if (!player.IsLoggedIn || player.Account == null)
        { player.SendErrorMessage("请先登录要绑定的游戏账号，再输入 /qqbind 验证码。"); return; }
        if (args.Parameters.Count != 1 || !Regex.IsMatch(args.Parameters[0], "^[0-9a-f]{24}$"))
        { player.SendErrorMessage("请在 QQ 群发送：@机器人 绑定 角色名，再输入机器人给出的 /qqbind 指令。"); return; }
        if (!QqUuid.IsValidUuid(player.UUID))
        { player.SendErrorMessage("当前设备 UUID 无效，无法验证绑定。"); return; }
        if (QqCredentialSync.BackendConnection() == null)
        { player.SendErrorMessage("绑定后台未连接，请稍后重试。"); return; }
        if (_proofs.Count >= 1000)
        { player.SendErrorMessage("验证请求较多，请稍后重试。"); return; }
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(args.Parameters[0]))).ToLowerInvariant();
        var proof = new Proof(player.Account.Name, player.UUID, DateTime.UtcNow);
        if (!_proofs.TryAdd(hash, proof) && _proofs[hash].Username != proof.Username)
        { player.SendErrorMessage("此验证码已使用，请重新发起绑定。"); return; }
        player.SendSuccessMessage("账号归属验证已提交，请查看 QQ 群中的绑定结果和机器人私信。");
    }
    public object Read(RestRequestArgs args)
    {
        string? hash; try { hash = args.Parameters["hash"]; } catch { hash = null; }
        if (hash == null || !Regex.IsMatch(hash, "^[0-9a-f]{64}$")) return new RestObject("400") { { "error", "Invalid proof hash" } };
        if (!_proofs.TryGetValue(hash, out var proof) || DateTime.UtcNow - proof.At > TimeSpan.FromMinutes(3))
            return new RestObject { { "found", false } };
        return new RestObject { { "found", true }, { "username", proof.Username }, { "uuid", proof.Uuid } };
    }
    public void Dispose() { Commands.ChatCommands.Remove(_command); _proofs.Clear(); }
}
