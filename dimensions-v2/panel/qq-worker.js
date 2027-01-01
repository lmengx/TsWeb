import { parentPort, workerData } from 'node:worker_threads'
const { controlPort, managementKey } = workerData
parentPort.on('message', async ({ port, ready, data }) => {
  try {
    const res = await fetch('http://127.0.0.1:' + controlPort + '/control', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(900),
      headers: { authorization: 'Bearer ' + managementKey, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'directory', data }),
    })
    const value = await res.json()
    port.postMessage(
      res.ok
        ? { ok: true, value }
        : { status: res.status, error: [400, 403, 409].includes(res.status) ? value.error : undefined },
    )
  } catch {
    port.postMessage({ status: 503 })
  } finally {
    port.close()
    Atomics.store(ready, 0, 1)
    Atomics.notify(ready, 0)
  }
})
