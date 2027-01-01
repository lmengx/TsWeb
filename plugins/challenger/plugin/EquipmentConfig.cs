using Newtonsoft.Json;

namespace Challenger;

public partial class Config
{
    [JsonProperty("暗影套·暴击弹幕")]
    public bool ShadowBurst = true;

    [JsonProperty("猩红套·暴击弹幕")]
    public bool CrimsonBurst = true;

    [JsonProperty("流星套·暴击回魔")]
    public int MeteorMana = 5;

    [JsonProperty("蜘蛛套·命中附加减益")]
    public bool SpiderDebuffs = true;

    [JsonProperty("蜘蛛套·上键发射弹幕")]
    public bool SpiderShot = true;

    [JsonProperty("蜘蛛套·上键技能冷却")]
    public int SpiderCooldown = 60;

    [JsonProperty("神圣套·命中剑气")]
    public bool HallowedBlades = true;

    [JsonProperty("海龟套·自动碎片")]
    public bool TurtleShards = true;

    [JsonProperty("提基套·鞭子孢子")]
    public bool TikiSpores = true;

    [JsonProperty("甲虫套·命中弹幕")]
    public bool BeetleStrike = true;

    [JsonProperty("挥发凝胶·命中掉落")]
    public bool GelDrops = true;

    [JsonProperty("挥发凝胶·掉落概率")]
    public int GelChance = 100;

    [JsonProperty("挥发凝胶·掉落冷却")]
    public int GelCooldown = 0;

    [JsonProperty("蜜蜂背包·投掷概率分母")]
    public int HiveChance = 30;

    [JsonProperty("蜜蜂套·治疗罐概率分母")]
    public int BeeChance = 70;

    [JsonProperty("丛林套·孢子概率分母")]
    public int JungleChance = 15;

}
