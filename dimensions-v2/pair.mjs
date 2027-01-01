import { Worker } from 'node:worker_threads'
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { once } from 'node:events'

// Compare each emitted operation in order. Until both copies have produced
// it, it has not happened outside the pair. A surviving copy still owns
// its unmatched suffix and every outstanding callback.
export function pair(file, data, deliver, changed, unsafe) {
  const options = { workerData: { ...data, seed: randomBytes(32), started: Date.now() } }
  const members = new Set()
  let highWater = 0
  function release(member) {
    if (Atomics.add(member.credit, 0, 1) === 0) Atomics.notify(member.credit, 0)
  }
  let closed = false,
    timer,
    stalled
  const pool = {
    get peak() {
      return highWater
    },
    get count() {
      return members.size
    },
    get leader() {
      return members.values().next().value?.worker.threadId
    },
    send(message) {
      const input = { ...message, at: Date.now() }
      for (const member of members) member.worker.postMessage(input)
    },
    async terminate() {
      closed = true
      clearInterval(timer)
      clearTimeout(stalled)
      await Promise.all([...members].map((m) => m.worker.terminate()))
    },
    async eject() {
      if (members.size !== 2) throw Error('无可用备份')
      await members.values().next().value.worker.terminate()
    },
  }
  function drain() {
    const [one, two] = members
    if (!one || closed) return
    let progressed = false
    while (one.queue.length && (!two || two.queue.length)) {
      const a = one.queue.shift()
      const b = two?.queue.shift()
      if (two && !isDeepStrictEqual(a, b)) {
        const differences = Object.keys(a).filter((k) => !isDeepStrictEqual(a[k], b[k]))
        console.error('replica mismatch', a.type, b.type, a.op, b.op, differences, a.id === b.id)
        closed = true
        unsafe('双实例输出不一致 ' + a.type)
        return
      }
      release(one)
      if (two) release(two)
      deliver(a)
      progressed = true
    }
    if (one.queue.length || two?.queue.length) {
      // A busy world may always have outstanding frames. Time only a
      // genuine lack of progress, not the age of a non-empty queue.
      if (stalled && progressed) stalled.refresh()
      if (!stalled) stalled = setTimeout(() => unsafe('双实例未能同步'), 10000)
      if (one.queue.length + two.queue.length > 4096) unsafe('待比对输出达到上限')
    } else {
      clearTimeout(stalled)
      stalled = null
    }
  }
  function join() {
    const window = new SharedArrayBuffer(4)
    const credit = new Int32Array(window)
    credit[0] = 256
    const worker = new Worker(file, { workerData: { ...options.workerData, window } })
    const m = { worker, queue: [], credit }
    members.add(m)
    worker.on('error', (e) => console.error('Worker error', e.name))
    worker.on('exit', () => {
      members.delete(m)
      if (closed) return
      changed(members.size)
      drain()
    })
    worker.on('message', (message) => {
      if (closed) return
      m.queue.push(message)
      highWater = Math.max(highWater, m.queue.length)
      drain()
    })
  }
  join()
  join()
  timer = setInterval(() => pool.send({ type: 'tick' }), 25)
  timer.unref()
  return pool
}

export async function initialize(file, data) {
  const w = new Worker(file, {
    workerData: { ...data, cold: true, seed: randomBytes(32), started: Date.now() },
  })
  try {
    const [msg] = await once(w, 'message', { signal: AbortSignal.timeout(20000) })
    if (msg.type !== 'initialized') throw Error('初始化失败')
  } finally {
    await w.terminate()
  }
}
