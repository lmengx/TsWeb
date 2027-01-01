using System;
using System.Collections.Generic;

namespace TsWeb.Identity;

// Admin lookups are deliberately separate from the login identity and Users backup.
// Pass only BCL types across collectible Base / Dimensions assembly boundaries.
internal static class DimensionDevices
{
    private const string Key = "TSWeb.DimensionDevices.v1";
    internal static bool Present => AppDomain.CurrentDomain.GetData(Key) != null;
    internal static Dictionary<int, (string Name, string[] Uuids)> Read(int[]? ids)
    {
        var read = AppDomain.CurrentDomain.GetData(Key) as Func<int[]?, Dictionary<int, (string, string[])>>;
        if (read == null) throw new InvalidOperationException("维度设备查询未就绪，请检查维度组件版本");
        var result = read(ids);
        if (!ReferenceEquals(AppDomain.CurrentDomain.GetData(Key), read))
            throw new InvalidOperationException("维度组件已切换，请重试");
        return result;
    }

    internal static IDisposable Publish(Func<int[]?, Dictionary<int, (string Name, string[] Uuids)>> read)
    {
        lock (AppDomain.CurrentDomain) AppDomain.CurrentDomain.SetData(Key, read);
        return new Subscription(read);
    }

    private sealed class Subscription(Delegate read) : IDisposable
    {
        public void Dispose()
        {
            lock (AppDomain.CurrentDomain)
                if (ReferenceEquals(AppDomain.CurrentDomain.GetData(Key), read))
                    AppDomain.CurrentDomain.SetData(Key, null);
        }
    }
}
