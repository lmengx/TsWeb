using System.Collections;
using System.Reflection;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWeb.FakeDeath;

// These plugins load in separate contexts. Never retain instances, types or delegates across reloads.
// Inspect their current guards only for confirmed cases. An unknown layout fails closed.
internal static class Protection
{
    const BindingFlags Flags = BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static;
    static object Get(object instance, string field)
    {
        Type t = instance as Type ?? instance.GetType();
        return t.GetField(field, Flags)?.GetValue(instance is Type ? null : instance)
            ?? throw new MissingFieldException(t.FullName, field);
    }

    internal static string? Check(TSPlayer player)
    {
        try
        {
            bool mediumcoreConfirmed = false;
            foreach (var entry in ServerApi.Plugins)
            {
                var plugin = entry.Plugin;
                if (plugin.Name == "TSWeb" && plugin.GetType().FullName == "TShockData.TShockData")
                    return "旧版 TSWeb 的死亡保护不可核对";
                if (plugin.Name == "AntiCheat")
                {
                    var drops = plugin.GetType().Assembly.GetType("TShockData.PacketDropManager",true)!;
                    lock (Get(drops,"Gate"))
                    {
                        if (((IDictionary)Get(drops,"Rules")).Contains(player.Index))
                            return "反作弊正在限制玩家操作";
                    }
                }
                if (plugin.Name == "BossLimit")
                {
                    var type = plugin.GetType().Assembly.GetType("TsWebBossLimit.BossGhostMode", true)!;
                    lock (Get(type,"SyncRoot"))
                    {
                        if (!(bool)Get(type,"_initialized") || !ReferenceEquals(Get(type,"_plugin"),plugin))
                            return "Boss 限制尚未就绪";
                        if (((IDictionary)Get(type,"Ghosts")).Contains(player.Name) ||
                            ((IDictionary)Get(type,"PendingRevivals")).Contains(player.Index))
                            return "Boss 幽灵保护或复活交接中";
                    }
                }
                if (plugin.Name == "GameplaySettings")
                {
                    var hardcore = Get(plugin,"hardcore");
                    var locked = hardcore.GetType().GetMethod("Locked",Flags);
                    if (locked?.Invoke(hardcore,[player]) is not false ||
                        ((IDictionary)Get(hardcore,"applied")).Contains(player.Index))
                        return "硬核账号保护中";
                    var sessions = (IDictionary)Get(Get(plugin,"death"),"sessions");
                    var s = sessions[player.Index];
                    if (s != null)
                    {
                        if (!ReferenceEquals(Get(s,"Player"),player) || (bool)Get(s,"NeedsSave") ||
                            (byte)Get(s,"Applied")==2) return "角色结算或存档未完成";
                        if ((byte)Get(s,"Applied")==1 && !(bool)Get(s,"DeathPending"))
                            return "尚未确认中核死亡结算";
                        mediumcoreConfirmed = (byte)Get(s,"Applied")==1 && (bool)Get(s,"DeathPending");
                    }
                    else if (player.Difficulty == 1) return "无法确认中核存档";
                }
            }
            if ((player.Difficulty==1 || player.TPlayer.difficulty==1) && !mediumcoreConfirmed)
                return "无法确认中核存档";
            return null;
        }
        catch (Exception) { return "无法核对保护插件状态"; }
    }
}
