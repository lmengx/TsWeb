import fs from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
export async function panel(lab, port, mode) {
  const work = lab.work + '/panel',
    base = 'http://127.0.0.1:' + port
  if (!lab.report.panel) {
    lab.report.panel = []
    await fs.mkdir(work + '/data/dimensions-v2', { recursive: true })
    for (const name of ['accounts', 'servers', 'dimensions-v2']) {
      await fs.cp(
        name === 'dimensions-v2'
          ? process.env.DIMENSIONS_TEST_PANEL || 'dimensions-v2/panel'
          : 'plugins/' + name,
        work + '/plugins/' + name,
        {
          recursive: true,
          filter: (f) => !f.endsWith('test'),
        },
      )
    }
    const { managementKey, controlPort } = JSON.parse(await fs.readFile(lab.work + '/service.json', 'utf8'))
    await fs.writeFile(
      work + '/data/dimensions-v2/gateway.json',
      JSON.stringify({ managementKey, controlPort }),
      {
        mode: 0o600,
      },
    )
  }
  if (lab.lastShutdown) {
    const elapsed = Date.now() - lab.lastShutdown
    if (elapsed < 120000 && process.argv.includes('--long-panel')) await sleep(120000 - elapsed)
    lab.report.panel.at(-1).offlineMs = Date.now() - lab.lastShutdown
  }
  const before = await lab.rpc('status')
  const p = spawn(process.execPath, ['dimensions-v2/lab-host.mjs'], {
    windowsHide: true,
    stdio: 'pipe',
    env: {
      ...process.env,
      TSWEB_PORT: String(port),
      TSWEB_PLUGINS_DIR: work + '/plugins',
      TSWEB_DATA_DIR: work + '/data',
      TSWEB_INCOMING_DIR: work + '/incoming',
    },
  })
  const exited = once(p, 'exit')
  let ready = false,
    diagnostic = ''
  p.stdout.on('data', (d) => {
    if (String(d).includes('http://localhost:' + port)) ready = true
  })
  p.stderr.on('data', (d) => {
    diagnostic += String(d).slice(0, 200)
  })
  try {
    await lab.wait(
      () => {
        if (p.exitCode !== null) throw Error('TSWeb startup failed ' + diagnostic.slice(0, 240))
        return ready
      },
      'TSWeb startup',
      10000,
    )
    const url = base + '/api/dimensions/status'
    // Registry injection may finish after the host announces its HTTP listener.
    // Retry only an unmounted route. Never accept anonymous success.
    const mounting = Date.now()
    await lab.wait(async () => {
      const status = (await fetch(url)).status
      if (status === 404) return false
      assert.equal(status, 401, 'anonymous access')
      return true
    }, 'mount protected dimensions route', 3000)
    const mountMs = Date.now() - mounting
    if (!lab.jwt) {
      const r = await fetch(base + '/api/auth/create-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'lab', password: randomBytes(32).toString('hex') }),
      })
      assert.equal(r.status, 200)
      lab.jwt = (await r.json()).token
    }
    const r = await fetch(url, { headers: { authorization: 'Bearer ' + lab.jwt } })
    assert.equal(r.status, 200)
    const s = await r.json()
    assert.equal(s.pid, before.pid)
    assert.equal(s.epoch, before.epoch)
    assert.deepEqual(s.players, before.players)
    const headers = { authorization: 'Bearer ' + lab.jwt, 'content-type': 'application/json' }
    const options = await fetch(base + '/api/dimensions/options', { headers })
    assert.equal(options.status, 200)
    const settings = await options.json()
    assert.equal(settings.epoch, before.epoch)
    assert.ok(!JSON.stringify(settings).match(/managementKey|bridgeKey|password|token/i))
    const stale = await fetch(base + '/api/dimensions/configure', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        expectedEpoch: before.epoch - 1,
        operationId: randomBytes(16).toString('hex'),
        policy: settings.policy,
      }),
    })
    assert.equal(stale.status, 409)
    lab.report.stalePanelDenied = true
    if (mode === 'kill') p.kill()
    else p.stdin.write('exit\n')
    await lab.wait(() => p.exitCode !== null || p.signalCode, 'TSWeb shutdown', 5000)
    const [code] = await exited
    if (mode !== 'kill') assert.equal(code, 0)
    lab.lastShutdown = Date.now()
    const after = await lab.rpc('status')
    assert.equal(after.pid, before.pid)
    assert.deepEqual(after.players, before.players)
    assert.deepEqual(after.leases, before.leases)
    assert.deepEqual(after.archives, before.archives)
    lab.report.panel.push({
      mode,
      mountMs,
      host: p.pid,
      kernel: s.pid,
      epoch: s.epoch,
      connections: after.connections,
    })
    console.log('TSWeb', mode, p.pid, 'connections', after.connections)
  } finally {
    if (p.exitCode === null && !p.signalCode) p.kill()
    await exited
  }
}
