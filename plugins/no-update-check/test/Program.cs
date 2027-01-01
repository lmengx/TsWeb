using NoUpdateCheck;
using TShockAPI;
using TerrariaApi.Server;

int passed = 0;
void Check(bool value, string label)
{ if (!value) throw new Exception(label); passed++; Console.WriteLine("PASS " + label); }
NoUpdateCheckPlugin Create() => new(new Terraria.Main());

TShock.UpdateManager = null;
using (var plugin = Create())
{
    plugin.Initialize();
    Check(ServerApi.Hooks.GameUpdate.Count == 1, "cold start waits for world");
    TShock.UpdateManager = new();
    var original = TShock.UpdateManager.Current;
    ServerApi.Hooks.GameUpdate.Fire();
    Check(ServerApi.Hooks.GameUpdate.Count == 0, "one-shot hook removed");
    var stub = TShock.UpdateManager.Current;
    Check(!ReferenceEquals(original, stub), "client replaced after world init");
    string result = await stub.GetStringAsync("https://invalid.invalid/not-contacted");
    Check(result.Contains("0.0.0.0"), "stub responds without network");
    plugin.Initialize();
    Check(ReferenceEquals(stub, TShock.UpdateManager.Current), "same instance install is idempotent");
    using (var duplicate = Create())
    {
        duplicate.Initialize();
        Check(ReferenceEquals(stub, TShock.UpdateManager.Current), "duplicate cannot capture another replacement");
    }
    Check(ReferenceEquals(stub, TShock.UpdateManager.Current), "duplicate unload preserves owner");
    plugin.Dispose();
    Check(ReferenceEquals(original, TShock.UpdateManager.Current), "unload restores original client");
    Check(original.Timeout > TimeSpan.Zero, "original client remains usable");
    bool disposed = false;
    try { await stub.GetAsync("https://invalid.invalid"); } catch (ObjectDisposedException) { disposed = true; }
    Check(disposed, "owned replacement disposed");
}
TShock.UpdateManager = null;
using (var waiting = Create())
{
    waiting.Initialize(); waiting.Dispose();
    Check(ServerApi.Hooks.GameUpdate.Count == 0, "unload while waiting removes callback");
}
TShock.UpdateManager = new();
using (var plugin = Create())
{
    plugin.Initialize();
    var external = new HttpClient();
    typeof(UpdateManager).GetField("_client", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
        .SetValue(TShock.UpdateManager, external);
    plugin.Dispose();
    Check(ReferenceEquals(external, TShock.UpdateManager.Current), "unload preserves later external client replacement");
    external.Dispose();
}
Console.WriteLine($"PASS: {passed} lifecycle checks (actual source; stubbed host; no server started)");
