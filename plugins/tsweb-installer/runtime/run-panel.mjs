import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
process.umask(0o077);
const root=path.dirname(fileURLToPath(import.meta.url));process.chdir(root);
const config=JSON.parse(fs.readFileSync('managed.json','utf8'));
const accounts=JSON.parse(fs.readFileSync('data/accounts/accounts.json','utf8'));
if(!accounts.admin?.passwordHash) throw new Error('Admin missing; refusing public bootstrap');
process.env.TSWEB_PLUGINS_DIR=path.join(root,'plugins');
process.env.TSWEB_DATA_DIR=path.join(root,'data');
process.env.TSWEB_INCOMING_DIR=path.join(root,'incoming');
process.env.TSWEB_BIND_HOST=config.bindHost==='0.0.0.0'?'0.0.0.0':'127.0.0.1';process.env.TSWEB_PORT=String(config.panelPort);
// Keep stdin away from the app's interactive terminal. Parent uses a private control pipe.
// The host installs its readline listener during import; a prepended listener handles this marker.
process.stdin.prependListener('data',chunk=>{
  if(chunk.toString().trim()==='__TSWEB_MANAGED_STOP__') process.emit('SIGINT');
});
await import('./src/index.js');
process.on('SIGTERM',()=>process.emit('SIGINT'));
