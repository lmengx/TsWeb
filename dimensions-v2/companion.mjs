// Build a separate local candidate, without changing the public QQ plugin version.
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { pack, validate, collectFiles } from '../scripts/pack-plugin.mjs'
const root = fileURLToPath(new URL('..', import.meta.url))
if (!process.argv[2]) throw Error('请指定单独的本地目录')
const out = path.resolve(process.argv[2])
await fs.mkdir(out)
const automation = process.argv.includes('--automation')
const source = path.join(root, automation ? 'plugins/automation' : 'plugins/qq-serve')
const dir = await fs.mkdtemp(path.join(root, 'tmp/qq-dimensions-'))
for (const { rel } of collectFiles(source)) {
  if (rel.endsWith('.deps.json')) continue
  const file = path.join(dir, rel)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.copyFile(path.join(source, rel), file)
}
const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json')))
pkg.version = automation ? '2.1.7-dim2' : '2.6.7-dim2'
pkg.releaseNotes = automation
  ? '兼容维度 2.0 共享角色动作，保留原有自动化任务标识。'
  : '维度 2.0 本机配套测试版。等待独立中心身份查询和确认，兼容旧版同步接口。'
await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
await validate(dir, pkg.name, { build: false })
const file = await pack(dir, pkg.name, pkg.version, path.join(out, 'packages'))
const b = await fs.readFile(file)
const entry = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  releaseNotes: pkg.releaseNotes,
  sha256: createHash('sha256').update(b).digest('hex'),
  size: b.length,
  url: 'packages/' + path.basename(file),
  requires: pkg.tsweb.requires ?? [],
  hasDll: true,
  hasClient: true,
  tags: pkg.tsweb.tags,
  accessApi: 1,
  clientApi: 2,
}
await fs.writeFile(path.join(out, 'market.json'), JSON.stringify({ schema: 1, packages: [entry] }, null, 2))
console.log(pkg.name, entry.version, entry.size)
