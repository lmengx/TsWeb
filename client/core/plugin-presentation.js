// Shared display metadata for the market and installed plugin manager.
export const presentations = {
  'reward-chest': { title: '奖励箱', icon: 'box', summary: '将地图宝箱设为每个账号可独立领取一次的奖励箱，支持批量初始化与编辑奖励。' },
  automation: { title: '开档与备份', icon: 'clock', summary: '预约重开世界、整服备份和恢复，支持联合开档与插件清理动作。' },
  'cross-version': { title: '跨版本联机', icon: 'arrow' },
  'traffic-forward': { title: '流量转发', icon: 'arrow', summary: '游戏端口分流 HTTP、认证 SSH 和 TShock 进程终端，支持单端口运维。' },
  'name-guard': { title: '玩家名防护', icon: 'shield', summary: '入服时拒绝保留名称、星号、换行和不可见控制字符。' },
  dimensions: { title: '维度多服中转', icon: 'layers', summary: '统一游戏入口，在多个世界间切换，并在连接失败时返回备用大厅。' },
  'anti-cheat': { title: '反作弊', icon: 'shield', summary: '检测违禁物品与弹幕，记录违规行为。' },
  'online-stats': { title: '在线统计', icon: 'chart', summary: '统计在线趋势、游玩时长与玩家排行。' },
  'account-attributes': { title: '账号属性', icon: 'chart', summary: '按关联账号与游玩时长统计账号属性，预览并手动清理长期未登录的小号。' },
  'qq-bind': { title: 'QQ 绑定', icon: 'users', summary: '管理 QQ 与游戏账号的绑定关系。' },
  'qq-official': { title: 'QQ 官方机器人', icon: 'users', summary: '填写自己的机器人凭证，在面板中托管 QQ 消息与响应。' },
  'task-scheduler': { title: '自动任务', icon: 'clock', summary: '按计划执行服务器指令和任务。' },
  'status-panel': { title: '状态面板', icon: 'panel', summary: '自定义游戏内服务器信息面板。' },
  promotion: { title: '自动晋升', icon: 'badge', summary: '根据绑定状态和游玩时长调整权限组。' },
  'legacy-import': { title: '旧版数据导入', icon: 'folder', summary: '迁移旧版 QQ 绑定记录。' },
  patch1458: { title: '版本修复', icon: 'wrench', summary: '修复 1.4.5.8 新内容兼容问题。' },
  base: { title: '基础功能', icon: 'box', summary: '提供玩家管理、控制台和权限组等基础功能。' },
  accounts: { title: '账户管理', icon: 'users' },
  servers: { title: '服务器管理', icon: 'panel' },
  web: { title: '管理面板', icon: 'panel' },
  'data-items': { title: '物品数据', icon: 'box' },
  'data-projectiles': { title: '弹幕数据', icon: 'box' },
  'gameplay-settings': { title: '玩法设置', icon: 'wrench' },
  'file-manager': { title: '文件管理', icon: 'folder' },
  'config-anything': { title: '插件配置', icon: 'wrench' },
  registration: { title: '注册管理', icon: 'users' },
  vote: { title: '投票', icon: 'badge' },
  'boss-limit': { title: 'Boss 限制', icon: 'shield' },
  market: { title: '插件市场', icon: 'box', summary: '查找和安装服务器插件。' },
};
export const iconPaths = {
  box: '<path d="m12 3 9 5v8l-9 5-9-5V8l9-5ZM3 8l9 5 9-5M12 13v8"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m8 12 3 3 5-6"/>',
  chart: '<path d="M4 3v17h17M8 16v-4m5 4V9m5 7V5"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
  badge: '<path d="m12 3 3 2 4 1 1 4-1 4-3 2-4 2-4-2-3-2-1-4 1-4 4-1 3-2Z"/><path d="m8 10 3 3 5-5"/>',
  folder: '<path d="M3 7V5h6l2 2h10v13H3V7Zm9 4v6m-3-3 3 3 3-3"/>',
  wrench: '<path d="m14 6 4 4 3-3a7 7 0 0 1-9 9l-6 6-4-4 6-6a7 7 0 0 1 9-9l-3 3Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 2l1 4M4 12l1 4a8 8 0 0 0 13 2"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M9 8v8m6-8v8"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  update: '<circle cx="12" cy="12" r="9"/><path d="M12 17V7m-4 4 4-4 4 4"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  tag: '<path d="M3 3h8l10 10-8 8L3 11V3Z"/><circle cx="7.5" cy="7.5" r="1"/>',
  file: '<path d="M14 2H5v20h14V7l-5-5Zm0 0v6h5M8 13h8m-8 4h6"/>',
};
export function presentation(plugin) {
  const fallback = presentations[plugin.name] || { title: plugin.name, icon: 'box' };
  const displayName = typeof plugin.displayName === 'string' && plugin.displayName.trim();
  return displayName ? { ...fallback, title: displayName } : fallback;
}
export function packageSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
