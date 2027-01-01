import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createPlayerApi } from '../ui/original/utils/player-api.js'
import { playerRequest, fillDevices } from '../center-devices.js'
import { projectDevices } from '../../../dimensions-v2/panel/accounts.js'

test('staged update relays only the current server devices and rejects caller-provided UUIDs', async () => {
  const input = { accounts: [{ id: 'a', name: 'A', uuids: [{ value: 'older' }, { value: 'new' }], passwordHash: 'private' },
    { id: 'b', name: 'B', uuids: [{ value: 'other' }] }],
    mappings: [{ accountId: 'a', serverId: 's', localId: 7 }, { accountId: 'b', serverId: 'x', localId: 7 }] }
  const rows = projectDevices(input, 's')
  assert.deepEqual(rows, [{ localId: 7, name: 'A', uuids: ['older', 'new'] }])
  const actor = {}, server = { id: 's' }, calls = []
  const ctx = { get: () => ({ async legacyDevices(user, id) {
    assert.equal(user, actor); assert.equal(id, 's'); return rows
  } }), tshock: { postFor: (...args) => calls.push(args) } }
  const account = { id: 7, username: 'A', devicesAvailable: false }
  await fillDevices(ctx, actor, server, { document: { account } })
  assert.deepEqual(account.uuids, ['older', 'new'])
  const other = { ID: 7, Username: 'B', DevicesAvailable: false }
  await fillDevices(ctx, actor, server, { users: [other] })
  assert.equal(other.DevicesAvailable, false)
  await playerRequest(ctx, actor, server, '/data/base/players/timed-ban', {
    player: 'A', durationSeconds: 30, uuid: 'fake', projection: 'fake', operation: 'ban' })
  assert.deepEqual(calls, [[server, '/data/base/players/center-operation',
    { player: 'A', durationSeconds: 30, reason: '', operation: 'timed-ban', projection: JSON.stringify(rows) }]])
  const revision = 'A'.repeat(64)
  await playerRequest(ctx, actor, server, '/data/base/players/ban-scope', { player:'A', projection:'fake', uuid:'fake' })
  assert.deepEqual(calls.at(-1)[2], { player:'A', operation:'ban-scope', projection:JSON.stringify(rows) })
  await playerRequest(ctx, actor, server, '/data/base/players/ban', { player:'A', scopeRevision:revision, ip:'fake' })
  assert.deepEqual(calls.at(-1)[2], { player:'A', reason:'', operation:'ban', scopeRevision:revision, projection:JSON.stringify(rows) })
})

test('detail adapter retains multiple UUIDs, legacy single UUID and explicit lookup failures', async () => {
  for (const [fields, expected] of [
    [{ uuid: 'b', uuids: ['a', 'b'] }, ['a', 'b']],
    [{ uuid: 'legacy' }, ['legacy']],
    [{ uuid: '', uuids: [], devicesAvailable: false }, []],
  ]) {
    const player = createPlayerApi({ state: { serverId: 'local' }, canFeature: () => false,
      api: async () => ({ document: { account: { username: 'Alice', ...fields } } }) })
    const { users: [row] } = await (await player.get('/api/tshock/userdata?username=Alice')).json()
    assert.deepEqual(row.UUIDs, expected)
    assert.equal(row.DevicesAvailable, fields.devicesAvailable !== false)
  }
})

test('Base device adapter handles local, disabled, managed and unavailable providers', { timeout: 120000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tsweb-account-devices-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const sources = ['shared/DimensionAccountDirectory.cs', 'shared/DimensionDevices.cs',
    'plugins/dimensions/plugin/DimensionDevices.cs', 'plugins/base/plugin/AccountDevices.cs',
    'plugins/base/test/fixtures/account-devices.cs']
  const project = path.join(dir, 'Checks.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><NuGetAudit>false</NuGetAudit></PropertyGroup>
    <ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
    ${sources.map(f => `<Compile Include="${path.join(root, f)}" />`).join('')}
    </ItemGroup></Project>`)
  const run = spawnSync('dotnet', ['run', '--project', project, '-c', 'Release'], { encoding: 'utf8', timeout: 100000 })
  assert.equal(run.status, 0, run.stdout + run.stderr)
  assert.match(run.stdout, /device checks passed/)
})
