using System;
using System.Collections.Generic;
using System.Linq;

namespace TsWeb.Login;

// Source-linked into each plugin. Only BCL types cross assembly/load-context boundaries.
// 0 = ordinary login, 1 = provider owns verification, 2 = reserved but unavailable.
public static class LoginProviders
{
    private const string Key = "TSWeb.LoginProviders.v1";
    private static Dictionary<string, Func<string, int>> Registry
    {
        get
        {
            lock (AppDomain.CurrentDomain)
            {
                if (AppDomain.CurrentDomain.GetData(Key) is Dictionary<string, Func<string, int>> registry) return registry;
                registry = new(StringComparer.Ordinal);
                AppDomain.CurrentDomain.SetData(Key, registry);
                return registry;
            }
        }
    }
    public static IDisposable Publish(string owner, Func<string, int> resolve)
    {
        var registry = Registry;
        lock (registry) registry[owner] = resolve;
        return new Subscription(owner, resolve);
    }
    public static bool Contains(string owner)
    {
        var registry = Registry;
        lock (registry) return registry.ContainsKey(owner);
    }
    public static int ResolveOwner(string owner, string name)
    {
        Func<string, int>? provider;
        var registry = Registry;
        lock (registry) registry.TryGetValue(owner, out provider);
        try { return provider?.Invoke(name) ?? 0; } catch { return 2; }
    }
    public static int Resolve(string name)
    {
        var dimension = ResolveOwner("dimensions", name);
        if (dimension != 0) return dimension;
        Func<string, int>[] providers;
        var registry = Registry;
        lock (registry) providers = registry.Values.ToArray();
        var result = 0;
        foreach (var provider in providers)
        {
            try
            {
                var claim = provider(name);
                if (claim < 0 || claim > 2) return 2;
                result = Math.Max(result, claim);
            }
            catch { return 2; } // Unavailable verification must never become automatic registration.
        }
        return result;
    }
    private sealed class Subscription(string owner, Func<string, int> resolve) : IDisposable
    {
        public void Dispose()
        {
            var registry = Registry;
            lock (registry)
                if (registry.TryGetValue(owner, out var current) && ReferenceEquals(current, resolve)) registry.Remove(owner);
        }
    }
}
