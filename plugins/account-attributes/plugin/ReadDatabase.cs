using System.Data;

namespace TsWebAccountAttributes;

// Capture the provider and its configuration at initialization. HTTP readers own and
// dispose their connections; they never run statistics on TShock's game connection.
internal sealed class ReadDatabase(IDbConnection source)
{
    private readonly Type provider = source.GetType();
    private readonly string connectionString = source.ConnectionString;
    // MySQL may redact credentials from ConnectionString after Open(). Its
    // provider clone retains those settings without extracting or logging them.
    private readonly ICloneable cloneable = source as ICloneable;
    private readonly IDbConnection gameConnection = source;

    public IDbConnection Open()
    {
        var connection = (cloneable != null ? cloneable.Clone() : Activator.CreateInstance(provider)) as IDbConnection
            ?? throw new InvalidOperationException("账号统计数据库不支持独立读取连接");
        if (ReferenceEquals(connection, gameConnection))
            throw new InvalidOperationException("账号统计数据库未创建独立连接");
        try
        {
            if (cloneable == null) connection.ConnectionString = connectionString;
            if (connection.State == ConnectionState.Closed) connection.Open();
            if (connection.State != ConnectionState.Open)
                throw new InvalidOperationException("账号统计数据库连接未就绪");
            return connection;
        }
        catch { connection.Dispose(); throw; }
    }
}
