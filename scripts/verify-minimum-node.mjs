#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const release = path.resolve(process.argv[2] || '')
const executable = path.resolve(process.argv[3] || '')
assert.ok(process.argv[2] && process.argv[3], 'Usage: verify-minimum-node <release-directory> <verified-node.exe>')
const work = await fs.mkdtemp(path.join(root, 'tmp/minimum-node-'))
const summary = JSON.parse(await fs.readFile(path.join(release, 'release-summary.json'), 'utf8'))
const dir = path.join(release, `tsweb-${summary.version}-win-lite-x64`)
const socket = net.createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TSWEB_|^NODE_OPTIONS$|^NODE_PATH$/i.test(key)))
Object.assign(env, { TSWEB_PORT: String(port), TSWEB_DATA_DIR: path.join(work, 'data'), TSWEB_INCOMING_DIR: path.join(work, 'incoming'), TSWEB_PLUGINS_DIR: path.join(dir, 'plugins'), TSWEB_NONINTERACTIVE: '1' })
const child = spawn(executable, ['--input-type=module', '-e', "import {createRequire} from 'node:module';const sharp=createRequire(import.meta.url)('sharp');console.log('minimum-runtime:'+process.version+' sharp:'+sharp.versions.sharp);await import('./src/index.js')"], { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let output = '', ended = false
child.stdout.on('data', bytes => { output += bytes })
child.stderr.on('data', bytes => { output += bytes })
const exit = new Promise(resolve => child.once('exit', code => { ended = true; resolve(code) }))
try {
  let ready = false
  for (let i = 0; i < 150 && !ended; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/setup/check`, { signal: AbortSignal.timeout(500) })).ok) { ready = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(ready, output)
  assert.match(output, /minimum-runtime:v20\.9\.0 sharp:/)
  async function request(url, options = {}) {
    const response = await fetch(`http://127.0.0.1:${port}${url}`, { ...options, signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const admin = await request('/api/auth/create-admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'minimum-runtime-test', password: 'temporary-isolated-runtime-check' }) })
  const result = await request('/api/plugins', { headers: { Authorization: `Bearer ${admin.token}` } })
  assert.equal(result.plugins.length, 8)
  assert.ok(result.plugins.every(plugin => plugin.enabled && plugin.backendLoaded && plugin.backendState === 'ready'))
  child.stdin.write('exit\n')
  const code = await Promise.race([exit, new Promise(resolve => { const timer = setTimeout(() => resolve('timeout'), 5000); timer.unref() })])
  assert.equal(code, 0, output)
  const report = { testedAt: new Date().toISOString(), node: 'v20.9.0', nativeSharp: true, backendsReady: result.plugins.map(plugin => plugin.name), isolatedState: true, result: 'passed' }
  await fs.writeFile(path.join(release, 'minimum-node-verification.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally {
  if (!ended) { child.kill(); await exit }
  await fs.rm(work, { recursive: true, force: true, maxRetries: 3 })
}
