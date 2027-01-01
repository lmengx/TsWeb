import { build } from 'esbuild'
import { mkdir, writeFile, copyFile, readFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const [home, version] = process.argv.slice(2)
if (!home || !version || !/^\d+\.\d+\.\d+(?:-[\w-]+)?$/.test(version))
  throw Error('usage: node build.mjs <home> <version>')
const dir = path.resolve(home, 'releases', version)
const result = await build({
  entryPoints: [path.join(root, 'business.mjs')],
  write: false,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  inject: [path.join(root, 'replica.mjs')],
  define: { __DIMENSIONS_RELEASE__: JSON.stringify(version) },
  banner: { js: 'import {createRequire as __req} from "node:module"; const require=__req(import.meta.url);' },
  plugins: [
    {
      name: 'retained-network',
      setup(b) {
        b.onResolve({ filter: /^(?:node:crypto|uuid|bcryptjs)$/ }, (args) =>
          args.importer.endsWith('replica.mjs') ? undefined : { path: path.join(root, 'replica.mjs') },
        )
        b.onResolve({ filter: /^net$/ }, (args) =>
          args.importer.includes('upstream') ? { path: path.join(root, 'transport.mjs') } : undefined,
        )
        // Bundle the same center implementation as the Cordis entry without its revision query.
        b.onLoad({ filter: /center-service\.js$/ }, async ({ path: file }) => {
          const original = await readFile(file, 'utf8')
          const contents = original.replace(
            "const { DimensionCenter, ownerKey } = await import('./center.js' + new URL(import.meta.url).search)",
            "import { DimensionCenter, ownerKey } from './center.js'",
          )
          if (contents === original) throw Error('Center entry changed, review standalone bundling')
          return { contents, loader: 'js' }
        })
      },
    },
  ],
})
const bytes = result.outputFiles[0].contents
await mkdir(dir, { recursive: true })
await writeFile(path.join(dir, 'business.mjs'), bytes, { flag: 'wx' })
await writeFile(
  path.join(dir, 'release.json'),
  JSON.stringify({ version, api: 2, schema: 1, sha256: createHash('sha256').update(bytes).digest('hex') }),
  { flag: 'wx' },
)
const executor = await build({
  entryPoints: [path.join(root, 'effects.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  banner: { js: 'import {createRequire as __req} from "node:module"; const require=__req(import.meta.url);' },
})
await writeFile(path.resolve(home, 'effects.mjs'), executor.outputFiles[0].contents, { flag: 'wx' }).catch(
  (e) => {
    if (e.code !== 'EEXIST') throw e
  },
)
await build({
  entryPoints: [path.join(root, 'kernel.mjs')],
  platform: 'node',
  format: 'esm',
  bundle: true,
  external: ['./pair.mjs', './effects.mjs', './rollout.mjs', './transfer-gate.mjs'],
  outfile: path.resolve(home, 'kernel.mjs'),
  legalComments: 'none',
})
for (const file of ['pair.mjs', 'manage.mjs', 'rollout.mjs', 'transfer-gate.mjs'])
  await copyFile(path.join(root, file), path.resolve(home, file), 1).catch((e) => {
    if (e.code !== 'EEXIST') throw e
  })
console.log('Built', version, bytes.length)
