import { sortReads } from "../matching.js";
export function stateOf(plugin) {
  if (plugin?.configurations?.length) return "bound";
  if (plugin?.suggestedPath) return "ready";
  return "manual";
}
export const labels = {
  all: "全部插件",
  ready: "可直接关联",
  bound: "已关联",
  manual: "需手动指定",
};
export const reasons = [
  "文件名与插件一致",
  "文件名包含插件名",
  "包含配置关键词",
  "中文文件名",
  "语言标识 zh-CN",
  "其他 JSON / TXT",
  "其他读取记录",
];
export function validatePath(value) {
  const path = value.trim().replaceAll("\\", "/");
  if (!path) return "请选择文件或填写路径";
  if (/^(?:tshock\/)?config\.json$/i.test(path))
    return "TShock 自身的 config.json 不能关联";
  if (path.split("/").some((part) => part === ".." || part === "."))
    return "路径中不能包含 . 或 ..";
  return "";
}

export function rankedPlugins(plugins) {
  return plugins
    .map((plugin) => {
      const reads = sortReads(plugin.reads || [], plugin.fileName);
      return {
        ...plugin,
        reads,
        suggestedPath: reads.find((row) => row.rank < 6)?.path || "",
        configurations: plugin.configurations || [],
      };
    })
    .sort((a, b) => (a.reads[0]?.rank ?? 6) - (b.reads[0]?.rank ?? 6));
}
