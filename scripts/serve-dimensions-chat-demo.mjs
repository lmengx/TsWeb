import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { defaults } from '../plugins/dimensions/config.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'tmp/dimensions-chat-demo')
await build({
  configFile: false,
  root,
  logLevel: 'error',
  plugins: [vue()],
  resolve: { alias: { '@tsweb/client': path.join(root, 'client/sdk.js') } },
  define: {
    'process.env.NODE_ENV': '"production"',
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __CHAT_DEMO_CONFIG__: JSON.stringify(defaults()),
  },
  build: {
    outDir: out,
    emptyOutDir: true,
    lib: {
      entry: path.join(root, 'plugins/dimensions/ui/demo/chat-demo-entry.js'),
      formats: ['es'],
      fileName: () => 'app.js',
      cssFileName: 'style',
    },
  },
})
await fs.writeFile(
  path.join(out, 'index.html'),
  '<!doctype html><html lang="zh-CN" data-theme="dark" style="color-scheme:dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>维度 · 聊天编辑器试用</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css"></head><body style="margin:0;background:light-dark(#f1f5f8,#0b1621)"><div id="tsweb-overlays" class="tsweb-ui"></div><div id="app" class="tsweb-ui"></div><script type="module" src="/app.js"></script></body></html>',
)
if (process.argv.includes('--build-only')) process.exit(0)
const port = Number(process.env.TSWEB_CHAT_DEMO_PORT || 18972)
const app = express()
app.use(
  '/plugins/data-items/client',
  express.static(path.join(root, 'plugins/data-items/client')),
)
app.use(express.static(out))
app.listen(port, '127.0.0.1', () =>
  console.log(`Chat editor demo: http://127.0.0.1:${port}`),
)
