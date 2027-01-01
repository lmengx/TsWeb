// These labels and constraints mirror the local TSWeb Koishi plugin's Config schema.
const koishi = {
  生效群列表: {
    description: "机器人响应的群号列表",
    default: [],
    items: { type: "number" },
  },
  后端地址: {
    description: "TSWeb 后端地址（host:port，如 127.0.0.1:3000）",
    default: "",
  },
  机器人密钥: {
    description: "后端 bot token（config.json bot.token）",
    secret: true,
    default: "",
  },
  样式主题: {
    description: "卡片样式主题（改完重载插件即生效）",
    default: "dark-glass",
    options: [
      { value: "dark-glass", label: "深夜玻璃：深紫渐变画布" },
      { value: "neon-cyber", label: "霓虹：终端风格" },
      { value: "terraria", label: "泰拉：亮色像素风" },
      { value: "warm", label: "暖色：杂志风" },
      { value: "aurora", label: "流光：极简数据流" },
    ],
  },
  样式微调: {
    description: "主题微调（可选）",
    properties: {
      主色: { description: "覆盖主题强调色，如 #ff9f45；留空用主题默认" },
      卡片圆角: { description: "覆盖卡片圆角，如 12px；留空用主题默认" },
      宽度缩放: {
        description: "卡片整体宽度缩放",
        min: 0.6,
        max: 1.6,
        step: 0.05,
        default: 1,
      },
    },
  },
  徽标文字: {
    description:
      "右下角徽标文字（信息卡 TSHOCK / 在线卡 LIVE），留空用各卡默认",
    default: "",
  },
  昵称刷新轮询秒: {
    description: "QQ 昵称刷新任务轮询间隔（秒），0 = 关闭",
    min: 0,
    max: 600,
    step: 1,
    default: 15,
  },
};
export function objectHints(value) {
  return value &&
    !Array.isArray(value) &&
    ["生效群列表", "后端地址", "样式主题"].every((key) =>
      Object.hasOwn(value, key),
    )
    ? koishi
    : {};
}
export const secretField = (name) =>
  /password|passwd|secret|token|api[_-]?key|密码|密钥|口令/i.test(name);
