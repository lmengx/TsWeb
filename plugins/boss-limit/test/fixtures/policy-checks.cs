using TsWebBossLimit;
using Newtonsoft.Json;
using System.Reflection;
using System.Reflection.Emit;

var config = BossConfigManager.Config;
var checks = 0;
void Check(bool condition, string message)
{
    if (!condition) throw new Exception(message);
    checks++;
}

var names = BossLimitSummon.GetBossNames();
var legacyCheck = typeof(BossLimitPlugin).GetMethod("HasLegacyBossModule", BindingFlags.NonPublic | BindingFlags.Static)!;
Type Entry(bool includesBoss)
{
    var assembly = AssemblyBuilder.DefineDynamicAssembly(new AssemblyName("BossConflictCheck" + Guid.NewGuid().ToString("N")), AssemblyBuilderAccess.Run);
    var module = assembly.DefineDynamicModule("test");
    if (includesBoss) module.DefineType("TShockData.BossLimit", TypeAttributes.Public).CreateType();
    return module.DefineType("TShockData.TShockData", TypeAttributes.Public).CreateType()!;
}
Check(!(bool)legacyCheck.Invoke(null, [Entry(false)])!, "新版反作弊沿用入口类名但不含 Boss 模块，应允许共存");
Check((bool)legacyCheck.Invoke(null, [Entry(true)])!, "旧版主插件确含 Boss 模块时必须拒绝重复加载");
Check(names.Length == 28 && names.Distinct().Count() == names.Length, "Boss 列表覆盖 28 种且无重复");
Check(!names.Contains("火把神"), "召唤限制不包含火把神");
Check(BossLimitSummon.GetManualPolicy(113) == null, "旧配置默认按原规则");
config.BossSummonOverrides["血肉墙"] = false;
Check(BossLimitSummon.GetManualPolicy(113) == false, "禁止血肉墙");
Check(BossLimitSummon.GetManualPolicy(114) == false, "血肉墙眼睛共用禁止规则");
Check(BossLimitSummon.GetManualPolicy(4) == null, "单个禁止不影响其他 Boss");
config.BossSummonOverrides["双子魔眼"] = true;
Check(BossLimitSummon.GetManualPolicy(125) == true && BossLimitSummon.GetManualPolicy(126) == true,
    "双子魔眼两只眼睛共用允许规则");
config.BossSummonOverrides = names.ToDictionary(name => name, _ => false);
foreach (var id in new[] { 4, 13, 14, 15, 35, 36, 50, 113, 114, 125, 126, 127, 128, 129, 130, 131,
    134, 135, 136, 222, 245, 246, 247, 248, 249, 262, 266, 325, 327, 328, 344, 345, 346,
    370, 392, 393, 394, 395, 396, 397, 398, 439, 440, 491, 492, 551, 564, 565, 576, 577, 636, 657, 668 })
    Check(BossLimitSummon.GetManualPolicy(id) == false, $"全部禁止覆盖 NPC {id}");
Check(BossLimitSummon.GetManualPolicy(1) == null, "全部禁止不影响普通 NPC");
config.BossSummonOverrides = names.ToDictionary(name => name, _ => true);
Check(BossLimitSummon.GetManualPolicy(113) == true && BossLimitSummon.GetManualPolicy(551) == true,
    "全部允许覆盖主线与事件 Boss");
var roundTrip = JsonConvert.DeserializeObject<BossConfig>(JsonConvert.SerializeObject(config))!;
Check(roundTrip.BossSummonOverrides.Count == 28 && roundTrip.BossSummonOverrides.Values.All(x => x),
    "手动许可能完整持久化并重新读取");
config.BossSummonOverrides.Clear();
Check(BossLimitSummon.GetManualPolicy(113) == null, "恢复按原规则");
Console.WriteLine($"boss policy checks passed: {checks}");
