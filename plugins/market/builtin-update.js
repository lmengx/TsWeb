import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'

const runtimeKey = Symbol.for('tsweb.market.managed-updates.v1')
const conflict = message => Object.assign(new Error(message), { status: 409 })

// Releases 2.3.6 through 2.4.1 left untagged guards on the Express stack.
// Only migrate the exact shipped middleware. Never match by layer name or position.
const legacyGuardHash = 'c1d8f5377de60d4ee3fa53e5c4db34011acb75cd125305fe711c7dfaa8cc589c'
function legacyGuard(layer) {
  if (layer.route || typeof layer.handle !== 'function') return false
  const source = Function.prototype.toString.call(layer.handle).replace(/\r\n/g, '\n')
  return createHash('sha256').update(source).digest('hex') === legacyGuardHash
}
const passThrough = (_req, _res, next) => next()

// Keep the guard on the loader's raw app, outside any replaceable plugin fiber.
// It drains existing API writes before auth replacement and rejects new writes
// until all dependent services have remounted. No host files are patched.
export function ensureUpdateGuard(loader) {
  const app = loader?.app
  if (!app) return null
  // Cordis can return a fresh proxy for both loader and app on each access.
  // The Express stack is shared by all of those proxies and survives hot updates.
  const stack = app.router.stack
  const states = globalThis[runtimeKey] ||= new WeakMap()
  if (states.has(stack)) return states.get(stack)
  const state = { busy: false, blocked: false, requests: new Map(), records: new WeakMap(), wrapped: new WeakSet(), scope: new AsyncLocalStorage() }
  const guard = (req, res, next) => {
    if (req.path !== '/api' && !req.path.startsWith('/api/')) return next()
    if (state.blocked) {
      res.setHeader('Retry-After', '2')
      return res.status(503).json({ error: '核心插件正在安全更新，请稍后重试' })
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      let finish
      const done = new Promise(resolve => { finish = resolve })
      state.requests.set(req, done)
      const record = { pending: 0, ended: false, release() {
        if (!this.ended || this.pending) return
        state.requests.delete(req); state.records.delete(req); finish()
      } }
      state.records.set(req, record)
      const ended = () => {
        res.off('finish', ended); res.off('close', ended)
        record.ended = true
        record.release()
      }
      res.once('finish', ended); res.once('close', ended)
      // A disconnected client does not cancel an async account write. Track
      // handler completion as well as the response before disposing services.
      for (const layer of stack) for (const handler of layer.route?.stack || []) {
        if (state.wrapped.has(handler) || handler.handle.length > 3) continue
        const original = handler.handle
        handler.handle = function (request, response, next) {
          const active = state.records.get(request)
          if (!active) return original.call(this, request, response, next)
          active.pending++
          const settled = () => { active.pending--; active.release() }
          try {
            const result = original.call(this, request, response, next)
            if (result && typeof result.then === 'function') return Promise.resolve(result).finally(settled)
            settled(); return result
          } catch (error) { settled(); throw error }
        }
        state.wrapped.add(handler)
      }
    }
    next()
  }
  const legacy = stack.filter(legacyGuard)
  if (legacy.length) {
    // Keep Express dispatch indices intact for requests already in progress.
    // Their own response callbacks still finish normally.
    legacy[0].handle = guard
    for (const layer of legacy.slice(1)) layer.handle = passThrough
  } else {
    app.use(guard)
    stack.unshift(stack.pop())
  }
  states.set(stack, state)
  return state
}

async function drain(state, request) {
  const pending = [...state.requests].filter(([req]) => req !== request).map(([, done]) => done)
  let timer
  try {
    await Promise.race([Promise.all(pending), new Promise((_, reject) => {
      timer = setTimeout(() => reject(conflict('仍有请求写入数据，核心更新未开始，请稍后重试')), 10000)
    })])
  } finally { clearTimeout(timer) }
}

// Builtin identity protects uninstall; it must not prohibit package updates.
// Use the canonical old host gate only for the duration of its own transaction.
export async function updatePlugin(registry, name, bytes, options = {}) {
  if (name === 'web') throw conflict('宿主前端必须通过前端投放通道更新')
  // The plugin loader versions relative imports. Host lifecycle identity and
  // gates must come from the canonical host modules, without that generation.
  const registryUrl = new URL('../../src/registry.js', import.meta.url)
  const gatesUrl = new URL('../../src/plugin-gates.js', import.meta.url)
  registryUrl.search = gatesUrl.search = ''
  const { registryPlugin } = await import(registryUrl.href)
  const { UPDATABLE_BUILTIN } = await import(gatesUrl.href)
  if (!(UPDATABLE_BUILTIN instanceof Set)) throw new Error('宿主不支持安全插件更新门禁')
  const loader = registry.loader
  const state = ensureUpdateGuard(loader)
  if (!state) return registry.updateFromTgz(name, bytes)
  if (state.busy) throw conflict('另一个插件正在更新，请等待完成后重试')
  // Both auth and servers are registry dependencies. Suspend its owning fiber
  // so service replacement cannot recover an unfinished journal as a crash.
  const ownsRegistry = name === 'accounts' || name === 'servers'
  const fibers = ownsRegistry ? [...(loader.baseCtx.registry.get(registryPlugin)?.fibers || [])] : []
  if (ownsRegistry && fibers.length !== 1) throw new Error('无法确认插件注册表生命周期，核心更新未开始')
  const fiber = fibers[0], parent = fiber?.parent, config = fiber?.config
  const ready = ownsRegistry ? [...loader.loaded.values()].filter(entry => entry.state === 'ready').map(entry => entry.name) : []
  state.busy = true
  const runExclusive = registry.runExclusive
  registry.runExclusive = function (target, operation) {
    if (!state.scope.getStore() && !this._operationScope.getStore()?.active)
      return Promise.reject(conflict('插件更新事务正在执行，请稍后重试'))
    return runExclusive.call(this, target, operation)
  }
  let suspended = false
  const alreadyAllowed = UPDATABLE_BUILTIN.has(name)
  try {
    await Promise.allSettled([...registry._operations.values()])
    if (ownsRegistry) {
      state.blocked = true
      await drain(state, options.request)
      suspended = true
      await fiber.dispose()
    }
    // Scope the old host's mutable capability to this managed transaction only.
    UPDATABLE_BUILTIN.add(name)
    return await state.scope.run(true, () => registry.updateFromTgz(name, bytes))
  } finally {
    if (!alreadyAllowed) UPDATABLE_BUILTIN.delete(name)
    registry.runExclusive = runExclusive
    try {
      if (suspended) {
        const restored = parent.plugin(registryPlugin, config)
        await restored.await()
        await loader.loaded.get('market')?.handle.await()
        for (const dependent of ready) await loader.loaded.get(dependent)?.handle.await()
      }
    } finally { state.blocked = false; state.busy = false }
  }
}

export const updateServers = (registry, bytes) => updatePlugin(registry, 'servers', bytes)
