import fs from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
export async function connect(home) {
  const { managementKey, controlPort } = JSON.parse(await fs.readFile(new URL('./service.json', home), 'utf8'))
  return async (method, data) => {
    const res = await fetch('http://127.0.0.1:' + controlPort + '/control', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(160000),
      headers: { authorization: 'Bearer ' + managementKey, 'content-type': 'application/json' },
      body: JSON.stringify({ method, data }),
    })
    const result = await res.json()
    if (!res.ok) throw Object.assign(Error(result.error), { status: res.status })
    return result
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const rpc = await connect(import.meta.url)
  const [, , method = 'status', version] = process.argv
  console.log(JSON.stringify(await rpc(method, { version }), null, 2))
}
