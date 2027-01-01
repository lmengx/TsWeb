// Local packaging only. No remote index, uploader or production credentials.
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'
import { pack, validate } from '../scripts/pack-plugin.mjs'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('.', import.meta.url))
const [bridge, output, version = '2.0.6'] = process.argv.slice(2)
if (!bridge || !output || process.argv.length > 5 || !/^\d+\.\d+\.\d+(-[a-z0-9.-]+)?$/.test(version))
  throw Error('node dimensions-v2/release.mjs <桥接目录> <新的本地输出目录> [版本]')
const dest = path.resolve(output)
await fs.mkdir(dest)
const panel = path.join(dest, 'dimensions-v2')
const temp = await fs.mkdtemp(path.join(root, '../tmp/dimension-build-'))
const hash = (b) => createHash('sha256').update(b).digest('hex')
for (const file of ['build-panel.mjs', 'build.mjs'])
  execFileSync(process.execPath, [path.join(root, file), ...(file === 'build.mjs' ? [temp, version] : [])], {
    windowsHide: true,
  })
await fs.cp(path.join(root, 'panel'), panel, { recursive: true, filter: (f) => path.basename(f) !== 'ui' })
await fs.copyFile(path.join(root, '../plugins/dimensions/access.js'), path.join(panel, 'legacy-access.js'))
await build({
  entryPoints: [path.join(root, 'panel/resources.js')],
  outfile: path.join(panel, 'resources.js'),
  platform: 'node',
  format: 'esm',
  bundle: true,
  plugins: [
    {
      name: 'asset-codec',
      setup(b) {
        b.onLoad({ filter: /captcha-worlds\.js$/ }, async ({ path: file }) => {
          const source = await fs.readFile(file, 'utf8')
          const contents = source.replace(
            /^const \{ prepareCaptchaBuilding, MAX_BUILDING_BYTES \} = await import.*$/m,
            "import { prepareCaptchaBuilding, MAX_BUILDING_BYTES } from './runtime/captcha-world.mjs'",
          )
          if (source === contents) throw Error('建筑解析器入口变更')
          return { contents, loader: 'js' }
        })
      },
    },
  ],
})
const files = {}
async function add(f, key = path.basename(f)) {
  const bytes = await fs.readFile(f)
  files[key] = { sha256: hash(bytes), content: bytes.toString('base64') }
}
for (const f of ['kernel.mjs', 'pair.mjs', 'effects.mjs', 'manage.mjs', 'rollout.mjs', 'transfer-gate.mjs'])
  await add(path.join(temp, f))
await add(path.join(root, 'watch.mjs'))
await build({
  entryPoints: [path.join(root, 'init-local.mjs')],
  outfile: path.join(temp, 'init-local.mjs'),
  platform: 'node',
  format: 'esm',
  bundle: true,
})
await add(path.join(temp, 'init-local.mjs'))
for (const f of ['business.mjs', 'release.json']) await add(path.join(temp, 'releases', version, f))
for (const f of ['Dimensions.Core.dll', 'Dimensions.Core.dll.sha256'])
  await add(path.join(bridge, 'releases', version, f))
await add(path.join(bridge, 'Dimensions.Loader.dll'))
const pkg = JSON.parse(await fs.readFile(path.join(panel, 'package.json')))
pkg.version = version
await fs.writeFile(path.join(panel, 'package.json'), JSON.stringify(pkg, null, 2))
await fs.writeFile(
  path.join(panel, 'bundle.json'),
  JSON.stringify({
    api: 2,
    schema: 1,
    protocols: [326],
    clientProtocols: [319, 326, 329],
    adapter: 'cross-version',
    version,
    files,
  }),
)
await fs.copyFile(path.join(root, 'worlds.example.json'), path.join(panel, 'worlds.example.json'))
await validate(panel, 'dimensions-v2', { build: false })
const tgz = await pack(panel, 'dimensions-v2', version, path.join(dest, 'packages'))
const bytes = await fs.readFile(tgz)
const entry = {
  name: 'dimensions-v2',
  description: pkg.description,
  version,
  releaseNotes: pkg.releaseNotes,
  sha256: hash(bytes),
  size: bytes.length,
  url: 'packages/' + path.basename(tgz),
  tags: pkg.tsweb.tags,
  accessApi: 1,
  clientApi: 2,
  hasClient: true,
  hasDll: false,
  requires: [],
}
await fs.writeFile(path.join(dest, 'market.json'), JSON.stringify({ schema: 1, packages: [entry] }, null, 2))
console.log(version, entry.sha256)
