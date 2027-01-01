const fail = (status, message) => Object.assign(new Error(message), { status });
export function validateConfig(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
    !['inherit', 'mediumcore', 'hardcore'].includes(value.deathMode) ||
    !['inherit', 'forced', 'randomTeams'].includes(value.pvpMode) ||
    typeof value.resetRandomTeamsOnWorldChange !== 'boolean') throw fail(400, '请选择有效的玩法规则');
  if (Object.keys(value).some(k => !['deathMode', 'pvpMode', 'resetRandomTeamsOnWorldChange', 'mediumcoreDrops', 'hardcoreAccountDeath', 'enabledTeams', 'spectatorAdmins',
    'allowPlayerTeamSwitch', 'teamSwitchCooldownEnabled', 'teamSwitchCooldownMinutes', 'teamSwitchCooldownHours'].includes(k)))
    throw fail(400, '包含不支持的玩法配置');
  const enabledTeams = Object.hasOwn(value, 'enabledTeams') ? value.enabledTeams : [1, 2, 3, 4, 5];
  if (!Array.isArray(enabledTeams) || enabledTeams.length < 2 || enabledTeams.length > 5 ||
    enabledTeams.some(team => !Number.isInteger(team) || team < 1 || team > 5) || new Set(enabledTeams).size !== enabledTeams.length)
    throw fail(400, '随机分队至少启用两支不同队伍');
  const spectatorAdmins = Object.hasOwn(value, 'spectatorAdmins') ? value.spectatorAdmins : [];
  if (!Array.isArray(spectatorAdmins) || spectatorAdmins.length > 1024 ||
    spectatorAdmins.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(spectatorAdmins).size !== spectatorAdmins.length)
    throw fail(400, '观战管理员账号列表无效');
  const allowPlayerTeamSwitch = Object.hasOwn(value, 'allowPlayerTeamSwitch') ? value.allowPlayerTeamSwitch : false;
  const teamSwitchCooldownEnabled = Object.hasOwn(value, 'teamSwitchCooldownEnabled') ? value.teamSwitchCooldownEnabled : false;
  const hasHours = Object.hasOwn(value, 'teamSwitchCooldownHours');
  if (hasHours && (!Number.isInteger(value.teamSwitchCooldownHours) || value.teamSwitchCooldownHours < 1 || value.teamSwitchCooldownHours > 168))
    throw fail(400, '旧换队冷却小时值无效');
  const teamSwitchCooldownMinutes = Object.hasOwn(value, 'teamSwitchCooldownMinutes') ? value.teamSwitchCooldownMinutes : hasHours ? value.teamSwitchCooldownHours * 60 : 60;
  if (hasHours && teamSwitchCooldownMinutes !== value.teamSwitchCooldownHours * 60)
    throw fail(400, '换队冷却的小时值与分钟值冲突');
  if (typeof allowPlayerTeamSwitch !== 'boolean' || typeof teamSwitchCooldownEnabled !== 'boolean')
    throw fail(400, '玩家换队规则开关须为布尔值');
  if (!Number.isInteger(teamSwitchCooldownMinutes) || teamSwitchCooldownMinutes < 1 || teamSwitchCooldownMinutes > 10080)
    throw fail(400, '换队冷却时长须为 1 至 10080 分钟');
  const hardcoreAccountDeath = Object.hasOwn(value, 'hardcoreAccountDeath') ? value.hardcoreAccountDeath : false;
  if (typeof hardcoreAccountDeath !== 'boolean') throw fail(400, '账号硬核开关须为布尔值');
  const rules = Object.hasOwn(value, 'mediumcoreDrops') ? value.mediumcoreDrops : {
    enabled: false, inventory: { range: 1, keep: 1 }, equipment: { range: 0, keep: 0 },
  };
  if (!rules || Array.isArray(rules) || typeof rules !== 'object' || Object.keys(rules).length !== 3 || typeof rules.enabled !== 'boolean')
    throw fail(400, '中核保留规则不完整');
  for (const [key, max] of [['inventory', 50], ['equipment', 10]]) {
    const pair = rules[key];
    if (!pair || Array.isArray(pair) || typeof pair !== 'object' || Object.keys(pair).length !== 2 ||
      !Number.isInteger(pair.range) || !Number.isInteger(pair.keep) || pair.range < 0 || pair.range > max || pair.keep < 0 || pair.keep > pair.range)
      throw fail(400, `中核${key === 'inventory' ? '物品栏' : '装备栏'}：范围须为 0–${max}，保留格数须为 0–范围格数`);
  }
  const { teamSwitchCooldownHours: _legacyHours, ...normalized } = value;
  return { ...normalized, mediumcoreDrops: rules, hardcoreAccountDeath, allowPlayerTeamSwitch, teamSwitchCooldownEnabled, teamSwitchCooldownMinutes,
    enabledTeams: [...enabledTeams].sort((a, b) => a - b),
    spectatorAdmins: [...spectatorAdmins].sort((a, b) => a - b) };
}
export function validateOperation(body) {
  if (!body || !/^[a-zA-Z0-9-]{16,80}$/.test(body.operationId || '') ||
    !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 ||
    typeof body.expectedWorldId !== 'string' || !/^-?\d{1,12}$/.test(body.expectedWorldId))
    throw fail(400, '操作信息已失效，请重新读取');
  return { operationId: body.operationId, expectedRevision: body.expectedRevision, expectedWorldId: body.expectedWorldId };
}
export function validateTeamAssignment(body) {
  const operation = validateOperation(body);
  if (!Number.isSafeInteger(body.accountId) || body.accountId <= 0 || !Number.isInteger(body.team) || body.team < 1 || body.team > 5)
    throw fail(400, '分队玩家或队伍无效');
  return { ...operation, accountId: body.accountId, team: body.team };
}
export class GameplayService {
  constructor(ctx) { this.ctx = ctx; this.disposed = false; }
  async call(id, suffix, params = {}, signal) {
    if (this.disposed) throw fail(503, '玩法设置正在停用');
    signal?.throwIfAborted();
    if (typeof id !== 'string' || !id) throw fail(400, '请先选择服务器');
    const server = this.ctx.servers.getRaw(id);
    if (!server) throw fail(404, '服务器不存在');
    let response;
    try { response = await this.ctx.tshock.fetchFor(server, `/data/gameplay-settings/${suffix}`, params, { signal, timeoutMs: 12000 }); }
    catch (err) { signal?.throwIfAborted(); throw fail(502, '连接游戏服失败：' + err.message); }
    signal?.throwIfAborted();
    if (this.disposed) throw fail(503, '玩法设置正在停用');
    const data = response.data, status = Number(data?.status || response.status || 502);
    if (status === 404 && suffix !== 'operation') throw fail(501, '游戏服尚未启用玩法设置，请检查插件同步状态');
    if (status === 401 || status === 403) throw fail(502, '游戏服令牌需要 tsweb.gameplay-settings.manage 权限');
    if (!response.ok || status >= 400 || !data || data.error)
      throw fail([400, 404, 409, 429, 503].includes(status) ? status : 502, data?.error || '游戏服未返回有效结果');
    return data;
  }
  save(id, body, actor, signal) {
    const config = validateConfig(body?.config), operation = validateOperation(body);
    return this.call(id, 'config/set', { ...operation, config: JSON.stringify(config), actor }, signal);
  }
  reset(id, body, actor, signal) { return this.call(id, 'teams/reset', { ...validateOperation(body), actor }, signal); }
  assign(id, body, actor, signal) { return this.call(id, 'teams/assign', { ...validateTeamAssignment(body), actor }, signal); }
}
