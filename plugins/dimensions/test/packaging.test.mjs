import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { validate, pack, tarList } from '../../../scripts/pack-plugin.mjs'
test('backend build hook validates declared outputs and packages runtime without source, dependencies or state', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-pack-')); t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const src = path.join(dir, 'fixture'); await fs.mkdir(path.join(src, 'engine'), { recursive: true })
  const pkg = { name: 'fixture', version: '1.0.0', type: 'module', tsweb: { accessApi: 1, buildBackend: './engine/build.mjs', runtimeFiles: ['./runtime/engine.mjs'] } }
  await fs.writeFile(path.join(src, 'package.json'), JSON.stringify(pkg)); await fs.writeFile(path.join(src, 'index.js'), 'export function apply() {}')
  await fs.writeFile(path.join(src, 'engine/build.mjs'), 'import fs from "node:fs/promises"; export async function buildBackend(){await fs.mkdir(new URL("../runtime/",import.meta.url),{recursive:true});await fs.writeFile(new URL("../runtime/engine.mjs",import.meta.url),"export const ready = true") }')
  for (const sub of ['test', 'ui', 'node_modules', 'data']) { await fs.mkdir(path.join(src, sub)); await fs.writeFile(path.join(src, sub, 'private.js'), 'exclude') }
  await assert.rejects(validate(src, 'fixture', { build: false }), /缺少后端运行产物/)
  const result = await validate(src, 'fixture', { build: true }); assert.ok(result.files.some(f => f.rel === 'runtime/engine.mjs'))
  assert.ok(result.files.every(f => !/^(engine|test|ui|node_modules|data)\//.test(f.rel)))
  const archive = await pack(src, 'fixture', '1.0.0', path.join(dir, 'out')), entries = []
  await tarList({ file: archive, onReadEntry: item => entries.push(item.path) })
  assert.ok(entries.includes('fixture/runtime/engine.mjs'))
  assert.ok(!entries.some(f => /\/(engine|test|ui|node_modules|data)\//.test(f)))
  pkg.tsweb.runtimeFiles = ['../outside.mjs']; await fs.writeFile(path.join(src, 'package.json'), JSON.stringify(pkg))
  await assert.rejects(validate(src, 'fixture', { build: false }), /非法后端运行产物路径/)
  pkg.tsweb.runtimeFiles = ['./engine/build.mjs']; await fs.writeFile(path.join(src, 'package.json'), JSON.stringify(pkg))
  await assert.rejects(validate(src, 'fixture', { build: false }), /被打包规则排除/)
})
