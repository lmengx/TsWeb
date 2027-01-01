// Standalone process. Neither management clients nor versioned workers own TCP handles.
import net from 'node:net'
import { createWriteStream } from 'node:fs'
import { probeBridge } from '../plugins/dimensions/probe.js'
import { privateIp } from './panel/world.js'
import {
  installedBindings,
  baseEntries,
  checkBindings,
  planBindings,
  configurePeer,
  bridgeCall,
  same,
} from './bindings.mjs'
import { maintenanceActive } from '../plugins/dimensions/maintenance.js'
import { monitorEventLoopDelay } from 'node:perf_hooks'
const latency = monitorEventLoopDelay({ resolution: 10 })
latency.enable()
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs/promises'
import { pair, initialize } from './pair.mjs'
import { executor, loadBans } from './effects.mjs'
import { once } from 'node:events'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { rollout } from './rollout.mjs'
import { TransferGate } from './transfer-gate.mjs'

const home = path.dirname(fileURLToPath(import.meta.url))
const settings = await fs
  .readFile(path.join(home, 'service.json'), 'utf8')
  .then(JSON.parse)
  .catch(() => {
    throw Error('无法读取本机服务配置')
  })
const { config, backends, managementKey, controlPort, callbackHost } = settings
const stateFile = path.join(home, 'active.json')
const pointer = await fs
  .readFile(stateFile, 'utf8')
  .then(JSON.parse)
  .catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
const retired = pointer?.retired ?? []
const initial = installedBindings(config, backends, pointer)
for (const row of initial)
  if (!row.target.enabled && !retired.some((r) => same(r.target, row.target)))
    retired.push({ ...row, pending: true })
const targets = new Map()
const validVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[\w-]+)?$/.test(v)
const validPort = (v) => Number.isInteger(v) && v > 0 && v <= 65535
const validKey = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
if (
  !validKey(managementKey) ||
  !validPort(controlPort) ||
  !config.identity ||
  (callbackHost !== undefined && !privateIp(callbackHost))
)
  throw Error('无效的独立服务配置')
function installBindings(entries, settings) {
  for (const k of ['listenHost', 'listenPort', 'enabled', 'identity', 'centerBaseUrl', 'connectTimeoutMs'])
    if (settings && k in settings) config[k] = settings[k]
  targets.clear()
  for (const id of Object.keys(backends)) delete backends[id]
  config.targets = entries.map(({ target, backend }) => {
    targets.set(target.id, target)
    backends[target.serverId] = backend
    return target
  })
}
checkBindings(initial, pointer?.policy?.advanced?.settings ?? config, controlPort, managementKey)
installBindings(initial, pointer?.policy?.advanced?.settings)
const fail = (message, status = 409) => Object.assign(Error(message), { status })
const nodes = rollout(home, backends)
const sockets = new Map()
const transfers = new TransferGate()
const arrivals = new Set()
const players = new Set()
const maxPlayers = config.maxPlayers ?? 0
if (!Number.isSafeInteger(maxPlayers) || maxPlayers < 0) throw Error('无效的玩家上限')
const admitting = new Map()
function admitted(id) {
  if (!admitting.has(id)) return
  clearTimeout(admitting.get(id))
  admitting.delete(id)
  pumpArrivals()
}
function pumpArrivals() {
  if (updating || stopping) return
  if (task?.stage === 'recovery') {
    for (const socket of arrivals) socket.destroy()
    arrivals.clear()
    return
  }
  while (admitting.size < admissionLimit() && arrivals.size) {
    const socket = arrivals.values().next().value
    arrivals.delete(socket)
    if (!socket.destroyed) accept(socket)
  }
}
let savedPolicy = null
function move(data) {
  if (task?.stage === 'recovery') return Promise.reject(fail('请先恢复子服版本'))
  transfers.limit = admissionLimit()
  return transfers.submit(data, () => active.rpc('switch', data, 75000))
}
const startedAt = Date.now()
let entryReady = false,
  gateChanges = false
const pauseFile = path.join(home, 'entry.paused')
let paused = false,
  ready = false,
  changingListener = false
async function setListener(enabled, expectedEpoch) {
  if (expectedEpoch !== epoch || stopping || updating || changingListener || task?.stage === 'recovery')
    throw fail('入口状态已变化或服务忙，请刷新')
  if (enabled === !paused) return
  if (enabled && (!config.enabled || !entryReady)) throw fail('暂无就绪的默认世界，请先恢复子服或配置入口')
  if (!enabled && (players.size || sockets.size || transfers.running || arrivals.size))
    throw fail('请先等待所有玩家离开和交档完成')
  changingListener = true
  try {
    if (enabled) {
      game.listen(config.listenPort, config.listenHost)
      await once(game, 'listening')
      try {
        await fs.unlink(pauseFile)
      } catch (e) {
        game.close()
        throw e
      }
      paused = false
    } else {
      await fs.writeFile(pauseFile, 'paused', { flag: 'wx', mode: 0o600, flush: true })
      paused = true
      if (game.listening) await new Promise((resolve) => game.close(resolve))
    }
    log({ type: enabled ? 'entry.started' : 'entry.paused' })
  } finally {
    changingListener = false
  }
}
let active,
  seq = 0,
  epoch = 0,
  held = null,
  updating = false,
  stopping = false,
  task = null
const visibleConsole = process.platform === 'win32' && process.env.TSWEB_DIMENSIONS_CONSOLE === '1'
const consoleOut = visibleConsole ? createWriteStream('CONOUT$').on('error', () => {}) : null
const events = [],
  logs = []
let eventId = 0
function audit(event) {
  events.push({ time: Date.now(), event })
  log(event)
  if (events.length > 64) events.shift()
}
function log(event) {
  if (consoleOut && !consoleOut.destroyed)
    consoleOut.write(
      new Date().toISOString() + ' ' + (typeof event === 'string' ? event : (event?.type ?? 'event')) + '\n',
    )
  logs.push({ id: ++eventId, time: Date.now(), event })
  if (logs.length > 400) logs.shift()
}
function dispatch(msg) {
  if (held) {
    held.push(msg)
    return
  }
  active.worker.send({ ...msg, type: 'input', seq: ++seq })
}
function flow(s) {
  if (held || s.paused || s.inflight >= 512 * 1024) s.socket.pause()
  else s.socket.resume()
}
function track(id, socket, backend = false) {
  const s = { socket, inflight: 0, paused: false }
  sockets.set(id, s)
  socket.setNoDelay(true)
  socket.setTimeout(120000)
  // Join broadcasts arrive as thousands of small server-side writes.
  // Coalesce adjacent bytes on that same TCP stream before fan-out.
  // Never delay player input, or allow close/error to overtake data.
  let chunks = [],
    bytes = 0,
    timer
  function drain() {
    if (!bytes) return
    clearTimeout(timer)
    const arg = Buffer.allocUnsafeSlow(bytes)
    let offset = 0
    for (const chunk of chunks) {
      arg.set(chunk, offset)
      offset += chunk.length
    }
    chunks = []
    bytes = 0
    dispatch({ id, event: 'data', arg })
  }
  s.drain = drain
  socket.on('data', (arg) => {
    s.inflight += arg.length
    if (!backend) dispatch({ id, event: 'data', arg })
    else {
      if (!bytes) timer = setTimeout(drain, sockets.size >= 90 ? 10 : 2)
      chunks.push(arg)
      bytes += arg.length
      if (bytes >= 65536) drain()
    }
    if (s.inflight >= 512 * 1024) flow(s)
  })
  socket.on('timeout', () => {
    drain()
    dispatch({ id, event: 'timeout' })
  })
  socket.on('error', (e) => {
    drain()
    dispatch({ id, event: 'error', arg: new Error(e.code) })
  })
  socket.on('close', () => {
    drain()
    sockets.delete(id)
    dispatch({ id, event: 'close' })
  })
  flow(s)
}
function io({ id, op, arg }) {
  if (op === 'connect') {
    if (sockets.has(id) || !config.targets.some((t) => t.host === arg.host && t.port === arg.port))
      throw Error('子服连接不在配置范围内')
    const socket = new net.Socket()
    track(id, socket, true)
    socket.connect(arg.port, arg.host, () => dispatch({ id, event: 'connect' }))
    return
  }
  const s = sockets.get(id)
  if (!s) return
  const socket = s.socket
  if (op === 'write') {
    if (socket.writableLength + arg.length > 8 * 1024 * 1024) socket.destroy()
    else if (socket.writable) socket.write(arg)
  } else if (op === 'pause' || op === 'resume') {
    s.paused = op === 'pause'
    flow(s)
  } else if (op === 'end') socket.end()
  else if (op === 'destroy') socket.destroy()
}
let effects,
  failovers = 0,
  repairs = 0,
  repairTimer
function scheduleRepair() {
  if (repairTimer) return
  repairTimer = setTimeout(async () => {
    repairTimer = null
    if (stopping || active.worker.count !== 1) return
    if (updating || task?.stage === 'recovery') return scheduleRepair()
    try {
      await reload(active.version, undefined, lastDecision, true)
      repairs++
    } catch {
      console.warn('补充备用实例暂缓，仍由存活实例服务')
    }
    if (active.worker.count === 1) scheduleRepair()
  }, 500)
  repairTimer.unref()
}
// An inherited IPC pipe exists only for the local integration harness.
// No HTTP endpoint, packet or player command can inject a fault.
let fault
if (process.send && process.env.DIMENSIONS_FAULT_LAB === '1') {
  process.on('message', (msg) => {
    if (msg.type === 'arm' && !fault && active?.worker.count === 2) {
      fault = msg.op
      process.send({ type: 'armed', op: fault })
      if (fault === 'now') trigger('now')
    }
  })
  process.channel.unref()
}
function trigger(op) {
  if (!fault || op !== fault) return
  fault = undefined
  active.worker.eject().catch(() => {})
}
function fatal() {
  console.error('维度业务退出，禁止重放未确认的操作')
  process.exit(1)
}
async function launch(version, cold = false, policy = savedPolicy, plan) {
  if (!validVersion(version)) throw fail('版本号无效', 400)
  const dir = path.join(home, 'releases', version)
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'release.json'), 'utf8'))
  const bytes = await fs.readFile(path.join(dir, 'business.mjs'))
  if (
    manifest.version !== version ||
    manifest.api !== 2 ||
    manifest.schema !== 1 ||
    createHash('sha256').update(bytes).digest('hex') !== manifest.sha256
  )
    throw fail('版本校验失败')
  const file = path.join(dir, 'business.mjs')
  const data = {
    config: plan ? { ...config, targets: plan.entries.map((r) => r.target) } : config,
    backends: Object.fromEntries(
      (plan?.entries ?? baseEntries(config, backends)).map(({ target }) => [target.serverId, true]),
    ),
    home: path.join(home, 'data'),
    initialBans: await loadBans(path.join(home, 'data')),
    policy,
  }
  if (cold) {
    await initialize(file, data)
    effects = executor(data.home, backends)
    data.initial = effects.read()
  }
  const agent = { version, dead: false, pending: new Map() }
  const helloPromise = Promise.withResolvers()
  function lost(reason) {
    if (agent.dead) return
    console.error('replica lost', reason)
    agent.dead = true
    const error = fail(reason, 503)
    helloPromise.reject(error)
    for (const p of agent.pending.values()) p.reject(error)
    agent.pending.clear()
    if (active === agent && !stopping) fatal()
  }
  const worker = (agent.worker = pair(
    file,
    data,
    receive,
    (remaining) => {
      if (!remaining) return lost('业务线程全部退出')
      if (active === agent && !stopping) {
        failovers++
        scheduleRepair()
      }
    },
    lost,
  ))
  function receive(msg) {
    if (msg.type === 'ready') {
      helloPromise.resolve(msg)
      return
    }
    if (agent.dead) return
    if (msg.type === 'reply') {
      const p = agent.pending.get(msg.id)
      if (!p) return
      agent.pending.delete(msg.id)
      if (msg.error) p.reject(fail(msg.error, msg.status))
      else p.resolve(msg.value)
    }
    if (agent !== active) return
    if (msg.type === 'effect') {
      const code = msg.op === 'bridge' ? msg.data.route : msg.op
      const promise = effects.execute(msg)
      trigger(code)
      promise.then(
        (value) => worker.send({ type: 'effectResult', id: msg.id, value }),
        (e) => {
          console.warn('operation failed', code, msg.data?.id ?? '', e.status ?? e.name)
          worker.send({ type: 'effectResult', id: msg.id, error: e.message, status: e.status ?? 503 })
        },
      )
      return
    }
    if (msg.type === 'io' && msg.op === 'write') trigger('writeSocket')
    if (msg.type === 'admitted') admitted(msg.id)
    if (msg.type === 'left') transfers.cancel(msg.sessionId)
    if (msg.type === 'intent') {
      move(msg.data).catch(() => active.rpc('notice', msg.data).catch(() => {}))
    }
    if (msg.type === 'io') io(msg)
    if (msg.type === 'log') log(msg.event)
    if (msg.type === 'audit') audit(msg.event)
    if (msg.type === 'consumed') {
      const s = sockets.get(msg.id)
      if (s) {
        s.inflight -= msg.size
        flow(s)
      }
    }
  }
  agent.rpc = (method, data, timeout = 20000) =>
    new Promise((resolve, reject) => {
      if (agent.dead) return reject(fail('业务不可用', 503))
      const id = randomUUID()
      const timer = setTimeout(() => {
        agent.pending.delete(id)
        reject(fail('业务超时', 504))
      }, timeout)
      agent.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      worker.send({ id, method, data })
    })
  try {
    const deadline = setTimeout(() => helloPromise.reject(Error('启动超时')), 12000)
    const hello = await helloPromise.promise.finally(() => clearTimeout(deadline))
    if (worker.count !== 2) throw fail('候选业务缺少副本')
    if (hello.type !== 'ready' || hello.version !== version || hello.schema !== 1 || hello.barrier !== 1)
      throw fail('新业务不兼容')
    agent.policy = hello.policy
    return agent
  } catch (e) {
    await worker.terminate()
    throw e
  }
}
async function stagePointer(
  version,
  policy = savedPolicy,
  decision = lastDecision,
  plan,
  generation = epoch + 1,
) {
  const file = stateFile + '.' + randomUUID() + '.tmp'
  const handle = await fs.open(file, 'wx', 0o600)
  try {
    await handle.writeFile(
      JSON.stringify({
        version,
        epoch: generation,
        policy,
        decision,
        bindings: plan?.entries ?? baseEntries(config, backends),
        retired: plan?.retired ?? retired,
      }),
    )
    await handle.sync()
  } finally {
    await handle.close()
  }
  return file
}
function freeze() {
  for (const s of sockets.values()) s.drain()
  held = []
  for (const s of sockets.values()) flow(s)
}
function resume() {
  const messages = held
  held = null
  for (const msg of messages) dispatch(msg)
  for (const s of sockets.values()) flow(s)
}
let lastDecision = null,
  publication = null
function publish(
  { version, operationId = randomUUID(), expectedEpoch, policy, probePassword } = {},
  addition,
) {
  if (typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(operationId))
    throw fail('操作编号无效', 400)
  const signature = createHash('sha256')
    .update(JSON.stringify([version, expectedEpoch, policy, addition?.target?.id]))
    .digest('hex')
  for (const seen of [publication, lastDecision]) {
    if (seen?.id !== operationId) continue
    if (seen.signature !== signature) throw fail('同一操作编号的参数已变化')
    return seen.promise ?? { ...seen, repeated: true }
  }
  if (expectedEpoch !== undefined && expectedEpoch !== epoch) throw fail('服务已变更，请刷新后再操作')
  if (policy !== undefined && (!policy || typeof policy !== 'object' || expectedEpoch !== epoch))
    throw fail('配置需要当前服务代次')
  if (changingListener || stopping || updating || task?.stage === 'recovery')
    throw fail('已有更新、待恢复或停机任务')
  if (version === active.version && !policy) return { version, epoch }
  const decision = { id: operationId, signature, version, epoch: epoch + 1 }
  publication = { ...decision, promise: reload(version, policy, decision, false, addition, probePassword) }
  return publication.promise
}
async function reload(version, policy, decision, repair = false, addition, probePassword) {
  updating = true
  transfers.close()
  const old = active
  let candidate,
    pointerFile,
    frozen = false
  const bridgeChange = version !== old.version
  task = {
    id: decision?.id ?? randomUUID(),
    version,
    stage: 'prepare',
    from: old.version,
    startedAt: Date.now(),
    kind: repair ? 'repair' : policy ? 'config' : 'reload',
    initialTransfers: transfers.running,
    waitCount: 0,
  }
  try {
    if (reconciling) await reconciling.catch(() => {})
    const initial = await old.rpc('barrier', { closed: true })
    task.initialWaiting = initial.waiting.length
    if (addition) {
      const { target: t, backend: b } = addition
      if (
        !policy?.advanced ||
        bridgeChange ||
        !validKey(t.bridgeKey) ||
        !t.serverId ||
        ((!validKey(b.token) || !b.managed) &&
          !retired.some(
            (r) =>
              !r.pending &&
              same(r.target, t) &&
              isDeepStrictEqual(r.backend, b) &&
              r.target.bridgeKey === t.bridgeKey,
          ))
      )
        throw fail('子服配对信息无效')
      const [peer] = await rollout(home, { [t.serverId]: b }).status()
      if (peer.active !== version || peer.candidate || peer.unconfirmed !== 0)
        throw fail('新增子服尚未完成版本及存档检查')
      policy = await old.rpc('policyForNode', { target: t, policy })
    } else if (policy) policy = await old.rpc('policy', policy)
    const plan =
      policy?.advanced && !bridgeChange && !repair ? await prepareBindings(old, policy, addition) : undefined
    candidate = await launch(version, false, policy ?? savedPolicy, plan)
    if (bridgeChange) {
      const peers = await nodes.status()
      if (peers.some((p) => p.active !== old.version || p.candidate))
        throw fail('请等待全部子服恢复一致版本再热更')
      await nodes.prepare(task)
    }
    if (plan) await verifyBindings(plan, policy.advanced.settings, probePassword)
    // Flush the immutable decision before pausing TCP. Only the atomic rename commits it.
    if (!repair) pointerFile = await stagePointer(version, policy ?? savedPolicy, decision, plan)
    if (policy?.advanced && !bridgeChange && !repair) {
      // A virtual resident cannot be serialized to a fresh worker, and
      // waiting for them to leave before ending maintenance is circular.
      // The candidate above has already loaded and validated all terrain.
      // Keep the same pair and commit the config decision before applying it.
      if (transfers.running) throw fail('切服尚未完成，请稍后重试')
      const sessions = await old.rpc('sessions')
      const next = policy.advanced.settings.targets
      for (const session of sessions) {
        if (session.targetId && !next.some((t) => t.id === session.targetId && t.enabled))
          throw fail('请先转移停用节点的玩家')
      }
      await assertQuiet(old, plan)
      await fs.rename(pointerFile, stateFile)
      pointerFile = undefined
      savedPolicy = policy
      lastDecision = decision
      epoch++
      retired.splice(0, retired.length, ...plan.retired)
      installBindings(plan.entries, policy.advanced.settings)
      for (const id of bridgeHealth.keys())
        if (!targets.has(id) || plan.changed.some((x) => x.entry.target.id === id)) bridgeHealth.delete(id)
      for (const c of plan.changed) if (c.adding) registrationIssues.delete(c.entry.target.id)
      for (const id of registrationIssues.keys())
        if (!targets.has(id) && !retired.some((x) => x.pending && x.target.id === id))
          registrationIssues.delete(id)
      old.policy = await old.rpc('applyBindings', { targets: config.targets, policy }).catch(fatal)
      if (!config.enabled && game.listening) game.close()
      entryReady = hasEntry()
      task.stage = 'complete'
      log({ type: 'config.saved', epoch })
      return { version, epoch, ...task }
    }
    task.stage = 'drain'
    const deadline = Date.now() + Math.max(25000, old.policy.connectTimeoutMs + 8000)
    async function ready() {
      while (Date.now() < deadline) {
        const p = await old.rpc('progress', null, 3000)
        task.waitCount = p.waiting.length
        task.writes = p.jobs + p.dirty
        if (!p.busy && !task.writes && !p.waiting.length && !transfers.running) return
        await wait(40)
      }
      throw fail('等待切服、登录或存档超时，保留当前业务')
    }
    // Keep the original Core and the original writer together until the
    // source flush, destination ticket and spawn acknowledgements have settled.
    await ready()
    if (bridgeChange) {
      task.stage = 'bridges'
      await nodes.activate(version)
    }
    task.stage = 'drain'
    let snapshot, started
    while (!snapshot) {
      await ready()
      started = performance.now()
      freeze()
      try {
        snapshot = await old.rpc('freeze', null, 1500)
        frozen = true
      } catch (e) {
        if (e.status !== 409) {
          await old.rpc('activate')
          throw e
        }
        resume()
        await wait(60)
      }
    }
    task.freezeMs = Math.round(performance.now() - started)
    task.stage = 'transfer'
    const next = await candidate.rpc('restore', { bytes: snapshot.bytes, sequence: snapshot.sequence }, 1500)
    for (const key of ['players', 'leases', 'logins', 'sequence', 'revision', 'archives', 'archiveDigest']) {
      if (!isDeepStrictEqual(snapshot[key], next[key])) throw fail('交接状态不一致 ' + key)
    }
    if (
      next.sequence !== seq ||
      held.length ||
      next.players.some((p) => !sockets.has(p.front) || !sockets.has(p.back))
    )
      throw fail('交接期间连接发生变化')
    effects.verify(next.revision)
    task.restoreMs = Math.round(performance.now() - started) - task.freezeMs
    if (candidate.dead || candidate.worker.count !== 2) throw fail('候选版本已退出')
    if (!repair) {
      await fs.rename(pointerFile, stateFile)
      pointerFile = undefined
    }
    savedPolicy = policy ?? savedPolicy
    lastDecision = decision
    active = candidate
    candidate = null
    if (!repair) epoch++
    if (active.dead) fatal()
    if (active.worker.count === 1) scheduleRepair()
    await active.rpc('activate').catch(fatal)
    resume()
    task.pauseMs = Math.round(performance.now() - started)
    task.players = next.players.length
    task.stage = 'retiring'
    await old.worker.terminate()
    task.stage = 'complete'
    if (bridgeChange)
      await nodes.finish().catch(() => {
        task.stage = 'recovery'
      })
    task.queued = transfers.queued
    task.elapsedMs = Date.now() - task.startedAt
    return { version, epoch, ...task }
  } catch (e) {
    task.stage = 'aborted'
    if (frozen && active === old) await old.rpc('activate').catch(fatal)
    if (held) resume()
    await nodes.recover(active.version).catch(() => {
      task.stage = 'recovery'
    })
    throw e
  } finally {
    if (held) resume()
    if (pointerFile) await fs.rm(pointerFile, { force: true }).catch(() => {})
    if (candidate) await candidate.worker.terminate()
    if (active === old) await old.rpc('barrier', { closed: false }).catch(fatal)
    if (task.stage === 'recovery') transfers.rejectAll('桥接版本待恢复，请稍后重新切服')
    task.queued = transfers.open()
    task.elapsedMs = Date.now() - task.startedAt
    gateChanges = false
    updating = false
    if (task.stage === 'complete' || retired.some((r) => r.pending)) setImmediate(refreshBindings)
    pumpArrivals()
  }
}
function authorized(req, key) {
  const actual = Buffer.from(req.headers.authorization ?? ''),
    expected = Buffer.from('Bearer ' + key)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
let registrationIssues = new Map(),
  reconciling
const bridgeHealth = new Map()
const hasEntry = () =>
  config.enabled &&
  config.targets.some(
    (t) =>
      t.enabled &&
      active.policy.targets.some((r) => r.id === t.id && r.entry) &&
      (bridgeHealth.get(t.id)?.ready || maintenanceActive(t)),
  )
async function assertQuiet(old, plan) {
  const s = await old.rpc('status')
  if (s.automationBusy) throw fail('自动化正在操作共享存档，请等待维护完成')
  if (
    plan.quiet &&
    (players.size || s.logins || s.pendingDepartures || s.dirty || s.jobs || s.players.length)
  )
    throw fail('角色来源或绑定正在变更，请先等待玩家退出及存档完成')
}
async function prepareBindings(old, policy, addition) {
  const after = policy.advanced.settings
  const before = await old.rpc('configuration', { revision: epoch })
  const plan = planBindings(baseEntries(config, backends), retired, before, after, addition)
  checkBindings(plan.entries, after, controlPort, managementKey)
  const moved = after.listenPort !== before.listenPort || after.listenHost !== before.listenHost
  if (moved && !paused && game.listening) throw fail('请先暂停游戏入口再修改监听地址')
  plan.quiet =
    moved ||
    (!after.enabled && before.enabled) ||
    after.identity.enabled !== before.identity.enabled ||
    plan.changed.some((c) => c.ownership || c.address) ||
    plan.detached.some((x) => x.target.enabled)
  gateChanges = plan.quiet
  await assertQuiet(old, plan)
  if (moved) {
    const test = net.createServer()
    try {
      test.listen(after.listenPort, after.listenHost)
      await once(test, 'listening')
    } catch {
      throw fail('新入口地址无法监听')
    } finally {
      if (test.listening) await new Promise((r) => test.close(r))
    }
  }
  await Promise.all(
    plan.changed.map(async ({ entry, ownership, address, adding }) => {
      const t = entry.target
      if (!adding && registrationIssues.has(t.id)) throw fail('请先恢复登记子服或移除此绑定')
      const [release] = await rollout(home, { [t.serverId]: entry.backend }).status()
      if (release.active !== old.version || release.candidate || release.unconfirmed)
        throw fail('子服尚未就绪或存在待确认角色')
      if (ownership || address || adding) {
        const status = await bridgeCall(entry, 'status')
        if (status.online !== 0 || status.protocol !== 1) throw fail('受影响的子服仍有玩家或无法核对人数')
      }
      const check = await configurePeer(entry, after, controlPort, { dryRun: true })
      if (t.sscMode === 'auto') t.sscMode = check.storage
    }),
  )
  await Promise.all(
    plan.detached.map(async (entry) => {
      if (registrationIssues.get(entry.target.id)?.reason === 'missing') return
      try {
        await configurePeer(entry, before, controlPort, { revoke: true, dryRun: true })
      } catch (e) {
        // An unreachable node will be retried. A busy node explicitly
        // refusing to release an active character must never be detached.
        if (e.status || !(e instanceof TypeError || e.name === 'TimeoutError')) throw e
      }
    }),
  )
  return plan
}
async function verifyBindings(plan, after, password) {
  const verify = plan.changed.filter((x) => x.adding || x.address || x.restoring)
  const restore = verify.filter((x) => x.restoring)
  if (restore.length) {
    // Persist the undo before waking a retired bridge. If the probe, commit or
    // supervisor fails, the old snapshot still requires a successful revoke.
    for (const { entry } of restore) {
      let prev = retired.find((r) => same(r.target, entry.target))
      if (!prev) {
        prev = { ...entry }
        retired.push(prev)
      }
      prev.pending = true
    }
    const marker = await stagePointer(active.version, savedPolicy, lastDecision, undefined, epoch)
    await fs.rename(marker, stateFile)
  }
  for (const { entry, restoring } of verify) {
    const t = entry.target
    const info = await bridgeCall(entry, 'status')
    if (info.gameVersion !== 'Terraria326' || info.online !== 0)
      throw fail('请核对目标子服协议版本及在线人数')
    if (restoring) await configurePeer(entry, after, controlPort)
    await probeBridge(t, t.bridgeKey, { version: info.gameVersion, password: password || '' })
  }
}
async function syncRetired(settings) {
  const cleared = []
  await Promise.all(
    retired
      .filter((r) => r.pending)
      .map(async (entry) => {
        if (registrationIssues.has(entry.target.id) && !targets.has(entry.target.id)) return
        try {
          await configurePeer(entry, settings, controlPort, { revoke: true })
          cleared.push(entry)
        } catch {
          log({ type: 'bridge.revokeDeferred', targetId: entry.target.id })
        }
      }),
  )
  if (!cleared.length) return
  for (const r of cleared) r.pending = false
  try {
    const file = await stagePointer(active.version, savedPolicy, lastDecision, undefined, epoch)
    await fs.rename(file, stateFile)
    for (const r of cleared) log({ type: 'bridge.revoked', targetId: r.target.id })
  } catch (e) {
    for (const r of cleared) r.pending = true
    throw e
  }
}
function reconcile() {
  if (reconciling) return reconciling
  if (!active || updating || stopping) throw fail('更新或停机期间无法同步')
  const current = active
  reconciling = (async () => {
    const revision = epoch
    const settings = await current.rpc('configuration', { revision })
    await syncRetired(settings)
    const peers = await nodes.inspect()
    const peerMap = new Map(Object.keys(backends).map((id, i) => [id, peers[i]]))
    const blockedGroups = new Set()
    for (const t of config.targets) {
      if (t.archiveGroupId && peerMap.get(t.serverId)?.unconfirmed > 0 && !bridgeHealth.get(t.id)?.ready)
        blockedGroups.add(t.archiveGroupId)
    }
    const rows = await Promise.all(
      config.targets.map(async (t) => {
        const row = { id: t.id, ready: false, checkedAt: Date.now() }
        if (!t.enabled) return { ...row, disabled: true }
        const issue = registrationIssues.get(t.id)
        if (issue) return { ...row, error: issue.message }
        const peer = peerMap.get(t.serverId)
        if (peer?.active !== current.version || peer.candidate)
          return { ...row, error: '桥接未连接或版本不符' }
        if ((peer.unconfirmed !== 0 && !bridgeHealth.get(t.id)?.ready) || blockedGroups.has(t.archiveGroupId))
          return { ...row, error: '存在待确认角色，请先完成存档核对' }
        try {
          const response = await configurePeer(
            { target: t, backend: backends[t.serverId] },
            settings,
            controlPort,
          )
          return {
            ...row,
            ready: true,
            repaired: !!response.repaired,
            centerSync: response.centerSync,
            managed: response.managed,
            storage: response.storage,
          }
        } catch (e) {
          return {
            ...row,
            error: e.status === 409 ? '子服拒绝本次对接，请核对身份、存档或在线状态' : '子服同步未完成',
          }
        }
      }),
    )
    if (current !== active || revision !== epoch || updating || stopping) throw fail('同步期间配置已变化')
    for (const row of rows) {
      if (row.repaired || bridgeHealth.get(row.id)?.ready !== row.ready)
        log({ type: row.ready ? 'bridge.synced' : 'bridge.unavailable', targetId: row.id })
      bridgeHealth.set(row.id, row)
      targets.get(row.id).backendReady = row.ready
    }
    await current.rpc('health', rows)
    entryReady = hasEntry()
    if (entryReady && !paused && !changingListener && !game.listening && !updating && !stopping) {
      game.listen(config.listenPort, config.listenHost)
      await once(game, 'listening')
    }
    return rows
  })().finally(() => {
    reconciling = null
  })
  return reconciling
}
async function control(req, res) {
  const reply = (status, result) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(result))
  }
  try {
    const target = req.url.startsWith('/tsweb/dimensions/')
      ? targets.get(decodeURIComponent(req.url.slice('/tsweb/dimensions/'.length)))
      : null
    if (
      req.method !== 'POST' ||
      (!target && req.url !== '/control') ||
      !authorized(req, target?.bridgeKey ?? managementKey)
    )
      return reply(403, { error: '拒绝访问' })
    let length = 0
    const parts = []
    for await (const part of req) {
      if ((length += part.length) > (target ? 1048576 : 32 * 1048576)) throw fail('请求过大', 413)
      parts.push(part)
    }
    const body = JSON.parse(Buffer.concat(parts).toString())
    // Cold boot publishes the worker before activation and pointer persistence.
    // A deliberately paused entry keeps the local management service and bridge callbacks.
    if (!active || !ready || stopping) throw fail('服务尚未就绪', 503)
    if (target) {
      if (!target.enabled || gateChanges || targets.get(target.id) !== target || !config.identity.enabled)
        throw fail('子服配对未启用')
      while (held) await wait(5)
      return reply(200, await active.rpc('machine', { target: target.id, body }))
    }
    const { method, data } = body
    if (method === 'recover') {
      if (updating || task?.stage !== 'recovery' || data?.expectedEpoch !== epoch)
        throw fail('没有匹配的待恢复任务')
      updating = true
      transfers.close()
      try {
        await nodes.recover(active.version)
        const peers = await nodes.status()
        if (peers.some((p) => p.active !== active.version || p.candidate)) throw fail('子服状态仍需核对')
        task.stage = task.version === active.version ? 'complete' : 'aborted'
        return reply(200, { stage: task.stage, epoch, version: active.version })
      } finally {
        updating = false
        transfers.open()
        pumpArrivals()
      }
    }
    if (method === 'attachNode') {
      if (!data?.addition || !data.policy?.advanced) throw fail('缺少扩容信息')
      return reply(200, await publish({ ...data, version: active.version }, data.addition))
    }
    if (method === 'registeredNodes')
      return reply(
        200,
        [...baseEntries(config, backends), ...retired.filter((r) => r.pending && !targets.has(r.target.id))]
          .filter(({ backend: b }) => b.managed)
          .map(({ target: t, backend: b }) => ({ id: t.id, serverId: t.serverId, endpoint: b.endpoint })),
      )
    if (method === 'reconcile') {
      if (Array.isArray(data?.issues)) {
        if (reconciling) await reconciling
        registrationIssues = new Map(data.issues.map((r) => [r.id, r]))
      }
      return reply(200, await reconcile())
    }
    if (method === 'reload') return reply(200, await publish({ ...data, policy: undefined }))
    if (method === 'configure')
      return reply(200, await publish({ ...data, version: active.version, policy: data?.policy ?? null }))
    if (method === 'bridges')
      return reply(
        200,
        (await nodes.inspect()).map((p, i) => ({ ...p, serverId: Object.keys(backends)[i] })),
      )
    if (method === 'options') {
      const releases = (await fs.readdir(path.join(home, 'releases'), { withFileTypes: true }))
        .filter((f) => f.isDirectory() && validVersion(f.name))
        .map((f) => f.name)
      return reply(200, {
        epoch,
        version: active.version,
        releases,
        policy: active.policy,
        targets: active.policy.targets
          .map(({ id }) => {
            const fixed = targets.get(id)
            const saved = savedPolicy?.advanced?.settings.targets.find((t) => t.id === id)
            return {
              ...fixed,
              command: saved?.command ?? fixed.command,
              enabled: saved?.enabled ?? fixed.enabled,
            }
          })
          .map(({ id, serverId, command, sscMode, archiveGroupId, enabled }) => ({
            id,
            serverId,
            command,
            sscMode,
            archiveGroupId,
            enabled,
          })),
      })
    }
    if (method === 'switch') return reply(200, await move(data))
    while (held) await wait(5)
    if (method === 'status')
      return reply(200, {
        ...(await active.rpc('status')),
        pid: process.pid,
        startedAt,
        uptimeMs: Date.now() - startedAt,
        rss: process.memoryUsage().rss,
        lastHeartbeat: Date.now(),
        entryReady,
        listening: game.listening,
        enabled: config.enabled,
        console: { visible: visibleConsole },
        pendingRevocations: retired.filter((r) => r.pending).length,
        replicas: active.worker.count,
        maxPlayers,
        bridgeHealth: [...bridgeHealth.values()],
        replicaPeak: active.worker.peak,
        loopP99Ms: Math.round(latency.percentile(99) / 1e6),
        loopMaxMs: Math.round(latency.max / 1e6),
        pendingBytes: [...sockets.values()].reduce((n, s) => n + s.inflight, 0),
        workerId: active.worker.leader,
        failovers,
        repairs,
        epoch,
        task,
        queued: transfers.queued,
        running: transfers.running,
        updating,
        events,
        connections: sockets.size,
        targetIssues: [...registrationIssues.values()],
        paused,
        connectedPlayers: players.size,
        waitingConnections: arrivals.size,
      })
    if (method === 'listener') {
      if (typeof data?.enabled !== 'boolean') throw fail('缺少入口状态')
      await setListener(data.enabled, data.expectedEpoch)
      return reply(200, { paused })
    }
    if (method === 'stop') {
      if (changingListener || updating || sockets.size || transfers.running || arrivals.size)
        throw fail('仍有连接或更新任务')
      stopping = true
      try {
        await active.rpc('stop')
      } catch (e) {
        stopping = false
        throw e
      }
      effects.close()
      if (game.listening) game.close()
      api.close()
      callback?.close()
      reply(200, { stopped: true })
      await active.worker.terminate()
      return
    }
    if (method === 'logs') return reply(200, logs)
    if (method === 'configuration') {
      const revision = epoch
      return reply(200, { config: await active.rpc('configuration', { revision }), targetIssues: [] })
    }
    if (method === 'maintenanceTransfer') {
      if (updating || task?.stage === 'recovery' || data?.expectedEpoch !== epoch)
        throw fail('维护配置已变化，请重新核对')
      return reply(200, await active.rpc(method, data.changes, 75000))
    }
    if (method === 'directory' || method === 'admin') {
      if (updating || gateChanges || task?.stage === 'recovery') throw fail('更新期间请稍后重试', 503)
      return reply(200, await active.rpc(method, data, 60000))
    }
    if (!['sessions', 'kick'].includes(method) || (updating && method !== 'sessions'))
      throw fail('操作不可用', 409)
    reply(200, await active.rpc(method, data))
  } catch (e) {
    reply([400, 403, 404, 409, 413, 503, 504].includes(e.status) ? e.status : 503, {
      error: e.status ? e.message : '请求失败',
    })
  }
}
const api = http.createServer(control)
// Leave game-thread time for the existing players as world join broadcasts
// start to dominate. The original handshake timeout starts after admission.
function admissionLimit() {
  return sockets.size >= 100 ? 2 : sockets.size >= 48 ? 4 : 10
}
function accept(socket) {
  const id = randomUUID()
  admitting.set(
    id,
    setTimeout(() => admitted(id), config.connectTimeoutMs),
  )
  socket.once('close', () => admitted(id))
  track(id, socket)
  dispatch({ id, event: 'accept', arg: socket.remoteAddress })
}
const game = net.createServer({ pauseOnConnect: true }, (socket) => {
  if (paused || gateChanges || changingListener || (maxPlayers && players.size >= maxPlayers)) {
    socket.destroy()
    return
  }
  players.add(socket)
  socket.once('close', () => players.delete(socket))
  if (stopping || task?.stage === 'recovery') {
    socket.destroy()
    return
  }
  if (updating || admitting.size >= admissionLimit()) {
    if (arrivals.size >= 256) return socket.destroy()
    arrivals.add(socket)
    socket.once('error', () => socket.destroy())
    socket.once('close', () => arrivals.delete(socket))
    return
  }
  accept(socket)
})
api.listen(controlPort, '127.0.0.1')
await once(api, 'listening')
let callback
if (callbackHost && callbackHost !== '127.0.0.1') {
  // Never publish the management API on a LAN socket.
  callback = http.createServer((req, res) => {
    const t = targets.get(req.url.slice('/tsweb/dimensions/'.length))
    if (
      !req.url.startsWith('/tsweb/dimensions/') ||
      !t ||
      new URL(backends[t.serverId].endpoint).hostname !== req.socket.remoteAddress
    ) {
      res.writeHead(403)
      res.end()
      return
    }
    return control(req, res)
  })
  callback.listen(controlPort, callbackHost)
  await once(callback, 'listening')
}
epoch = pointer?.epoch ?? 0
if (pointer) await fs.access(path.join(home, 'data', 'center.db'))
savedPolicy = pointer?.policy ?? null
lastDecision = pointer?.decision ?? null
await nodes.recover(pointer?.version ?? settings.version)
// An incomplete version transaction still needs consensus. Ordinary offline
// peers and unresolved saves are isolated per binding below.
active = await launch(pointer?.version ?? settings.version, true)
await active.rpc('activate')
await fs.rename(await stagePointer(active.version), stateFile)
epoch++
paused = await fs.stat(pauseFile).then(
  () => true,
  (e) => {
    if (e.code !== 'ENOENT') throw e
    return false
  },
)
await reconcile()
ready = true
function refreshBindings() {
  if (!updating && !stopping && !held)
    Promise.resolve()
      .then(reconcile)
      .catch(() => log({ type: 'bridge.syncDeferred' }))
}
setInterval(refreshBindings, 30000).unref()
setInterval(() => {
  if (
    config.targets.some((t) => t.enabled && !bridgeHealth.get(t.id)?.ready) ||
    retired.some((x) => x.pending)
  )
    refreshBindings()
}, 5000).unref()
setInterval(() => log({ type: 'heartbeat', players: players.size, entryReady }), 15000).unref()
console.log('Dimensions ready', process.pid, active.version, epoch)
