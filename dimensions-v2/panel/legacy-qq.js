// QQ Serve <= 2.6.6 expects synchronous directory reads and confirmations.
// Only this adapter waits. The game kernel runs in a separate process.
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads'

export function legacyDirectory(ctx, { controlPort, managementKey }, call) {
  let worker,
    disposed = false
  ctx.effect(() => () => {
    disposed = true
    return worker?.terminate()
  })
  return (op, data) => {
    if (disposed) throw Error('维度账号服务已关闭')
    const qq = ctx.plugins.entries.find((p) => p.name === 'qq-serve' && p.enabled)
    if (
      !qq ||
      !/^2\.(?:[0-5]\.\d+|6\.[0-6])(?:-|$)/.test(qq.version) ||
      !['owned', 'pending', 'find', 'confirm'].includes(op)
    )
      return call(op, data)
    if (!worker) {
      const w = new Worker(new URL('./qq-worker.js', import.meta.url), {
        workerData: { controlPort, managementKey },
        execArgv: [],
      })
      w.on('error', () => {
        if (worker === w) worker = null
      })
      w.on('exit', () => {
        if (worker === w) worker = null
      })
      w.unref()
      worker = w
    }
    // A private port per request prevents a late answer from matching the next owner.
    const { port1, port2 } = new MessageChannel()
    const ready = new Int32Array(new SharedArrayBuffer(4))
    try {
      worker.postMessage({ port: port2, ready, data: { ...data, op } }, [port2])
      Atomics.wait(ready, 0, 0, 1200)
      const msg = receiveMessageOnPort(port1)?.message
      if (!msg || !msg.ok || (op === 'confirm' && msg.value?.confirmed !== true))
        throw Object.assign(Error(msg?.error || '未能确认操作结果，请重新查询账号状态'), {
          status: msg?.status || 503,
        })
      return msg.value
    } finally {
      port1.close()
    }
  }
}
