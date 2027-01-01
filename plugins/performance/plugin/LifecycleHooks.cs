using System.Diagnostics;
using MonoMod.RuntimeDetour;
using TerrariaApi.Server;

namespace TsWebPerformance;

internal sealed class LifecycleHooks : IDisposable
{
    private readonly Recorder recorder;
    private readonly List<Hook> hooks = new();
    public readonly List<string> Coverage = new();
    public readonly List<string> Failures = new();
    public LifecycleHooks(Recorder recorder)
    {
        this.recorder = recorder;
        foreach (var name in new[] { nameof(PluginContainer.Initialize), nameof(PluginContainer.Dispose) })
        {
            try
            {
                var target = typeof(PluginContainer).GetMethod(name, Type.EmptyTypes) ?? throw new MissingMethodException(name);
                hooks.Add(new Hook(target, name == nameof(PluginContainer.Initialize) ? Initialize : Unload));
                Coverage.Add("PluginContainer." + name);
            }
            catch (Exception e) { Failures.Add("PluginContainer." + name + ": " + e.Message); }
        }
    }
    private void Observe(Action<PluginContainer> original, PluginContainer container, string operation)
    {
        var name = container.Plugin.Name; if (name.Length > 80) name = name[..80];
        var start = Stopwatch.GetTimestamp(); var success = false;
        recorder.Mark("插件" + operation + "开始：" + name);
        try { original(container); success = true; }
        finally { recorder.Mark("插件" + operation + (success ? "完成：" : "失败：") + name + "，" + ((Stopwatch.GetTimestamp()-start)*1000d/Stopwatch.Frequency).ToString("F1") + " ms"); }
    }
    private void Initialize(Action<PluginContainer> original, PluginContainer container) => Observe(original,container,"初始化");
    private void Unload(Action<PluginContainer> original, PluginContainer container) => Observe(original,container,"卸载");
    public void Dispose() { foreach(var hook in hooks.AsEnumerable().Reverse()) hook.Dispose(); hooks.Clear(); }
}
