import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Directory, loginNotifications } from '../panel/accounts.js'
import { archiveGroups } from '../../plugins/dimensions/automation-archives.js'

test('自动化预览与中心一致，包含禁用组或遗漏成员均拒绝', () => {
  const targets = [
    { serverId: 'a', archiveGroupId: 'x', enabled: true },
    { serverId: 'b', archiveGroupId: 'x', enabled: true },
    { serverId: 'c', archiveGroupId: 'y', enabled: false },
    { serverId: 'd', archiveGroupId: 'z', enabled: true },
    { serverId: 'e', archiveGroupId: 'z', enabled: false },
  ]
  for (const enabled of [false, true]) {
    const config = { identity: { enabled }, targets }
    const preview = (ids) => Directory.prototype.automationGroups.call({ enabled, targets }, ids)
    for (let mask = 0; mask < 1 << targets.length; mask++) {
      const ids = targets.filter((_, i) => mask & (1 << i)).map((t) => t.serverId)
      let groups
      try {
        groups = archiveGroups(config, ids)
      } catch (error) {
        assert.throws(() => preview(ids), { status: 409, message: error.message })
        continue
      }
      assert.deepEqual(preview(ids), groups)
    }
  }
})

async function temporary(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-notices-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  return home
}

const active = () => false

test('并发面板实例及重载不重复提醒，未知结果不重试，不记录 QQ 身份和地址', async (t) => {
  const home = await temporary(t)
  const row = { id: randomUUID(), expiresAt: Date.now() + 300000, ip: 'localhost', owners: ['example'] }
  const observed = []
  const receive = async ({ id }) => { observed.push(id) }
  const poll = () => loginNotifications(home)([row], receive, active)
  await Promise.all([poll(), poll(), poll()])
  await poll()
  assert.deepEqual(observed, [row.id])
  const folder = path.join(home, 'login-notices')
  const [name] = await fs.readdir(folder)
  assert.match(name, /^\d+-[a-f0-9]{64}$/)
  assert.equal((await fs.stat(path.join(folder, name))).size, 0)
  const next = { ...row, id: randomUUID() }
  await assert.rejects(loginNotifications(home)([next], async () => { throw Error('结果未知') }, active))
  await loginNotifications(home)([row, next], receive, active)
  assert.deepEqual(observed, [row.id])
})

test('到期提醒被清理，已卸载实例及过期请求不产生提醒', async (t) => {
  const home = await temporary(t)
  const folder = path.join(home, 'login-notices')
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, '1-' + 'a'.repeat(64)), '')
  await fs.writeFile(path.join(folder, 'other'), '')
  const deliver = loginNotifications(home)
  const id = randomUUID()
  await deliver([{ id, expiresAt: Date.now() - 1 }], assert.fail, active)
  await deliver([{ id, expiresAt: Date.now() + 300000 }], assert.fail, () => true)
  assert.deepEqual(await fs.readdir(folder), ['other'])
})
