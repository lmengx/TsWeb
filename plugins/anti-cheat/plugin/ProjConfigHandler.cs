using Rests;
using System;
using System.IO;
using Newtonsoft.Json;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TShockData
{
    public class ProjConfigHandler
    {
        public static object GetProjConfig(RestRequestArgs args)
        {
            try
            {
                var config = AntiCheat.GetProjConfig();
                if (config != null)
                {
                    return new { status = 200, config = config };
                }
                return new { status = 500, error = "Failed to load config" };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[ProjConfig] GetProjConfig error: {ex.Message}");
                return new { status = 500, error = ex.Message };
            }
        }

        public static object SaveProjConfig(RestRequestArgs args)
        {
            try
            {
                string json = args.Parameters["config"];
                if (string.IsNullOrEmpty(json))
                {
                    return new { status = 400, error = "Missing config parameter" };
                }

                var config = JsonConvert.DeserializeObject<ProjRestrictionConfig>(json);
                if (config == null)
                {
                    return new { status = 400, error = "Invalid config format" };
                }

                if (config.DamageLimit < 0)
                    return new { status = 400, error = "伤害上限不能小于 0" };
                var method = config.DamageMethod?.Trim() ?? "";
                if (method.ToLowerInvariant() is not ("ban" or "kick" or "log")
                    && !Penalties.Tier(method) && (!method.StartsWith("/") || method.Length == 1 || method.Contains('\r') || method.Contains('\n')))
                    return new { status = 400, error = "伤害处理方式须为记录、踢出、封禁或一条以 / 开头的命令" };
                config.DamageMethod = method;
                bool success;
                lock(Penalties.ConfigGate){
                    if(!Penalties.Valid(method)||config.Restrictions.SelectMany(g=>g.Projectiles).Any(r=>!Penalties.Valid(r.Method)))
                        return new {status=400,error="弹幕引用的分级策略不存在"};
                    success=AntiCheat.SaveProjConfig(config);
                }
                if (success)
                {
                    return new { status = 200, message = "Config saved successfully" };
                }
                return new { status = 500, error = "Failed to save config" };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[ProjConfig] SaveProjConfig error: {ex.Message}");
                return new { status = 500, error = ex.Message };
            }
        }
    }
}
