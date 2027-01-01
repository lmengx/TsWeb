using System.Reflection;
using TerrariaApi.Server;

namespace TsWebPerformance;

internal sealed class CallbackProfiler(Recorder recorder) : IProfiler, IDisposable
{
    public string Name => "TSWeb 性能诊断";
    public void Start(int seconds)
    {
        if (ServerApi.Profiler.ProfilerName != null) throw new InvalidOperationException("已有性能分析器运行，请先结束当前分析");
        if (!recorder.BeginProfile(seconds)) throw new InvalidOperationException("已有采集正在运行");
        try { ServerApi.Profiler.Attach(this); }
        catch { recorder.EndProfile(); throw; }
        recorder.Mark("开始短时插件回调分析");
    }
    public void Detach() => recorder.EndProfile();
    public void InputServerInitTime(TimeSpan time) { }
    public void InputServerWorldLoadTime(TimeSpan time) => recorder.Mark("世界加载完成");
    public void InputServerWorldSaveTime(TimeSpan time) => recorder.Span("world-save", time.TotalMilliseconds, true);
    public void InputServerGameUpdateTime(TimeSpan time) => recorder.Span("server-update", time.TotalMilliseconds, true);
    public void InputServerGameUpdateTimeWithoutHooks(TimeSpan time) => recorder.Span("server-update-without-hooks", time.TotalMilliseconds, true);
    public void InputPluginInitTime(TerrariaPlugin plugin, TimeSpan time) { recorder.Span(plugin.Name + "/初始化", time.TotalMilliseconds, true); recorder.Mark("插件初始化：" + plugin.Name[..Math.Min(plugin.Name.Length, 80)]); }
    public void InputPluginHandlerTime(TerrariaPlugin plugin, string hookName, TimeSpan time) => recorder.Span(plugin.Name + "/" + hookName, time.TotalMilliseconds, true);
    public void InputPluginCustomProcessingTime(TerrariaPlugin plugin, string operation, TimeSpan time) => recorder.Span(plugin.Name + "/" + operation[..Math.Min(operation.Length, 100)], time.TotalMilliseconds, true);
    public void InputPluginHandlerExceptionThrown(TerrariaPlugin plugin, string hookName, Exception exception) => recorder.ProfileException();
    public void InputPluginUnloadTime(TerrariaPlugin plugin, TimeSpan time) => recorder.Span(plugin.Name + "/卸载", time.TotalMilliseconds, true);
    public void Dispose()
    {
        // The API has no public detach. Do not remove a profiler that replaced ours.
        var current = typeof(ProfilerManager).GetProperty("WrappedProfiler", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(ServerApi.Profiler);
        if (ReferenceEquals(current, this)) typeof(ProfilerManager).GetMethod("Deatch", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(ServerApi.Profiler, null);
        recorder.EndProfile();
    }
}
