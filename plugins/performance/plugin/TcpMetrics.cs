using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;

namespace TsWebPerformance;

internal static class TcpMetrics
{
    // Weak keys allow connection implementation assemblies to unload with their plugin.
    private static readonly ConditionalWeakTable<Type, FieldInfo[]> fields = new();
    private static readonly HashSet<string> fieldNames = new(StringComparer.OrdinalIgnoreCase)
        { "socket", "client", "connection", "inner", "real", "wrapped", "underlying", "transport", "innerSocket", "realSocket", "underlyingSocket" };
    public static ConnectionView Read(int id, string name, object? wrapper)
    {
        string? resolution = null;
        var source = OperatingSystem.IsWindows() ? "windows-tcp-info-v0" : OperatingSystem.IsLinux() ? "linux-tcp-info" : "unavailable";
        ConnectionView Details(ConnectionView value) => value with { SocketImplementation = wrapper?.GetType().FullName,
            SocketResolution = resolution, SampledAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
        try
        {
            var found = Resolve(wrapper); resolution = found.Path;
            if (found.Socket is not { } socket)
                return Details(new(id, name, source, null, null, null, found.Failure) { ErrorCode = "socket-not-found" });
            if (socket.SocketType != SocketType.Stream || socket.ProtocolType != ProtocolType.Tcp)
                return Details(new(id, name, source, null, null, null, "当前连接不是可读取的 TCP 流连接") { ErrorCode = "not-tcp" });
            if (OperatingSystem.IsWindows())
            {
                // Native Windows SDK mstcpip.h TCP_INFO_v0; version=0, RTT in microseconds.
                var bytes = new byte[256];
                var size = socket.IOControl(unchecked((int)0xD8000027), BitConverter.GetBytes(0u), bytes);
                if (size < 80) throw new InvalidOperationException("TCP_INFO 返回数据不完整");
                return Details(Windows(id, name, bytes));
            }
            if (OperatingSystem.IsLinux())
            {
                // Raw native constants avoid SocketOptionName remapping and libc-name assumptions.
                var bytes = new byte[256];
                var length = socket.GetRawSocketOption(6, 11, bytes);
                return Details(Linux(id, name, bytes.AsSpan(0, length)));
            }
            return Details(new(id, name, source, null, null, null, "当前系统尚不支持 TCP 延迟读取") { ErrorCode = "unsupported-os" });
        }
        catch (SocketException e)
        {
            return Details(new(id, name, source, null, null, null, "系统 TCP 指标读取失败：" + e.SocketErrorCode + "（错误码 " + e.NativeErrorCode + "）")
                { ErrorCode = e.SocketErrorCode + "/" + e.NativeErrorCode });
        }
        catch (Exception e) when (e is InvalidOperationException or ObjectDisposedException or NotSupportedException or MemberAccessException or ArgumentException)
        {
            return Details(new(id, name, source, null, null, null, e is ObjectDisposedException ? "连接已关闭，等待下次连接快照" :
                e is NotSupportedException ? "当前系统或 Socket 不支持读取 TCP 指标" : "TCP 指标读取失败：" + e.GetType().Name)
                { ErrorCode = e.GetType().Name });
        }
    }
    internal static ConnectionView Windows(int id, string name, ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < 80) throw new ArgumentException("TCP_INFO 返回数据不完整");
        var rtt = BitConverter.ToUInt32(bytes.Slice(20));
        return new(id, name, "windows-tcp-info-v0", rtt == 0 ? null : rtt / 1000d,
            null, BitConverter.ToUInt32(bytes.Slice(68)), rtt == 0 ? "连接尚无 RTT 样本" : null);
    }
    internal static ConnectionView Linux(int id, string name, ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < 76) throw new ArgumentException("TCP_INFO 返回数据不完整");
        var rtt = BitConverter.ToUInt32(bytes.Slice(68));
        return new(id, name, "linux-tcp-info", rtt == 0 ? null : rtt / 1000d,
            rtt == 0 ? null : BitConverter.ToUInt32(bytes.Slice(72)) / 1000d, null, rtt == 0 ? "连接尚无 RTT 样本" : null);
    }
    internal static (Socket? Socket, string? Path, string Failure) Resolve(object? wrapper)
    {
        var visited = new HashSet<object>(ReferenceEqualityComparer.Instance);
        bool limited = false;
        (Socket? Socket, string? Path) Find(object? value, string path, int depth)
        {
            if (value == null || visited.Contains(value)) return (null, null);
            if (visited.Count >= 32) { limited = true; return (null, null); }
            visited.Add(value);
            if (value is Socket socket) return (socket, path);
            if (value is TcpClient client) return (client.Client, path + ".Client");
            if (depth >= 8) { limited = true; return (null, null); }
            foreach (var field in fields.GetValue(value.GetType(), Fields))
            {
                try { var found = Find(field.GetValue(value), path + "." + field.Name, depth + 1); if (found.Socket != null) return found; }
                catch (Exception e) when (e is MemberAccessException or ObjectDisposedException or InvalidOperationException) { }
            }
            return (null, null);
        }
        var found = Find(wrapper, "connection", 0);
        return (found.Socket, found.Path, wrapper == null ? "连接快照中没有 Socket" : limited ? "Socket 包装超过 8 层或 32 个节点的探测上限" : "连接实现未暴露可识别的 Socket/TcpClient 字段");
    }
    private static FieldInfo[] Fields(Type type)
    {
        var result = new List<FieldInfo>();
        // GetFields alone misses private fields inherited from base wrappers.
        for (var current = type; current != null && current != typeof(object); current = current.BaseType)
            foreach (var field in current.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
            {
                var fieldType = field.FieldType;
                if (fieldType.IsValueType || fieldType == typeof(string)) continue;
                var name = field.Name.TrimStart('_');
                if (name.StartsWith('<') && name.Contains('>')) name = name[1..name.IndexOf('>')];
                if (typeof(Socket).IsAssignableFrom(fieldType) || typeof(TcpClient).IsAssignableFrom(fieldType) ||
                    fieldType.Name.Contains("Socket", StringComparison.OrdinalIgnoreCase) || fieldNames.Contains(name)) result.Add(field);
            }
        return result.Take(64).ToArray();
    }
}
