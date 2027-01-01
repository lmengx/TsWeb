const images = {
  史莱姆王: "King_Slime.png",
  克苏鲁之眼: "Eye_of_Cthulhu.png",
  世界吞噬者: "Eater_of_Worlds.webp",
  克苏鲁之脑: "Brain_of_Cthulhu.png",
  蜂后: "QueenBee.png",
  巨鹿: "Deerclops.png",
  骷髅王: "Skeletron.png",
  血肉墙: "Wall_of_Flesh.png",
  史莱姆皇后: "Queen_Slime.png",
  毁灭者: "The_Destroyer.png",
  机械骷髅王: "Skeletron_Prime.png",
  双子魔眼: "The_Twins.png",
  世纪之花: "Plantera.png",
  石巨人: "Golem.png",
  猪龙鱼公爵: "Duke_Fishron.png",
  光之女皇: "Empress_of_Light.png",
  拜月教教徒: "Lunatic_Cultist.png",
  月亮领主: "Moon_Lord.png",
};
export function bossImage(name) {
  return images[name]
    ? `/plugins/data-items/client/img/Boss/${images[name]}`
    : "";
}
