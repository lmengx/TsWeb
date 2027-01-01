import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
const { configWarnings, httpError, normalizeConfig, validateConfig } =
  await import(`./config.js${new URL(import.meta.url).search}`)

/** 仅由显式导入入口转换旧格式，正常配置读取不进行自动迁移。 */
export function parseLegacyStatusPanel(input = {}) {
  let source = input.data ?? input.text
  if (typeof source === 'string') {
    try { source = JSON.parse(source.replace(/^\uFEFF/, '')) }
    catch { throw httpError(400, '状态面板文件不是合法 JSON，请选择旧版 tshock/TSWeb/statuspanel.json') }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw httpError(400, '请选择旧版 tshock/TSWeb/statuspanel.json')
  }
  const raw = structuredClone(source)
  const legacyRows = raw.statusTextSettings
  if (raw.panels == null || (typeof raw.panels === 'object' && !Array.isArray(raw.panels) && !Object.keys(raw.panels).length)) {
    if (!Array.isArray(legacyRows)) throw httpError(400, '旧状态面板必须包含 panels 对象或 statusTextSettings 行数组')
    raw.panels = { default: legacyRows }
  } else if (legacyRows != null && (!Array.isArray(legacyRows) || legacyRows.length)) {
    throw httpError(400, '文件同时包含 panels 和 statusTextSettings，请先确认要保留的面板内容')
  }
  delete raw.statusTextSettings
  // 旧版本允许空的面板级空格表；其含义为使用全局宽度。
  if (raw.panelSpacers == null) raw.panelSpacers = {}
  for (const field of ['panels', 'panelSpacers']) {
    if (raw[field] && Object.keys(raw[field]).includes('__proto__')) {
      throw httpError(400, `${field} 不能使用面板名「__proto__」，请重命名后再导入`)
    }
  }
  validateConfig(raw)
  const notes = []
  const config = normalizeConfig(raw, notes)
  return { config, warnings: [...notes, ...configWarnings(config)] }
}

export function createStatusPanelImportModule(service, dataDir) {
  return {
    id: 'status-panel', title: '旧版状态面板', owner: 'status-panel', requiresServer: true,
    serverModule: 'status-panel.status-panel',
    description: '把旧版状态面板导入指定游戏服，保留面板、文本、颜色、占位符及刷新间隔；确认后替换该服现有配置，并先保存备份。',
    sourceHint: '旧版游戏服的 tshock/TSWeb/statuspanel.json（自定义 TShock 保存目录时取该目录下的 TSWeb/statuspanel.json）。先下载旧文件，再在此选择文件；支持 panels 多面板及 statusTextSettings 单面板格式。',
    async run(input, { dryRun, actor }) {
      const serverId = typeof input?.serverId === 'string' ? input.serverId.trim() : ''
      if (!serverId) throw httpError(400, '请选择导入的目标服务器')
      const { config, warnings } = parseLegacyStatusPanel(input)
      const imported = Object.entries(config.panels).map(([name, rows]) => ({ name, rows: rows.length }))
      const describe = before => ({
        serverId: before.serverId, serverName: before.serverName, config, warnings,
        imported, skipped: [], conflicts: [], applied: false,
        previousPanels: Object.keys(before.config.panels),
        note: `将替换「${before.serverName}」的状态面板配置；${dryRun ? '仅预览，尚未写入游戏服' : '原配置已备份，游戏服已确认保存'}。`,
      })
      if (dryRun) return describe(await service.readConfig(serverId))
      // 与普通编辑共用串行队列，备份失败时不修改游戏服。
      return service._queueEdit(async () => {
        const before = await service.readConfig(serverId)
        const backupId = `${Date.now()}-${randomUUID()}.json`
        const dir = path.join(dataDir, 'legacy-backups')
        await mkdir(dir, { recursive: true })
        await writeFile(path.join(dir, backupId), JSON.stringify({
          serverId, serverName: before.serverName, actor, at: new Date().toISOString(), config: before.config,
        }, null, 2), { encoding: 'utf8', flag: 'wx' })
        service._assertActive()
        await service._setConfig(serverId, config, { actor, audit: true })
        return { ...describe(before), applied: true, appliedCount: imported.length, backupId }
      })
    },
  }
}
