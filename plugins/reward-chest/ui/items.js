export const icon = (id) =>
  "/plugins/data-items/client/img/img/Item_" + id + ".png";
export const prefixes =
  "无前缀 大 巨大 危险 凶残 锋利 尖锐 微小 可怕 小 钝 倒霉 笨重 可耻 重 轻 精准 迅速 急速 恐怖 致命 可靠 讨厌 无力 粗笨 强大 神秘 精巧 精湛 笨拙 无知 错乱 威猛 禁忌 天界 狂怒 锐利 高端 强力 碎裂 破损 粗劣 迅捷 致命 灵活 灵巧 残暴 缓慢 迟钝 呆滞 惹恼 凶险 狂躁 致伤 强劲 粗鲁 虚弱 无情 暴怒 神级 恶魔 狂热 坚硬 守护 装甲 护佑 奥秘 精确 幸运 锯齿 尖刺 愤怒 险恶 轻快 快速 急速 迅捷 狂野 鲁莽 勇猛 暴力 传奇 虚幻 神话 传奇".split(
    " ",
  );
export const prefix = (id) => prefixes[id] || "前缀 #" + id;
export function matchingItems(list, query, allowNumericFallback = false) {
  const text = query.trim().toLowerCase();
  if (!text) return list;
  if (/^#?\d+$/.test(text)) {
    const id = Number(text.replace("#", ""));
    if (allowNumericFallback && id > 0 && id < 32768) return [{ id }];
    return list.filter((i) => i.id === id);
  }
  const words = text.split(/\s+/);
  return list.filter((i) => {
    const name = [i.chinese, i.english, i.internal].join(" ").toLowerCase();
    return words.every((word) => name.includes(word));
  });
}
