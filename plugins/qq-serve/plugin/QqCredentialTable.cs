using System.Data;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;

namespace TsWebQqBind;

public sealed record QqCredential(string Username, string Qq, string PasswordHash, string Uuid)
{
    public string Line => string.Join(":", new[] { Username, Qq, PasswordHash, Uuid }
        .Select(value => Convert.ToBase64String(Encoding.UTF8.GetBytes(value)))) + "\n";
    public string Fingerprint => QqCredentialTable.Digest(Line);
    public JObject Json() => new() { ["username"] = Username, ["qq"] = Qq, ["passwordHash"] = PasswordHash, ["uuid"] = Uuid };
}

/// <summary>Durable login source, separate from Users and SSC ownership.</summary>
public sealed class QqCredentialTable
{
    private readonly IDbConnection _db;
    private readonly object _gate = new();
    private Dictionary<string, QqCredential> _records = new(StringComparer.OrdinalIgnoreCase);
    public bool Enabled { get; private set; }
    public string Hash { get; private set; } = "";
    public long Generation { get; private set; }
    public int Count { get { lock (_gate) return _records.Count; } }
    public QqCredentialTable(IDbConnection db)
    {
        _db = db;
        Execute(null, "CREATE TABLE IF NOT EXISTS QqLoginCredentials (Username VARCHAR(255) PRIMARY KEY, Qq VARCHAR(20) NOT NULL, PasswordHash TEXT NOT NULL, Uuid VARCHAR(128) NOT NULL)");
        Execute(null, "CREATE TABLE IF NOT EXISTS QqLoginCredentialState (Id INTEGER PRIMARY KEY, Enabled INTEGER NOT NULL)");
        using (var cmd = Command(null, "SELECT Username,Qq,PasswordHash,Uuid FROM QqLoginCredentials"))
        using (var reader = cmd.ExecuteReader())
            while (reader.Read())
            {
                var row = new QqCredential(reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3));
                _records.Add(row.Username, row);
            }
        using (var cmd = Command(null, "SELECT Enabled FROM QqLoginCredentialState WHERE Id=1"))
            Enabled = Convert.ToInt32(cmd.ExecuteScalar() ?? 0) == 1;
        Hash = Calculate(_records.Values, Enabled);
    }
    public QqCredential? Find(string? name)
    {
        lock (_gate) return name != null && _records.TryGetValue(name, out var row) ? row : null;
    }
    public QqCredential[] Rows() { lock (_gate) return _records.Values.ToArray(); }
    public static string Digest(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
    public static string Calculate(IEnumerable<QqCredential> records, bool enabled) =>
        Digest("qq-credentials/2\n" + (enabled ? "1\n" : "0\n") + string.Concat(records.OrderBy(r => r.Username, StringComparer.Ordinal).Select(r => r.Line)));
    public bool Replace(JObject document, long? expectedGeneration = null)
    {
        if ((int?)document["protocol"] != 2 || document["syncCredentials"]?.Type != JTokenType.Boolean || document["records"] is not JArray records)
            throw new InvalidDataException("需要 QQ 登录凭据协议 2");
        var enabled = (bool)document["syncCredentials"]!;
        var next = new Dictionary<string, QqCredential>(StringComparer.OrdinalIgnoreCase);
        var qqs = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in records)
        {
            if (item is not JObject row || new[] { "username", "qq", "passwordHash", "uuid" }.Any(key => row[key]?.Type != JTokenType.String))
                throw new InvalidDataException("QQ 登录凭据字段不完整");
            var record = new QqCredential((string)row["username"]!, (string)row["qq"]!, (string)row["passwordHash"]!, (string)row["uuid"]!);
            if (string.IsNullOrWhiteSpace(record.Username) || record.Username != record.Username.Trim() || record.Username.Length > 32 ||
                (record.Qq.Length > 0 && !System.Text.RegularExpressions.Regex.IsMatch(record.Qq, "^[0-9]{5,15}$")) || record.PasswordHash.Length > 128 ||
                (record.Uuid.Length > 0 && !QqUuid.IsValidUuid(record.Uuid)) || !next.TryAdd(record.Username, record) || (record.Qq.Length > 0 && !qqs.Add(record.Qq)))
                throw new InvalidDataException("QQ 登录凭据包含无效或重复记录");
        }
        var hash = Calculate(next.Values, enabled);
        if (hash != (string?)document["hash"]) throw new InvalidDataException("QQ 登录凭据哈希不一致");
        lock (_gate)
        {
            if (expectedGeneration.HasValue && Generation != expectedGeneration) return false;
            if (hash == Hash) return true;
            Persist(next, enabled);
            _records = next; Enabled = enabled; Hash = hash; Generation++;
            return true;
        }
    }
    // No outbox: offline devices are saved locally and replaced by the authoritative snapshot on reconnect.
    public bool UpdateOffline(QqCredential expected, string uuid)
    {
        if (!QqUuid.IsValidUuid(uuid)) return false;
        lock (_gate)
        {
            if (!Enabled || !_records.TryGetValue(expected.Username, out var current) || current != expected) return false;
            if (current.Uuid == uuid) return true;
            var next = new Dictionary<string, QqCredential>(_records, StringComparer.OrdinalIgnoreCase) { [current.Username] = current with { Uuid = uuid } };
            Persist(next, Enabled);
            _records = next; Hash = Calculate(next.Values, Enabled); Generation++;
            return true;
        }
    }
    private void Persist(Dictionary<string, QqCredential> rows, bool enabled)
    {
        EnsureOpen();
        using var transaction = _db.BeginTransaction();
        Execute(transaction, "DELETE FROM QqLoginCredentials");
        foreach (var row in rows.Values)
            Execute(transaction, "INSERT INTO QqLoginCredentials (Username,Qq,PasswordHash,Uuid) VALUES (@0,@1,@2,@3)", row.Username, row.Qq, row.PasswordHash, row.Uuid);
        Execute(transaction, "DELETE FROM QqLoginCredentialState");
        Execute(transaction, "INSERT INTO QqLoginCredentialState (Id,Enabled) VALUES (1,@0)", enabled ? 1 : 0);
        transaction.Commit();
    }
    private IDbCommand Command(IDbTransaction? transaction, string sql, params object[] values)
    {
        EnsureOpen();
        var command = _db.CreateCommand(); command.CommandText = sql; command.Transaction = transaction;
        for (var i = 0; i < values.Length; i++)
        {
            var parameter = command.CreateParameter(); parameter.ParameterName = "@" + i; parameter.Value = values[i]; command.Parameters.Add(parameter);
        }
        return command;
    }
    // TShock may supply a closed connection and its other queries may close it later.
    // This connection belongs to TShock; QqBind opens it when needed and never disposes it.
    private void EnsureOpen()
    {
        if (_db.State == ConnectionState.Closed) _db.Open();
    }
    private void Execute(IDbTransaction? transaction, string sql, params object[] values)
    {
        using var command = Command(transaction, sql, values); command.ExecuteNonQuery();
    }
}
