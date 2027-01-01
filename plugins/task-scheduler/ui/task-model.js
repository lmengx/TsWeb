// Template payloads mirror the original TasksView; keep them side-effect free.
export const BOSS_NAMES = [
  "史莱姆王",
  "克苏鲁之眼",
  "世界吞噬者",
  "克苏鲁之脑",
  "蜂后",
  "巨鹿",
  "骷髅王",
  "血肉墙",
  "史莱姆皇后",
  "毁灭者",
  "机械骷髅王",
  "双子魔眼",
  "世纪之花",
  "石巨人",
  "猪龙鱼公爵",
  "光之女皇",
  "拜月教教徒",
  "月亮领主",
];

export function pad2(n) {
  return (n < 10 ? "0" : "") + n;
}

/** 时间选择器选项（00-23 / 00-59；旧版 TasksView.vue:49-50） */
export const HOURS = Array.from({ length: 24 }, (_, i) => pad2(i));
export const MINUTES = Array.from({ length: 60 }, (_, i) => pad2(i));

/** 三个任务模板（旧版 TasksView.vue:53-103 逐字照搬） */
export const TASK_TEMPLATES = [
  {
    name: "凌晨关服重启",
    desc: "每天 03:00，玩家数为 0 时执行关服",
    build: () => ({
      name: "凌晨关服重启",
      enabled: true,
      triggerMode: "daily",
      dailyTime: "03:00",
      condition: {
        type: "online_count",
        not: false,
        params: { min: 0, max: 0, bossNames: [], playerNames: [] },
      },
      execMode: "sequential",
      commands: ["/bc 服务器即将关闭", "/off confirm"],
    }),
  },
  {
    name: "自动清理地面物品",
    desc: "每 2 小时广播提示，1 分钟后清理地面掉落物",
    build: () => ({
      name: "自动清理地面物品",
      enabled: true,
      triggerMode: "interval",
      intervalSeconds: 7200,
      condition: {
        type: "always",
        not: false,
        params: { min: 0, max: 9999, bossNames: [], playerNames: [] },
      },
      execMode: "sequential",
      commands: [
        "/bc 1分钟后将清理地面物品",
        "/wait 60000",
        "/clear item 9999",
      ],
    }),
  },
  {
    name: "定时自动保存",
    desc: "每 30 分钟自动保存世界",
    build: () => ({
      name: "定时自动保存",
      enabled: true,
      triggerMode: "interval",
      intervalSeconds: 1800,
      condition: {
        type: "always",
        not: false,
        params: { min: 0, max: 9999, bossNames: [], playerNames: [] },
      },
      execMode: "sequential",
      commands: ["/bc 正在保存世界", "/save"],
    }),
  },
];

/** 新建任务的默认值（旧版 TasksView.vue:120-132 逐字照搬） */
export function emptyTask() {
  return {
    id: "",
    name: "",
    enabled: true,
    triggerMode: "manual",
    intervalSeconds: 600,
    dailyTime: "04:00",
    condition: {
      type: "always",
      not: false,
      params: { min: 0, max: 9999, bossNames: [], playerNames: [] },
    },
    execMode: "sequential",
    commands: [],
  };
}

/** 表单补齐：服务端回来的任务可能缺字段，缺什么补什么，绝不让表单字段悬空 */
export function normalizeForm(t) {
  const base = emptyTask();
  const o = { ...base, ...(t || {}) };
  o.condition = { ...base.condition, ...t?.condition };
  o.condition.params = { ...base.condition.params, ...t?.condition?.params };
  o.condition.params.bossNames = [...(o.condition.params.bossNames || [])];
  o.condition.params.playerNames = [...(o.condition.params.playerNames || [])];
  o.commands = [...(Array.isArray(o.commands) ? o.commands : [])];
  if (!Array.isArray(o.commands)) o.commands = [];
  return o;
}

// ═══════════════════════════════════════════════════
//  纯展示函数（旧版 TasksView.vue:152-188 逐行照搬）
// ═══════════════════════════════════════════════════

export function conditionSummary(cond) {
  if (!cond) return "—";
  let text = "";
  switch (cond.type) {
    case "always":
      text = "无条件";
      break;
    case "online_count": {
      const p = cond.params || {};
      if (p.min === 0 && p.max === 0) {
        text = "无人在线";
        break;
      }
      const parts = [];
      if (p.min !== undefined && p.min !== null && p.min !== 0)
        parts.push(`≥${p.min}人`);
      if (p.max !== undefined && p.max !== null && p.max !== 9999)
        parts.push(`≤${p.max}人`);
      text = parts.length ? parts.join(" 且 ") : "无条件";
      break;
    }
    case "boss_defeated":
      text = `击败 ${(cond.params?.bossNames || []).join("/") || "—"}`;
      break;
    case "player_online":
      text = `在线: ${(cond.params?.playerNames || []).join("/") || "—"}`;
      break;
    default:
      text = cond.type;
  }
  return cond.not ? `非(${text})` : text;
}

export function triggerSummary(t) {
  switch (t.triggerMode) {
    case "interval":
      return `每 ${t.intervalSeconds} 秒`;
    case "daily":
      return `每天 ${t.dailyTime}`;
    default:
      return "手动";
  }
}

/** 任务状态文案。新增 interrupted：服端会把上次进程遗留的"执行中"记录标成它（修 D26） */
export function statusLabel(status) {
  const map = {
    success: "成功",
    failed: "失败",
    skipped: "跳过",
    running: "执行中",
    interrupted: "已中断",
  };
  return map[status] || status || "未执行";
}

export function statusClass(status) {
  const map = {
    success: "ok",
    failed: "bad",
    skipped: "warn",
    running: "run",
    interrupted: "bad",
  };
  return map[status] || "";
}

/** 逐命令状态文案：优先服端 statusText（成功/失败/不适用），缺则回退旧版布尔判断 */
export function cmdStatusLabel(c) {
  if (c && c.statusText) return c.statusText;
  if (c && c.status === "not_applicable") return "不适用";
  return c && c.success ? "成功" : "失败";
}

export function cmdStatusClass(c) {
  if (c && c.status === "not_applicable") return "warn";
  return c && c.success ? "ok" : "bad";
}

/**
 * 配置警告统一成一行文字。
 * 兼容两种形态：taskWarnings() 给的是**字符串数组**，
 * configWarnings() 给的是**对象数组** `{ taskId, taskName, warning }`（见 config.js:277）。
 */
export function warningText(w) {
  if (typeof w === "string") return w;
  // null/undefined 要回空串：早先落到最后一行 String(w)，界面上会显示一个"null"
  if (w === null || w === undefined) return "";
  if (typeof w === "object") {
    if (w.warning) return (w.taskName ? w.taskName + "：" : "") + w.warning;
    return w.message || w.text || JSON.stringify(w);
  }
  return String(w);
}

/** 毫秒 → 秒文案（列表 1 位小数，旧版 :618；详情 2 位小数，旧版 :637） */
export function fmtDur(ms, digits) {
  const n = Number(ms || 0) / 1000;
  return n.toFixed(digits === undefined ? 1 : digits) + "s";
}

export function scheduleSummary(task) {
  if (task.triggerMode === "daily") return `每天 ${task.dailyTime || "04:00"}`;
  if (task.triggerMode !== "interval") return "手动执行";
  const seconds = Number(task.intervalSeconds || 0);
  if (seconds >= 3600 && seconds % 3600 === 0)
    return `每 ${seconds / 3600} 小时`;
  if (seconds >= 60 && seconds % 60 === 0) return `每 ${seconds / 60} 分钟`;
  return `每 ${seconds} 秒`;
}
export function formError(task) {
  if (!task.name.trim()) return "请填写任务名称。";
  if (!task.commands.length) return "请至少添加一条命令。";
  if (
    task.triggerMode === "interval" &&
    (!Number.isInteger(task.intervalSeconds) || task.intervalSeconds < 1)
  )
    return "执行间隔需为至少 1 秒的整数。";
  if (
    task.triggerMode === "daily" &&
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(task.dailyTime)
  )
    return "请选择有效的每日执行时间。";
  if (task.condition.type === "online_count") {
    const { min, max } = task.condition.params;
    if (![min, max].every((n) => Number.isInteger(n) && n >= 0) || min > max)
      return "在线人数需为非负整数，最少人数不能大于最多人数。";
  }
  if (
    task.condition.type === "boss_defeated" &&
    !task.condition.params.bossNames.length
  )
    return "请至少选择一个 Boss。";
  if (
    task.condition.type === "player_online" &&
    !task.condition.params.playerNames.length
  )
    return "请至少填写一位玩家。";
  return "";
}
