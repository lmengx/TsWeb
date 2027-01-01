import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { access, readFile } from 'node:fs/promises';
import { consolePreview } from './console-preview.mjs';
const root = fileURLToPath(new URL('.', import.meta.url));
const workspace = path.resolve(root, '../../../..');
const token = randomBytes(32).toString('hex');
const harness = path.resolve(root, '../RouterHarness/bin/Release/net9.0/RouterHarness.dll');
try { await access(harness); }
catch { throw new Error('请先执行 dotnet build plugins/traffic-forward/test/RouterHarness -c Release'); }
const child = spawn('dotnet', [harness, '--serve'], { cwd: workspace, stdio: 'inherit', windowsHide: true, env: { ...process.env, TRAFFIC_PREVIEW_TOKEN: token, TRAFFIC_PREVIEW_DATA: path.join(workspace, 'tmp/traffic-forward-preview') } });
const server = await createServer({
  configFile: false, root, plugins: [vue(), { name: 'traffic-forward-console-preview', configureServer(vite) { vite.middlewares.use('/console-preview', async (_req, res) => { try { const text = await readFile(path.join(workspace, 'tmp/traffic-forward-menu-preview.ansi'), 'utf8'); res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(consolePreview(text)); } catch { res.statusCode = 503; res.end('Run RouterHarness regression checks first.'); } }); } }],
  resolve: { alias: { '@tsweb/client': path.join(root, 'sdk.js') } },
  server: { host: '127.0.0.1', port: 4317, strictPort: true, fs: { allow: [workspace] }, proxy: { '/api/traffic-forward': { target: 'http://127.0.0.1:18780', headers: { Authorization: `Bearer ${token}` } } } },
});
let closing = false;
async function close(code = 0) { if (closing) return; closing = true; await server.close(); child.kill(); process.exit(code); }
child.once('exit', code => { if (!closing) { console.error('协议验证后端已停止，关闭预览。'); close(code || 1); } });
process.once('SIGINT', () => close()); process.once('SIGTERM', () => close());
try { await server.listen(); console.log('本地预览：http://127.0.0.1:4317/ ；Ctrl+C 同时停止前端和协议验证后端。'); }
catch (error) { console.error(error.message); await close(1); }
