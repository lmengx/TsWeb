using System.Reflection;
using System.Text;
using Terraria;
using TShockAPI;
using TsWebCrossVersion;
using GameMain = Terraria.Main;

static partial class Checks
{
    static int checks;
    static void Check(bool value, string label) { if (!value) throw new Exception(label); checks++; }
    static void Error(Action action, int status) { try { action(); throw new Exception("Expected error"); } catch (CrossVersionException e) { Check(e.Status == status, "error status"); } }
    static byte[] Hello(int protocol) { string version = "Terraria" + protocol; return [(byte)1, (byte)version.Length, ..Encoding.ASCII.GetBytes(version)]; }
    static void Receive(int player, int protocol)
    {
        Netplay.Clients[player].State = 0;
        var b = new MessageBuffer { whoAmI = player };
        Array.Fill(b.readBuffer, (byte)0xCD); byte[] input = Hello(protocol); input.CopyTo(b.readBuffer, 7);
        byte[] original = b.readBuffer.ToArray(); b.GetData(7, input.Length, out _);
        Check(b.readBuffer.SequenceEqual(original), "handshake restores buffer and trailing frames");
    }
    static void StoreChecks()
    {
        string dir = Path.Combine(TShock.SavePath, "store-tests"); var store = new AdmissionStore(dir);
        Check(!store.State.Config.AllowAnyVersion && store.State.Config.MinimumProtocol == 319, "safe defaults");
        foreach (int p in new[] { 1, 99, 100, 319, 326, 329, 999, 1000, int.MaxValue }) Check(AdmissionStore.ReadHello(Hello(p)) == p, "hello parsing");
        foreach (byte[] b in new[] { Array.Empty<byte>(), new byte[] { 1, 11, 84 }, Hello(0), Hello(100).Concat(new byte[] { 48 }).ToArray(), Hello(319).Concat(new byte[] { 0 }).ToArray() }) Check(AdmissionStore.ReadHello(b) == -1, "malformed hello rejected");
        Check(store.Decide(319, 326, "1.4.5.8", true) == "unsupported", "not installed stays rejected");
        foreach (var entry in store.Catalog.Values)
            store.Install(store.State.Revision, entry.Package.Id, Convert.ToBase64String(entry.Bytes), entry.Hash);
        Check(store.State.Enabled!.Length == 0 && store.Decide(319, 326, "1.4.5.8", true) == "unsupported", "download defaults disabled");
        foreach (string id in store.State.Installed.Where(id => id.StartsWith("326-"))) store.SetEnabled(store.State.Revision, id, true, 326, "1.4.5.8", true);
        Check(store.Decide(319, 326, "1.4.5.8", true) == "adapted", "legacy package activated");
        Check(store.Decide(329, 326, "1.4.5.8", true) == "adapted", "modern package activated");
        Check(store.Decide(319, 329, "1.4.6.1", true) == "unsupported", "wrong base cannot activate");
        Check(store.Decide(319, 326, "1.4.5.7", true) == "unsupported", "same protocol wrong game version cannot activate");
        Check(store.Decide(319, 326, "1.4.5.8", false) == "unsupported", "failed adapter cannot activate");
        store.SetEnabled(store.State.Revision, "326-319", false, 326, "1.4.5.8", true);
        Check(store.Decide(319, 326, "1.4.5.8", true) == "unsupported" && File.Exists(Path.Combine(dir, "packages", "326-319.json")), "disable stops admission and retains file");
        Check(new AdmissionStore(dir).State.Enabled!.SequenceEqual(store.State.Enabled!), "disabled intent survives reload");
        Error(() => store.SetEnabled(store.State.Revision, "326-319", true, 329, "1.4.6.1", true), 409);
        Error(() => store.SetEnabled(store.State.Revision, "326-319", true, 326, "1.4.5.8", false), 409);
        Error(() => store.SetEnabled(0, "326-319", true, 326, "1.4.5.8", true), 409);
        store.SetEnabled(store.State.Revision, "326-319", true, 326, "1.4.5.8", true);
        // A failed state commit must leave the registered file intact.
        string statePath = Path.Combine(dir, "state.json"), backupPath = Path.Combine(dir, "state.backup");
        long beforeFailure = store.State.Revision;
        File.Move(statePath, backupPath); Directory.CreateDirectory(statePath);
        try { store.Delete(store.State.Revision, "326-319"); throw new Exception("commit failure was not propagated"); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Check(File.Exists(Path.Combine(dir, "packages", "326-319.json")) && store.State.Revision == beforeFailure, "failed delete commit preserves file and previous state"); }
        finally { Directory.Delete(statePath); File.Move(backupPath, statePath); }
        // An interrupted deletion may only leave an unregistered, inactive file.
        var crashState = store.State with { Installed = ["326-329"], Enabled = ["326-329"] };
        File.WriteAllText(statePath, Newtonsoft.Json.JsonConvert.SerializeObject(crashState, AdmissionStore.Json));
        var afterCrash = new AdmissionStore(dir);
        Check(!afterCrash.State.Installed.Contains("326-319") && afterCrash.Decide(319, 326, "1.4.5.8", true) == "unsupported", "interrupted delete residue cannot reactivate or block startup");
        File.WriteAllText(statePath, Newtonsoft.Json.JsonConvert.SerializeObject(store.State, AdmissionStore.Json));
        store.Delete(store.State.Revision, "326-319");
        Check(!File.Exists(Path.Combine(dir, "packages", "326-319.json")) && !store.State.Installed.Contains("326-319") && !store.State.Enabled!.Contains("326-319"), "delete removes file and enabled registration");
        Check(store.Decide(319, 326, "1.4.5.8", true) == "unsupported", "delete stops adapted admission");
        Error(() => store.SetEnabled(store.State.Revision, "326-319", true, 326, "1.4.5.8", true), 400);
        var reinstall = store.Catalog["326-319"];
        store.Install(store.State.Revision, "326-319", Convert.ToBase64String(reinstall.Bytes), reinstall.Hash);
        Check(!store.State.Enabled!.Contains("326-319"), "redownload remains disabled");
        store.SetEnabled(store.State.Revision, "326-319", true, 326, "1.4.5.8", true);
        store.Save(store.State.Revision, new(true, 327));
        Check(store.Decide(319, 326, "1.4.5.8", true) == "below-minimum", "minimum overrides installed legacy");
        Check(store.Decide(326, 326, "1.4.5.8", true) == "below-minimum", "minimum overrides native");
        Check(store.Decide(329, 326, "1.4.5.8", true) == "adapted", "allowed adapted keeps translation");
        Check(store.Decide(330, 326, "1.4.5.8", true) == "unadapted", "unknown allowed without adaptation");
        store.Save(store.State.Revision, new(false, 999));
        Check(store.Decide(319, 326, "1.4.5.8", true) == "adapted", "disabled switch ignores threshold");
        Error(() => store.Save(0, new()), 409);
        Error(() => store.Save(store.State.Revision, new(true, 0)), 400);
        Error(() => store.Install(store.State.Revision, "../bad", "", ""), 400);
        var payload = store.Catalog["326-319"];
        Error(() => store.Install(store.State.Revision, "326-319", Convert.ToBase64String([1, 2]), payload.Hash), 400);
        var loaded = new AdmissionStore(dir); Check(loaded.State == store.State || loaded.State.Revision == store.State.Revision && loaded.State.Installed.SequenceEqual(store.State.Installed), "persisted state reload");
        string stateFile = Path.Combine(dir, "state.json");
        var old = Newtonsoft.Json.Linq.JObject.Parse(File.ReadAllText(stateFile)); old.Remove("enabled"); File.WriteAllText(stateFile, old.ToString());
        Check(new AdmissionStore(dir).State.Enabled!.SequenceEqual(store.State.Installed), "original download-auto-enable format migration preserves intent");
        File.WriteAllText(Path.Combine(dir, "packages", "326-319.json"), "tampered");
        try { _ = new AdmissionStore(dir); throw new Exception("tampering accepted"); } catch (InvalidDataException) { checks++; }
    }
    static void InitializationFailureChecks()
    {
        TerrariaApi.Server.ServerApi.Hooks.ServerLeave.FailNextMainRegistration = true;
        using (var failed = new CrossVersionPlugin(new GameMain()))
        {
            try { failed.Initialize(); throw new Exception("initialization failure was not propagated"); }
            catch (InvalidOperationException e) when (e.Message == "controlled main registration failure") { checks++; }
        }
        Check(TerrariaApi.Server.ServerApi.Hooks.GameUpdate.Count == 0, "partial initialization removes earlier update callback");
        Check(TerrariaApi.Server.ServerApi.Hooks.ServerLeave.Count == 0, "partial initialization releases both adapter callbacks");
        using var recovered = new CrossVersionPlugin(new GameMain()); recovered.Initialize();
        Check(TerrariaApi.Server.ServerApi.Hooks.GameUpdate.Count == 1, "reload works after partial registration failure");
    }
    static void HookChecks()
    {
        using var plugin = new CrossVersionPlugin(new GameMain()); plugin.Initialize();
        var store = (AdmissionStore)typeof(CrossVersionPlugin).GetField("store", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(plugin)!;
        int before = MessageBuffer.Received.Count; Receive(1, 319); Check(MessageBuffer.Received.Count == before && NetMessage.Rejected.Last().Player == 1, "gate rejects legacy before download");
        Receive(2, 329); Check(MessageBuffer.Received.Count == before && NetMessage.Rejected.Last().Player == 2, "gate rejects modern before download");
        Receive(3, 326); Check(Netplay.Clients[3].State == 1, "native remains direct");
        foreach (var entry in store.Catalog.Values) store.Install(store.State.Revision, entry.Package.Id, Convert.ToBase64String(entry.Bytes), entry.Hash);
        before = MessageBuffer.Received.Count; Receive(1, 319); Receive(2, 329);
        Check(MessageBuffer.Received.Count == before, "download alone does not admit through real hooks");
        foreach (string id in store.State.Installed.Where(id => id.StartsWith("326-"))) store.SetEnabled(store.State.Revision, id, true, 326, "1.4.5.8", true);
        Receive(1, 319); Receive(2, 329);
        Check(Netplay.Clients[1].State == 1 && Netplay.Clients[2].State == 1, "both real adapter hooks coexist");
        Check(MessageBuffer.Received.TakeLast(2).All(b => Encoding.ASCII.GetString(b[2..]) == "Terraria326"), "both adapted handshakes reach native parser");
        byte[] animation = [10, 0, 41, 1, 0, 0, 0, 0, 8, 0];
        NetMessage.Packets.Clear(); NetMessage.SendPacket(animation, 1); NetMessage.SendPacket(animation, 2); NetMessage.SendPacket(animation, 3);
        Check(NetMessage.Packets.Single(p => p.Player == 2).Data.Length == 12, "modern outbound animation translated");
        Check(NetMessage.Packets.Where(p => p.Player != 2).All(p => p.Data.SequenceEqual(animation)), "legacy and native animation stay their format");
        Check(animation.Length == 10 && animation[0] == 10, "outbound broadcast buffer untouched");
        TSPlayer.Raw.Clear(); new TSPlayer(2).SendRawData(animation); new TSPlayer(3).SendRawData(animation);
        Check(TSPlayer.Raw[0].Length == 12 && TSPlayer.Raw[1].SequenceEqual(animation), "raw sends use per-client codec");
        store.SetEnabled(store.State.Revision, "326-329", false, 326, "1.4.5.8", true);
        before = MessageBuffer.Received.Count; Receive(16, 329); Check(MessageBuffer.Received.Count == before, "disabled adapter rejects new connection");
        NetMessage.Packets.Clear(); NetMessage.SendPacket(animation, 2);
        Check(NetMessage.Packets.Single().Data.Length == 12, "disable preserves existing socket translator");
        store.SetEnabled(store.State.Revision, "326-329", true, 326, "1.4.5.8", true);
        store.Delete(store.State.Revision, "326-319"); before = MessageBuffer.Received.Count; Receive(17, 319);
        Check(MessageBuffer.Received.Count == before, "deleted adapter rejects new connection");
        var entry319 = store.Catalog["326-319"]; store.Install(store.State.Revision, "326-319", Convert.ToBase64String(entry319.Bytes), entry319.Hash);
        store.SetEnabled(store.State.Revision, "326-319", true, 326, "1.4.5.8", true);
        MessageBuffer.RequirePassword = true; Receive(4, 319); Receive(5, 329);
        Check(Netplay.Clients[4].State == -1 && Netplay.Clients[5].State == -1, "password retained for both adapters"); MessageBuffer.RequirePassword = false;
        MessageBuffer.Banned = true; before = MessageBuffer.Received.Count; Receive(6, 329); Check(MessageBuffer.Received.Count == before && NetMessage.Rejected.Last().Reason == "banned", "ban enforcement retained"); MessageBuffer.Banned = false;
        store.Save(store.State.Revision, new(true, 327)); before = MessageBuffer.Received.Count; Receive(7, 319); Receive(8, 326);
        Check(MessageBuffer.Received.Count == before, "minimum rejects adapted and native through real outer hook");
        Receive(9, 330); Check(Netplay.Clients[9].State == 1, "unknown rewritten only under open mode");
        Receive(10, 329); Check(Netplay.Clients[10].State == 1, "open mode retains modern adapter");
        store.Save(store.State.Revision, new(true, 1)); Receive(11, 1); Check(Netplay.Clients[11].State == 1, "short version hello safely rewritten");
        MessageBuffer.RequirePassword = true; Receive(12, 330); Check(Netplay.Clients[12].State == -1, "unknown mode retains password"); MessageBuffer.RequirePassword = false;
        store.Save(store.State.Revision, new(false, 999)); Receive(13, 319); Check(Netplay.Clients[13].State == 1, "disabled minimum no longer rejects adapted");
        // Already established sockets cannot renegotiate their translator.
        Netplay.Clients[13].State = 10; var b = new MessageBuffer { whoAmI = 13 }; Hello(329).CopyTo(b.readBuffer, 0); before = MessageBuffer.Received.Count; b.GetData(0, 13, out _);
        Check(MessageBuffer.Received.Count == before, "second hello cannot switch format");
        int rejects = NetMessage.Rejected.Count; plugin.Dispose();
        Check(NetMessage.Rejected.Skip(rejects).All(r => r.Player != 3), "unload preserves native connections");
        Check(NetMessage.Rejected.Skip(rejects).Any(r => r.Player == 1), "unload disconnects translated legacy");
        Check(NetMessage.Rejected.Skip(rejects).Any(r => r.Player == 9), "unload disconnects experimental connection");
        Receive(14, 326); Check(Netplay.Clients[14].State == 1, "unload restores native parser");
        using var reloaded = new CrossVersionPlugin(new GameMain()); reloaded.Initialize(); Receive(15, 319); Check(Netplay.Clients[15].State == 1, "reload restores installed packages");
    }
    public static void Main()
    {
        try { StoreChecks(); ReverseCodecChecks();
#if SERVER319
            ReverseHookChecks();
#else
            HookChecks(); InitializationFailureChecks();
#endif
            Console.WriteLine($"PASS {checks} store and real MonoMod hook checks (controlled host)"); }
        finally { if (Directory.Exists(TShock.SavePath)) Directory.Delete(TShock.SavePath, true); }
    }
}
