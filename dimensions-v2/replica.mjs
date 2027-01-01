// Bundled only into the business workers. All observable asynchronous results
// arrive through the same ordered input stream, even after one worker exits.
import { parentPort, workerData } from 'node:worker_threads'
import { hkdfSync } from 'node:crypto'
export { createHmac, createHash, timingSafeEqual } from 'node:crypto'

// Only workers wait. The TCP owner never blocks on a lagging replica.
const credit = workerData.window && new Int32Array(workerData.window)
export function emit(msg, transfer) {
  if (credit) {
    while (Atomics.load(credit, 0) === 0) Atomics.wait(credit, 0, 0)
    Atomics.sub(credit, 0, 1)
  }
  parentPort.postMessage(msg, transfer)
}
let now = workerData.started
const clock = () => now
export { clock as 'Date.now' }
const timers = new Set()
function schedule(fn, ms, repeat, args) {
  ms = Math.max(1, Number(ms) || 1)
  const token = {
    fn,
    ms,
    args,
    repeat,
    at: now + ms,
    unref() {
      return this
    },
  }
  timers.add(token)
  return token
}
export const setTimeout = (fn, ms, ...args) => schedule(fn, ms, false, args)
export const setInterval = (fn, ms, ...args) => schedule(fn, ms, true, args)
export const setImmediate = (fn, ...args) => schedule(fn, 1, false, args)
export const clearTimeout = (t) => timers.delete(t)
export { clearTimeout as clearInterval, clearTimeout as clearImmediate }
export function advance(msg, ticking) {
  now = msg.at
  if (!ticking) return
  for (const t of timers) {
    if (t.at > now) continue
    if (t.repeat) t.at = now + t.ms
    else timers.delete(t)
    t.fn(...t.args)
  }
}

// Each new pair receives a fresh OS-generated secret. Only the two copies
// of one logical operation share an identifier or a ticket nonce.
let serial = 0
export function randomBytes(n) {
  return Buffer.from(hkdfSync('sha256', workerData.seed, 'dimensions-v2', String(++serial), n))
}
export function randomUUID() {
  const b = randomBytes(16)
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  return b.toString('hex').replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-')
}
export { randomUUID as v4 }
export function randomInt(min, max) {
  const range = max - min
  if (!Number.isSafeInteger(range) || range < 1 || range > 2 ** 32) throw RangeError('invalid range')
  let x
  do {
    x = randomBytes(4).readUInt32LE()
  } while (x >= Math.floor(2 ** 32 / range) * range)
  return min + (x % range)
}
let next = 0
const pending = new Map()
export function effect(op, data) {
  const id = ++next
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    emit({ type: 'effect', id, op, data })
  })
}
export function complete(msg) {
  const job = pending.get(msg.id)
  if (!job) throw Error('未知或重复的外部结果')
  pending.delete(msg.id)
  if (msg.error) job.reject(Object.assign(Error(msg.error), { status: msg.status }))
  else job.resolve(msg.value)
}
export default {
  hash: (...args) => effect('hash', args),
  compare: (...args) => effect('compare', args),
}
