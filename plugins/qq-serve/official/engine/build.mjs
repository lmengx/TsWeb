import { build } from 'esbuild'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
export async function buildBackend() {
  await fs.mkdir(path.join(root, 'runtime'), { recursive: true })
  await build({ entryPoints: [path.join(root, 'engine/sdk.js')], outfile: path.join(root, 'runtime/sdk.mjs'),
    bundle: true, platform: 'node', format: 'esm', target: 'node20', sourcemap: false,
    // Optional native/voice modules are not needed for this text-only bot.
    external: ['bufferutil', 'utf-8-validate', 'mpg123-decoder', 'silk-wasm'],
    legalComments: 'eof',
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
  })
  const sdkRoot = path.dirname(path.dirname(fileURLToPath(import.meta.resolve('@tencent-connect/qqbot-nodejs'))))
  await fs.copyFile(path.join(sdkRoot, 'LICENSE'), path.join(root, 'runtime/LICENSE.qqbot'))
  await fs.copyFile(path.join(path.dirname(require.resolve('ws/package.json')), 'LICENSE'), path.join(root, 'runtime/LICENSE.ws'))
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await buildBackend()
