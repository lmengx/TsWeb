import { sortReads } from "../../matching.js";
const sample = (
  id,
  name,
  fileName,
  version,
  description,
  paths,
  bound = "",
) => {
  const reads = sortReads(
    paths.map((path, index) => ({ path, order: index + 1 })),
    fileName,
  );
  return {
    id,
    name,
    fileName,
    version,
    description,
    author: "TShock 插件",
    state: reads.length ? "loaded" : "unobserved",
    reads,
    suggestedPath: reads.find((row) => row.rank < 6)?.path || "",
    configurations: bound
      ? [{ id: `${id}-main`, path: bound, title: `${name}配置` }]
      : [],
  };
};
export const samples = [
  sample(
    "boss",
    "BOSS 限制",
    "BossLimit.dll",
    "1.1.0",
    "召唤策略、挑战进度与防逃课规则",
    [
      "TSWeb/BossLimit/cache.txt",
      "TSWeb/BossLimit/BossLimit.json",
      "TSWeb/BossLimit/额外配置.json",
      "TSWeb/BossLimit/zh-CN.json",
      "TSWeb/BossLimit/state.db",
    ],
  ),
  sample(
    "house",
    "领地保护",
    "HouseRegion.dll",
    "2.4.1",
    "领地权限、区域保护与共享规则",
    ["HouseRegion.json", "HouseRegion.sqlite"],
    "HouseRegion.json",
  ),
  sample(
    "register",
    "自动注册",
    "AutoRegister.dll",
    "1.3.0",
    "新玩家注册、白名单与入服检查",
    ["AutoRegister/config.json", "AutoRegister/whitelist.txt"],
  ),
  sample(
    "tasks",
    "自动任务",
    "TaskScheduler.dll",
    "2.0.2",
    "定时指令、服务器公告与计划任务",
    [
      "TSWeb/TaskScheduler/TaskScheduler.json",
      "TSWeb/TaskScheduler/history.txt",
    ],
    "TSWeb/TaskScheduler/TaskScheduler.json",
  ),
  sample(
    "stats",
    "在线统计",
    "OnlineStats.dll",
    "1.2.0",
    "在线时长、活跃玩家与趋势记录",
    [],
  ),
  sample("qq", "QQ 绑定", "QqBind.dll", "2.1.0", "账号关联、群同步与身份校验", [
    "QQ/QQ配置.json",
    "QQ/zh-CN.json",
    "QQ/accounts.db",
  ]),
  sample(
    "cheat",
    "反作弊",
    "AntiCheat.dll",
    "3.0.0",
    "异常行为检测与物品限制",
    ["AntiCheat.json", "anticheat-log.txt"],
    "AntiCheat.json",
  ),
  sample(
    "notice",
    "入服公告",
    "Welcome.dll",
    "1.0.0",
    "欢迎消息、服务器规则与通知",
    ["Welcome/欢迎语.txt", "Welcome/zh-CN.json"],
  ),
];
export const exampleContent = JSON.stringify(
  {
    启用: true,
    配置名称: "我的服务器",
    最大同时挑战数: 3,
    召唤冷却秒数: 60,
    允许玩家召唤: true,
    公告内容: "挑战即将开始，请做好准备。",
    生效世界: ["主世界", "活动世界"],
  },
  null,
  2,
);
export { stateOf, labels, reasons, validatePath } from "../presentation.js";
