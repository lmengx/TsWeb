import { presentation as sharedPresentation } from '../../../client/core/plugin-presentation.js';
export { presentations, iconPaths, packageSize } from '../../../client/core/plugin-presentation.js';

// Keep these labels in the market bundle so older hosts can render newer packages too.
// The registry's explicit displayName always takes precedence.
const labels = {
  antiangel: 'TerraAngel 检测', apm: 'APM 插件管理', 'connection-guard': '连接防护',
  curfew: '宵禁管理', 'emote-command': '表情指令', history: '地图编辑历史', house: '房屋保护',
  init: '服务器接入', 'no-update-check': '关闭更新检查', performance: '性能诊断',
  'personal-permissions': '个人权限', 'qq-render': '图片渲染', 'qq-serve': 'QQ 服务',
  'reward-chest': '奖励箱', 'risk-control': '实时风控', shopui: '虚拟商店',
  'world-info': '世界信息', 'world-preview': '世界预览',
};
const summaries = {
  base: '管理玩家、控制台和权限组。',
  automation: '预约换图、整服备份和恢复，支持多服联合开档。',
  'connection-guard': '拦截异常连接，限制连接频率并临时封禁 IP。',
  accounts: '管理面板账户、登录验证与访问权限。',
  'account-attributes': '查看关联账号与游玩时长，清理长期未登录的小号。',
  web: '提供管理界面、导航和主题。',
  antiangel: '检测 TerraAngel 客户端，按规则警告或踢出玩家。',
  apm: '浏览、安装和加载 TShock 插件，管理插件授权。',
  'boss-limit': '设置 Boss 召唤条件、解锁时间和血量补偿。',
  'config-anything': '查看和编辑 TShock 插件配置，按需分配管理权限。',
  'cross-version': '管理客户端与服务端的版本配对和准入规则。',
  'data-items': '为面板提供物品、Boss 等基础数据和图标。',
  'data-projectiles': '为面板提供弹幕编号和名称等基础数据。',
  'file-manager': '浏览游戏服目录，编辑、上传和下载文件。',
  init: '引导接入本机或远程游戏服，设置角色存档与登录选项。',
  'legacy-import': '导入旧版 QQ 绑定、投票记录和状态面板配置。',
  'qq-serve': '管理 QQ 绑定，接入官方机器人与 OneBot。',
  servers: '管理游戏服连接和 TShock 接口。',
  'world-preview': '查看实时地图，为建筑预览和地图回档提供图格数据。',
};
const artwork = {
  'account-attributes': ['chart', 'iris'], accounts: ['users', 'blue'],
  'anti-cheat': ['verified', 'jade'], antiangel: ['scan', 'rose'], apm: ['grid', 'ocean'],
  automation: ['backup', 'amber'], base: ['layers', 'iris'], 'boss-limit': ['crown', 'amber'],
  'config-anything': ['settings', 'slate'], 'connection-guard': ['shield', 'blue'],
  'cross-version': ['swap', 'ocean'], curfew: ['moon', 'iris'], 'data-items': ['box', 'amber'],
  'data-projectiles': ['spark', 'rose'], dimensions: ['layers', 'iris'], 'emote-command': ['smile', 'amber'],
  'file-manager': ['folder', 'blue'], 'gameplay-settings': ['settings', 'jade'], history: ['history', 'ocean'],
  house: ['home', 'amber'], init: ['server', 'blue'], market: ['store', 'iris'],
  'no-update-check': ['lock', 'slate'], performance: ['pulse', 'jade'], 'personal-permissions': ['badge', 'blue'],
  'qq-render': ['image', 'rose'], 'qq-serve': ['chat', 'blue'], 'reward-chest': ['box', 'amber'],
  'risk-control': ['scan', 'rose'], shopui: ['store', 'rose'], servers: ['server', 'ocean'],
  vote: ['checklist', 'jade'], web: ['panel', 'iris'], 'world-info': ['globe', 'blue'], 'world-preview': ['map', 'jade'],
};

export function presentation(plugin) {
  const shared = sharedPresentation(plugin);
  const hasName = typeof plugin.displayName === 'string' && plugin.displayName.trim();
  const title = !hasName && shared.title === plugin.name && Object.hasOwn(labels, plugin.name)
    ? labels[plugin.name] : shared.title;
  const [icon, tone] = Object.hasOwn(artwork, plugin.name) ? artwork[plugin.name] : [shared.icon, 'iris'];
  const summary = Object.hasOwn(summaries, plugin.name) ? summaries[plugin.name] : shared.summary || plugin.description;
  return { title, icon, tone, summary: summary?.startsWith(title + '：') ? summary.slice(title.length + 1) : summary };
}
