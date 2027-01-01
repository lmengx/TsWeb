import { x } from 'tar'
import fs from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const [first, last, ...args] = process.argv.slice(2)
const work = await fs.mkdtemp(path.resolve('tmp/dimension-qualify-'))
const service = work + '/service',
  bridge = work + '/bridge'
let panel, sha, startVersion, endVersion
for (const dir of [first, last]) {
  const {
    packages: [entry],
  } = JSON.parse(await fs.readFile(path.join(dir, 'market.json')))
  startVersion ??= entry.version
  endVersion = entry.version
  const file = path.join(dir, entry.url)
  sha = createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex')
  assert.equal(sha, entry.sha256)
  const cwd = path.join(work, entry.version)
  await fs.mkdir(cwd)
  await x({ file, cwd })
  panel = cwd + '/dimensions-v2'
  const { version, bytes } = await (await import(pathToFileURL(panel + '/deployment.js'))).payload()
  assert.equal(version, entry.version)
  const sub = '/releases/' + version
  for (const d of [service, bridge]) await fs.mkdir(d + sub, { recursive: true })
  for (const [name, content] of Object.entries(bytes)) {
    const target = name.startsWith('Dimensions.') ? bridge : service
    const dest = path.join(
      target +
        (['Dimensions.Core.dll', 'Dimensions.Core.dll.sha256', 'release.json', 'business.mjs'].includes(name)
          ? sub
          : ''),
      name,
    )
    try {
      await fs.writeFile(dest, content, { flag: 'wx' })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      assert.ok(content.equals(await fs.readFile(dest)), name)
    }
  }
}
const p = spawn(process.execPath, ['scripts/verify-dimensions-ssc.mjs', ...args], {
  windowsHide: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    DIMENSIONS_TEST_SHA: sha,
    DIMENSIONS_TEST_SERVICE: service,
    DIMENSIONS_TEST_PANEL: panel,
    DIMENSIONS_TEST_RELEASE: endVersion,
    DIMENSIONS_TEST_START: startVersion,
    DIMENSIONS_LAB_BRIDGE: bridge,
  },
})
process.exitCode = (await once(p, 'exit'))[0] ?? 1
