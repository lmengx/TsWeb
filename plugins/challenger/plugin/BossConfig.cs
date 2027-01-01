using Newtonsoft.Json;

namespace Challenger;

public partial class Config
{
    [JsonProperty("魔改·魔改规则·Boss AI 魔改")]
    public bool BossModEnabled = false;
    [JsonProperty("魔改·魔改规则·命中附加减益")]
    public bool BossHitEffects = true;

    [JsonProperty("魔改·史莱姆王·启用史莱姆王")]
    public bool ModSlime = true;
    [JsonProperty("魔改·史莱姆王·狂暴血线")]
    public float SlimeRage = 0.66f;
    [JsonProperty("魔改·史莱姆王·尖刺雨间隔")]
    public int SlimeRain = 100;
    [JsonProperty("魔改·史莱姆王·每波召唤数")]
    public int SlimeSummons = 6;
    [JsonProperty("魔改·史莱姆王·召唤冷却")]
    public int SlimeCooldown = 180;
    [JsonProperty("魔改·史莱姆王·大跳蓄力")]
    public int SlimeWindup = 60;
    [JsonProperty("魔改·史莱姆王·尖刺参考伤害")]
    public int SlimeDamage = 80;

    [JsonProperty("魔改·克苏鲁之眼·启用克苏鲁之眼")]
    public bool ModEye = true;
    [JsonProperty("魔改·克苏鲁之眼·狂暴血线")]
    public float EyeRage = 0.25f;
    [JsonProperty("魔改·克苏鲁之眼·狂暴撒镰间隔")]
    public int EyeInterval = 4;
    [JsonProperty("魔改·克苏鲁之眼·常规扫环数量")]
    public int EyeWays = 8;
    [JsonProperty("魔改·克苏鲁之眼·狂暴扫环数量")]
    public int EyeRageWays = 12;
    [JsonProperty("魔改·克苏鲁之眼·预判镰刀速度")]
    public int EyeSpeed = 8;
    [JsonProperty("魔改·克苏鲁之眼·镰刀参考伤害")]
    public int EyeDamage = 70;

    [JsonProperty("魔改·世界吞噬者·启用世界吞噬者")]
    public bool ModEater = true;
    [JsonProperty("魔改·世界吞噬者·开场高防时间")]
    public int EaterGrace = 10;
    [JsonProperty("魔改·世界吞噬者·每轮参与体节上限")]
    public int EaterLimit = 12;
    [JsonProperty("魔改·世界吞噬者·齐射基础间隔")]
    public int EaterBase = 360;
    [JsonProperty("魔改·世界吞噬者·激光参考伤害")]
    public int EaterDamage = 110;

    [JsonProperty("魔改·骷髅王·启用骷髅王")]
    public bool ModSkeleton = true;
    [JsonProperty("魔改·骷髅王·双手重生血线")]
    public float SkullRegen = 0.5f;
    [JsonProperty("魔改·骷髅王·骨弹环方向数")]
    public int SkullWays = 8;
    [JsonProperty("魔改·骷髅王·骨弹基础间隔")]
    public int SkullInterval = 20;
    [JsonProperty("魔改·骷髅王·骨弹参考伤害")]
    public int SkullDamage = 60;

    [JsonProperty("魔改·双子魔眼·启用双子魔眼")]
    public bool ModTwins = true;
    [JsonProperty("魔改·双子魔眼·单眼狂暴")]
    public bool TwinEnrage = true;
    [JsonProperty("魔改·双子魔眼·回血目标")]
    public float TwinRecovery = 0.6f;
    [JsonProperty("魔改·双子魔眼·最短保护时间")]
    public int TwinLock = 90;
    [JsonProperty("魔改·双子魔眼·狂暴激光波间隔")]
    public int TwinWave = 90;
    [JsonProperty("魔改·双子魔眼·每路连发数量")]
    public int TwinShots = 12;
    [JsonProperty("魔改·双子魔眼·命中眩晕时间")]
    public int TwinStun = 60;

    [JsonProperty("魔改·毁灭者·启用毁灭者")]
    public bool ModDestroyer = true;
    [JsonProperty("魔改·毁灭者·三路齐射间隔")]
    public int DestroyerWave = 180;
    [JsonProperty("魔改·毁灭者·每路连发数量")]
    public int DestroyerShots = 3;
    [JsonProperty("魔改·毁灭者·本体激光参考伤害")]
    public int DestroyerDamage = 85;
    [JsonProperty("魔改·毁灭者·探测怪射击间隔")]
    public int ProbeInterval = 90;
    [JsonProperty("魔改·毁灭者·探测怪参考伤害")]
    public int ProbeDamage = 65;

    [JsonProperty("魔改·机械骷髅王·启用机械骷髅王")]
    public bool ModPrime = true;
    [JsonProperty("魔改·机械骷髅王·招式间隔")]
    public int PrimeGap = 45;
    [JsonProperty("魔改·机械骷髅王·每次旋转弹环上限")]
    public int PrimeWaves = 2;
    [JsonProperty("魔改·机械骷髅王·激光臂基础冷却")]
    public int PrimeLaser = 240;
    [JsonProperty("魔改·机械骷髅王·炮臂基础冷却")]
    public int PrimeCannon = 300;
    [JsonProperty("魔改·机械骷髅王·激光参考伤害")]
    public int PrimeDamage = 70;
}
