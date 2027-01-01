using System;

namespace TsWeb.Identity;

// Only BCL delegates cross plugin assembly boundaries. SQL sources are supplied
// by the installed identity provider, never by REST parameters.
public static class DimensionAccountDirectory
{
    private const string Key = "TSWeb.DimensionAccountDirectory.v1";
    private static string Resolve(string field)
    {
        var read = AppDomain.CurrentDomain.GetData(Key) as Func<string, string>;
        return read?.Invoke(field) ?? "";
    }
    public static bool Managed => Resolve("managed") == "1";
    public static bool SharedCharacters => Managed && Resolve("shared") == "1";
    public static string Users => Managed ? Resolve("users") : "Users";
    public static string Characters => SharedCharacters ? "DimensionCharacterStats" : "tsCharacter";
    public static void RequireLocalAccounts()
    {
        if (Managed) throw new InvalidOperationException("该服账号由维度中心托管，请在维度中心管理账号。");
    }
    public static void RequireLocalCharacters()
    {
        if (SharedCharacters) throw new InvalidOperationException("该服使用中心共享存档，请在维度中心管理存档，不能修改本地 tsCharacter。");
    }
    public static IDisposable Publish(Func<string, string> read)
    {
        lock (AppDomain.CurrentDomain) AppDomain.CurrentDomain.SetData(Key, read);
        return new Subscription(read);
    }
    private sealed class Subscription : IDisposable
    {
        private readonly Func<string, string> read;
        internal Subscription(Func<string, string> read) { this.read = read; }
        public void Dispose()
        {
            lock (AppDomain.CurrentDomain)
                if (ReferenceEquals(AppDomain.CurrentDomain.GetData(Key), read)) AppDomain.CurrentDomain.SetData(Key, null);
        }
    }
}
