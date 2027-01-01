using System.Runtime.CompilerServices;
namespace TerrariaApi.Server;
public abstract class TerrariaPlugin { public virtual string Name => GetType().Name; public abstract void Initialize(); public string Author => "test"; public Version Version => new(1, 0); }
public class PluginContainer(TerrariaPlugin plugin)
{
    public TerrariaPlugin Plugin => plugin;
    [MethodImpl(MethodImplOptions.NoInlining)] public void Initialize() => Plugin.Initialize();
}

// Lives in the shared framework assembly rather than the target plugin assembly.
public abstract class SharedConfigurationPlugin : TerrariaPlugin
{
    protected SharedConfigurationPlugin(string root)
    {
        _ = File.ReadAllText(Path.Combine(root, "shared-constructor.json"));
        File.WriteAllText(Path.Combine(root, "first-created.json"), "{}");
        File.WriteAllText(Path.Combine(root, "generated.bin"), "{}");
        try { File.WriteAllText(Path.Combine(root, "missing-dir", "failed-create.json"), "{}"); } catch (DirectoryNotFoundException) { }
    }
}
