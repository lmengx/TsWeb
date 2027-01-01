/**
 * 插件身份的闭集判定（不可卸载 / 不可更新）。
 *
 * 为什么要单独成模块：这两个判定原先各写在 src/registry.js 里，且**曾经共用同一个
 * BUILTIN 判定**——于是"保护某个自带插件"就会连带禁掉它的更新通道。两次实测教训：
 *   1. 把 market 加进 BUILTIN 以保护它 → 市场自举更新立刻 403（见 docs/插件市场自举更新设计.md §4.2）；
 *   2. base 携带游戏服侧的 Base.dll（世界启动、控制台、玩家管理），修它只能整包换发行版
 *      → 一次单个 DLL 的修复要重新发整个发行包。
 * 现在三个集合分开表达，并可被测试直接断言（plugins/market/test/update-gate.test.mjs）。
 */

/** 内置插件：随发行包自带，不可卸载（可禁用）。 */
export const BUILTIN = new Set(['accounts', 'servers', 'web', 'data-items', 'data-projectiles', 'base'])

/**
 * 不可卸载，但**允许更新**的插件。
 *   - market：它就是插件管理入口本身，卸载等于把入口拆掉；
 *   - 内置插件另有 UPDATABLE_BUILTIN 表达"能更新"的一面。
 */
export const NO_UNINSTALL = new Set([...BUILTIN, 'market'])

/** Web 前端走独立投放通道；其它内置插件可通过完整包事务更新。 */
export const UPDATABLE_BUILTIN = new Set([...BUILTIN].filter(name => name !== 'web'))

/** 能否从本地包/市场更新这个插件（entry 为登记表条目，可为空）。 */
export function canUpdate(name, entry) {
  return name !== 'web'
}

/** 能否卸载（内置与 market 都只允许停用，不允许卸载）。 */
export function canUninstall(name, entry) {
  return !(NO_UNINSTALL.has(name) || entry?.source === 'builtin')
}

/** 卸载被拒时的说明文案（区分"自带插件"与"市场插件"两种原因）。 */
export function uninstallRefusal(name, entry) {
  if (BUILTIN.has(name) || entry?.source === 'builtin') return '自带插件不可卸载（需要停用请用 disable）'
  if (name === 'market') return '市场插件不可卸载（卸载它将失去插件管理入口；需要停用请用 disable）'
  return ''
}
