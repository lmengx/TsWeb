import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHmac, createHash } from 'node:crypto'

test('actual C# protocol accepts JS signatures and rejects replay, tampering, wrong destination and expiry', { timeout: 300000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-protocol-')); t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const key = 'a'.repeat(64), now = Date.now()
  const payload = Buffer.from(JSON.stringify({ v: 1, ip: '2001:db8::1', dimension: 'hall', session: 'session-123', nonce: 'a'.repeat(36), at: now })).toString('base64url')
  const sign = text => createHmac('sha256', key).update(text).digest('hex')
  await fs.writeFile(path.join(dir, 'input.json'), JSON.stringify({ key, now, value: payload + '.' + sign(payload) }))
  const files = ['../plugin/BridgeProtocol.cs', './fixtures/ProtocolChecks.cs'].map(relative => fileURLToPath(new URL(relative, import.meta.url)))
  await fs.writeFile(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map(file => `<Compile Include="${file.replaceAll('&', '&amp;')}" />`).join('')}</ItemGroup></Project>`)
  const { stdout } = await promisify(execFile)('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', path.join(dir, 'input.json')], { windowsHide: true, timeout: 80000 })
  const result = JSON.parse(stdout.trim().split('\n').at(-1))
  assert.equal(result.ack, payload + '.' + sign('ack:' + payload))
  assert.equal(result.fingerprint, createHash('sha256').update(key).digest('hex'))
  assert.equal(Buffer.from(result.packet, 'base64').readUInt16LE(), Buffer.from(result.packet, 'base64').length)
})
