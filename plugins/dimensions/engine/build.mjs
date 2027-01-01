import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
export async function buildBackend() {
await fs.mkdir(path.join(root, 'runtime'), { recursive: true })
await build({ entryPoints: [path.join(root, 'engine/runtime.ts')], outfile: path.join(root, 'runtime/engine.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node20', sourcemap: false, legalComments: 'eof', banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' } })
await build({ entryPoints: [path.join(root, 'engine/captcha-world.ts')], outfile: path.join(root, 'runtime/captcha-world.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node20', sourcemap: false, legalComments: 'eof' })
console.log('Dimensions 代理引擎已构建（运行时依赖已内嵌）')
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await buildBackend()
