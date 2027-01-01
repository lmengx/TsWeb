using System;
using System.Collections.Generic;

namespace TsWeb.Login;

// Source-linked, BCL-only read/challenge contract; no credentials cross this boundary.
public static class SessionPolicies
{
    private const string Key = "TSWeb.SessionPolicies.v1";
    private static Dictionary<string, Func<int, string, Dictionary<string, string>>> Registry
    {
        get
        {
            lock (AppDomain.CurrentDomain)
            {
                if (AppDomain.CurrentDomain.GetData(Key) is Dictionary<string, Func<int, string, Dictionary<string, string>>> registry) return registry;
                var created = new Dictionary<string, Func<int, string, Dictionary<string, string>>>(StringComparer.Ordinal);
                AppDomain.CurrentDomain.SetData(Key, created); return created;
            }
        }
    }
    public static Dictionary<string, string>? Read(string owner, int index, string action = "read")
    {
        Func<int, string, Dictionary<string, string>>? read;
        var registry = Registry;
        lock (registry) registry.TryGetValue(owner, out read);
        return read?.Invoke(index, action);
    }
    public static IDisposable Publish(string owner, Func<int, string, Dictionary<string, string>> read)
    {
        var registry = Registry;
        lock (registry) registry[owner] = read;
        return new Subscription(owner, read);
    }
    private sealed class Subscription(string owner, Func<int, string, Dictionary<string, string>> read) : IDisposable
    {
        public void Dispose()
        {
            var registry = Registry;
            lock (registry) if (registry.TryGetValue(owner, out var current) && ReferenceEquals(current, read)) registry.Remove(owner);
        }
    }
}
