import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { AccessControl } from '../plugins/accounts/access-control.js'
import { builtinPages } from '../client/core/builtin-pages.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const access = new AccessControl({ canAccessServer: () => true })
const contracts = []
const excluded = new Set([
  'test',
  'ui',
  'client',
  'dist',
  'public',
  'data',
  'plugin',
  'node_modules',
  'obj',
  'bin',
])
async function sources(dir) {
  const files = []
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name)
    if (item.isDirectory() && !excluded.has(item.name))
      files.push(...(await sources(file)))
    else if (
      item.isFile() &&
      item.name.endsWith('.js') &&
      item.name !== 'access.js'
    )
      files.push(file)
  }
  return files
}
for (const plugin of await readdir(path.join(root, 'plugins'), {
  withFileTypes: true,
})) {
  if (!plugin.isDirectory()) continue
  const dir = path.join(root, 'plugins', plugin.name)
  const files = await sources(dir)
  let contract
  try {
    contract = (await import(pathToFileURL(path.join(dir, 'access.js')).href))
      .default
  } catch (error) {
    if (
      error.code !== 'ERR_MODULE_NOT_FOUND' ||
      error.url !== pathToFileURL(path.join(dir, 'access.js')).href
    )
      throw error
  }
  if (!contract) {
    for (const file of files) {
      if (
        /app\.(get|post|put|patch|delete)\(\s*['"]\/api\//.test(
          await readFile(file, 'utf8'),
        )
      )
        throw new Error(`管理插件缺少 access.js: ${file}`)
    }
    continue
  }
  if (contract.owner !== plugin.name)
    throw new Error(`权限契约归属错误: ${plugin.name}`)
  contracts.push({ contract, files })
}
contracts.push({
  contract: (await import('../src/registry-access.js')).default,
  files: [path.join(root, 'src/registry.js')],
})
for (const { contract, files } of contracts) {
  access.policyApp({}, contract)
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const match of source.matchAll(
      /app\.(get|post|put|patch|delete)\(\s*['"](\/api\/[^'"]+)['"]/g,
    )) {
      if (
        !contract.actions.some(
          (a) => a.method === match[1].toUpperCase() && a.path === match[2],
        )
      )
        throw new Error(`API 未声明权限: ${file}: ${match[1]} ${match[2]}`)
    }
  }
}
const ids = new Set(access.entries('actions').map((a) => a.id))
for (const feature of access.entries('features')) {
  for (const id of feature.requires)
    if (!ids.has(id))
      throw new Error(`功能引用未知 API: ${feature.id} -> ${id}`)
}
for (const module of access.entries('modules')) {
  for (const id of module.requires)
    if (!ids.has(id)) throw new Error(`模块引用未知 API: ${module.id} -> ${id}`)
}
const featureIds = new Set(access.entries('features').map((f) => f.id))
for (const page of builtinPages) {
  if (!featureIds.has(page.feature))
    throw new Error(`宿主页面引用未知功能: ${page.id}`)
}
for (const { contract } of contracts) {
  let source
  try {
    source = await readFile(
      path.join(root, 'plugins', contract.owner, 'ui/index.js'),
      'utf8',
    )
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    continue
  }
  for (const match of source.matchAll(/feature:\s*['"]([^'"]+)['"]/g))
    if (!featureIds.has(match[1]))
      throw new Error(`前端引用未知功能: ${match[1]}`)
}
console.log(
  `权限契约检查通过：${contracts.length} 个契约，${access.catalog().modules.filter((m) => !m.superadminOnly).length} 个可授权模块，${ids.size} 个内部路由，${featureIds.size} 个界面功能。`,
)
