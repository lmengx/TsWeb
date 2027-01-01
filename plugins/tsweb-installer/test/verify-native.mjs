// Integration test: uses a private copy of an actual TShock distribution and world.
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes,publicEncrypt,constants,createHash} from 'node:crypto';
const root=process.cwd();
const arg=name=>{const i=process.argv.indexOf(name);if(i<0||!process.argv[i+1])throw Error('Missing '+name);return path.resolve(process.argv[i+1]);};
const source=arg('--source'),world=arg('--world');
const directory=path.join(root,'tmp/tsweb-installer-tests');await fs.mkdir(directory,{recursive:true});
const work=await fs.mkdtemp(path.join(directory,'native-'));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=async()=>{const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;};
const gamePort=await freePort(), gamePassword=randomBytes(12).toString('hex');
const checks=[],check=label=>{checks.push(label);console.log('PASS '+label);};
await fs.mkdir(path.join(work,'ServerPlugins'),{recursive:true});await fs.mkdir(path.join(work,'tshock'),{recursive:true});
await Promise.all([
 ...['bin','x64'].map(n=>fs.cp(path.join(source,n),path.join(work,n),{recursive:true})),
 ...['TShock.Server.exe','GeoIP.dat'].map(n=>fs.copyFile(path.join(source,n),path.join(work,n))),
 fs.copyFile(path.join(source,'ServerPlugins/TShockAPI.dll'),path.join(work,'ServerPlugins/TShockAPI.dll')),
 fs.copyFile(path.join(root,'plugins/tsweb-installer/bin/Release/net9.0/TSWebInstaller.dll'),path.join(work,'ServerPlugins/TSWebInstaller.dll')),
 fs.copyFile(world,path.join(work,'Verification.wld'))
]);
await fs.writeFile(path.join(work,'tshock/config.json'),JSON.stringify({Settings:{ServerPort:gamePort,RestApiEnabled:false,ApplicationRestTokens:{preserved:{Username:'existing',UserGroupName:'superadmin'}},ServerPassword:gamePassword,AutoSave:false,SaveWorldOnLastPlayerExit:false,RequireLogin:false,MaxSlots:8}}));
const offline=process.argv.includes('--offline');
if(offline) {
 const engines=path.join(root,'output/tsweb-installer/engines');
 const pkg=JSON.parse(await fs.readFile(path.join(engines,'manifest.json'),'utf8')).packages.find(p=>p.rid==='win-x64');
 await fs.mkdir(path.join(work,'tsweb-runtime'));
 await fs.copyFile(path.join(engines,pkg.file),path.join(work,'tsweb-runtime',pkg.file));
}
const env={...process.env};
for(const k of Object.keys(env))if(/^(path|node_options|node_path)$/i.test(k))delete env[k];
env.PATH=path.join(process.env.SystemRoot,'System32');
const tty=process.argv.includes('--console-tty');
const child=spawn(path.join(work,'TShock.Server.exe'),['-ip','127.0.0.1','-port',String(gamePort),'-world',path.join(work,'Verification.wld'),'-pass',gamePassword,'-noupnp'],{cwd:work,env,windowsHide:true,stdio:[tty?'inherit':'pipe','pipe','pipe']});
const send=command=>{if(tty)console.log('CONSOLE_INPUT_REQUIRED '+command);else child.stdin.write(command+'\n');};
let output='';const receive=b=>{output=(output+b).slice(-500000);for(const line of b.toString().split(/\r?\n/)){if(line.includes('[TSWebInstaller]'))console.log(line.replace(/\u001b\[[0-9;]*m/g,''));}};child.stdout.on('data',receive);child.stderr.on('data',receive);child.stdin?.on('error',()=>{});
let state, credentials, restartedPid;
const secrets=[gamePassword,'preserved'];
const clean=value=>secrets.reduce((s,key)=>s.replaceAll(key,'[REDACTED]'),String(value)).replace(/\/setup\s+\d+/gi,'/setup [REDACTED]');
const json=async(file)=>JSON.parse(await fs.readFile(file,'utf8'));
async function wait(test,timeout=tty?180000:60000){const deadline=Date.now()+timeout;let last;while(Date.now()<deadline){try{const value=await test();if(value)return value;}catch(e){last=e;}await delay(300);}throw Error('Wait timed out'+(last?': '+last.message:''));}
const readState=()=>json(path.join(work,'tshock/TSWebInstaller/installation.json'));
const login=async(password)=>{
 const origin=`http://127.0.0.1:${gamePort}`;
 const key=await(await fetch(origin+'/api/auth/get-server-key',{signal:AbortSignal.timeout(8000)})).json();
 const encryptedPassword=publicEncrypt({key:key.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(password)).toString('base64');
 const response=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',keyId:key.keyId,encryptedPassword}),signal:AbortSignal.timeout(10000)});
 return {status:response.status,body:await response.json()};
};
const rest=async(command)=>{
 const url=new URL('/v3/server/rawcmd',`http://127.0.0.1:${state.restPort}`);url.searchParams.set('token',state.restToken);url.searchParams.set('cmd',command);
 return(await fetch(url,{signal:AbortSignal.timeout(15000)})).json();
};
try{
 await wait(()=>output.includes('[TSWebInstaller] 已加载')&&/Server started|服务器已启动/i.test(output));
 await delay(1000);
 assert.ok(!output.includes('插件 TSWebInstaller 初始化失败'));check('actual TShock loads the single DLL with no companion PortRouter');
 assert.equal((await json(path.join(work,'tshock/TrafficForward/config.json'))).config.httpEnabled,false);check('fresh plugin does not expose REST before installation');
 send('tsweb status');
 await wait(()=>output.includes('TSWeb / 状态'),180000);
 send('tsweb install');
 state=await wait(async()=>{if(child.exitCode!==null)throw Error('Game exited before activation');if(/\[TSWebInstaller\].*(失败|需要 Node|找不到|无法|不存在|已占用)/.test(output))throw Error('Installer reported an error; inspect log');const s=await readState();return s;},300000);secrets.push(state.restToken);
 credentials=await json(path.join(state.root,'credentials.json'));secrets.push(credentials.password);
 await wait(()=>child.exitCode!==null,120000);
 restartedPid=await wait(async()=>{const pid=Number(await fs.readFile(path.join(work,'tshock/tshock.pid'),'utf8'));return pid!==child.pid&&pid>0?pid:null;},120000);
 assert.equal(state.node,path.join(state.root,'runtime','node.exe'));
 check('console install provisions private Node, saves world and automatically restarts actual game process');
 assert.notEqual(restartedPid,child.pid);
 const auth=await wait(async()=>{const a=await login(credentials.password);return a.status===200&&a.body.token?a:null;},120000);
 secrets.push(auth.body.token);check('admin credential works through the same game port after automatic restart');
 const config=await json(path.join(work,'tshock/config.json'));
 assert.equal(config.Settings.RestApiEnabled,true);assert.equal(config.Settings.RestApiPort,state.restPort);assert.ok(config.Settings.ApplicationRestTokens.preserved);assert.ok(config.Settings.ApplicationRestTokens[state.restToken]);
 assert.ok((await fs.stat(path.join(work,'ServerPlugins/TsWebHost.dll'))).size>1000);check('REST enabled, existing tokens preserved and receiver installed');
 let panelPid;
 const request=async(url,token=auth.body.token)=>(await fetch(`http://127.0.0.1:${gamePort}`+url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)}));
 const serversResponse=await request('/api/servers'),servers=await serversResponse.json();
 const list=Array.isArray(servers)?servers:servers.servers;assert.equal(list.length,1);assert.equal(list[0].id,state.serverId);
 await wait(async()=>{const r=await request('/api/servers/'+state.serverId+'/connection');const v=await r.json();return v.connection?.status==='connected'&&v.connection.restConnected&&v.connection.hasSse?v:null;},120000);
 check('auto-started panel establishes authenticated REST and Host SSE connection');
 const accountFile=path.join(state.root,'data/accounts/accounts.json');
 const before=await fs.readFile(accountFile,'utf8');
 await rest('tsweb password MustNeverApply123456');await rest('tsweb install');await delay(1200);
 assert.equal(await fs.readFile(accountFile,'utf8'),before);assert.equal((await readState()).serverId,state.serverId);check('REST rawcmd cannot invoke installer or password reset despite superadmin identity');
 const pluginSource=await fs.readFile(path.join(root,'plugins/tsweb-installer/plugin/InstallerPlugin.cs'),'utf8');
 assert.ok(!/ChatCommands\.Add|new\s+Command\(/.test(pluginSource));check('DLL registers no chat command for in-game players');
 send('tsweb repair');
 await wait(()=>output.includes('运行环境维护完成'),120000);
 assert.equal((await readState()).serverId,state.serverId);
 assert.equal((await json(path.join(state.root,'credentials.json'))).password,credentials.password);
 check('console repair verifies private environment without changing credentials');
 send('tsweb update-runtime');
 await wait(()=>output.split('运行环境维护完成').length>=3,120000);
 assert.equal((await readState()).node,state.node);
 check('console update-runtime reuses matching environment');
 // The restarted process owns the inherited stdin. The helper never reads it.
 send('tsweb password');
 const updated=await wait(async()=>{const c=await json(path.join(state.root,'credentials.json'));return c.password!==credentials.password?c:null;});secrets.push(updated.password);
 const second=await wait(async()=>{const a=await login(updated.password);return a.status===200&&a.body.token?a:null;});secrets.push(second.body.token);
 assert.equal((await login(credentials.password)).status,401);assert.equal((await request('/api/servers',auth.body.token)).status,401);
 assert.equal(Number(await fs.readFile(path.join(work,'tshock/tshock.pid'),'utf8')),restartedPid);check('console reset changes admin password, invalidates old password and JWT without restarting game');
 send('tsweb install');await wait(()=>output.includes('已安装，不会重复下载或覆盖账号'));assert.equal((await readState()).serverId,state.serverId);assert.equal((await json(path.join(state.root,'credentials.json'))).password,updated.password);check('repeated install preserves existing accounts and configuration');
 await fs.writeFile(path.join(directory,'native-validation.json'),JSON.stringify({result:'passed',work,gamePort,checks,dllSha256:createHash('sha256').update(await fs.readFile(path.join(work,'ServerPlugins/TSWebInstaller.dll'))).digest('hex')},null,2));
 console.log(JSON.stringify({result:'passed',checks:checks.length,work}));
}catch(error){
 await fs.writeFile(path.join(directory,'native-validation.json'),JSON.stringify({result:'failed',work,checks,error:clean(error.stack),tail:clean(output.slice(-10000))},null,2));console.error(clean(error.stack));console.error(clean(output.slice(-4500)));process.exitCode=1;
}finally{
 // Only this fixture's game and helper may be stopped.
 if(child.exitCode===null)send('exit-nosave');
 else if(state){try{await rest('exit-nosave');}catch{}}
 await delay(3000);
 if(child.exitCode===null)child.kill();
 if(restartedPid){try{process.kill(restartedPid,0);process.kill(restartedPid);}catch{}}
 try{const pid=Number(await fs.readFile(path.join(state.root,'restart-plan.json.helper.pid'),'utf8'));process.kill(pid);}catch{}
 child.stdin?.destroy();child.stdout.destroy();child.stderr.destroy();
 await fs.writeFile(path.join(directory,'native-server.log'),clean(output));
}
