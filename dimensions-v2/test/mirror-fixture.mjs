import { parentPort, threadId } from 'node:worker_threads'
import { emit } from '../replica.mjs'

parentPort.on('message', (m) => {
  if (m.type === 'tick') return
  if (m.crash === threadId) throw Error('test failure')
  if (m.burst) {
    if (threadId === m.hold) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
    if (threadId === m.slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    for (let i = 0; i < m.burst; i++) emit({ type: 'effect', id: i })
    return
  }
  emit({ type: 'effect', id: m.id, value: m.split ? threadId : m.value })
})
emit({ type: 'ready' })
