// Reboot an existing PRIVATE native-test fixture; never accepts an arbitrary user server.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {publicEncrypt,constants,createHash} from 'node:crypto';
const root=process.cwd(),work=path.resolve(process.argv[2]||'');
const allowed=path.resolve(root,'tmp/tsweb-installer-tests')+path.sep;
if(!work.startsWith(allowed)||!path.basename(work).startsWith('native-'))throw Error('Expected a private native-test fixture');
const statePath=path.join(work,'tshock/TSWebInstaller/installation.json');
const before=await fs.readFile(statePath,'utf8'),state=JSON.parse(before);
const credentialPath=path.join(state.root,'credentials.json'),credentialBefore=await fs.readFile(credentialPath,'utf8'),credential=JSON.parse(credentialBefore);
const config=JSON.parse(await fs.readFile(path.join(work,'tshock/config.json'),'utf8')),port=config.Settings.ServerPort;
const child=spawn(path.join(work,'TShock.Server.exe'),['-ip','127.0.0.1','-port',String(port),'-world',path.join(work,'Verification.wld'),'-noupnp'],{cwd:work,windowsHide:true,stdio:['inherit','pipe','pipe']});
let output='';const receive=b=>{output=(output+b).slice(-300000);for(const line of b.toString().split(/\r?\n/))if(line.includes('[TSWebInstaller]'))console.log(line.replace(/\u001b\[[0-9;]*m/g,''));};child.stdout.on('data',receive);child.stderr.on('data',receive);
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(test){const deadline=Date.now()+180000;while(Date.now()<deadline){if(child.exitCode!==null)throw Error('Fixture exited');try{if(await test())return;}catch{}await delay(300);}throw Error('Wait timed out');}
const checks=[];const pass=text=>{checks.push(text);console.log('PASS '+text);};
try{
 await wait(()=>output.includes('[TSWebInstaller] 面板已自动启动。')&&/服务器已启动|Server started/.test(output));
 const origin=`http://127.0.0.1:${port}`;
 const key=await(await fetch(origin+'/api/auth/get-server-key')).json();
 const encryptedPassword=publicEncrypt({key:key.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(credential.password)).toString('base64');
 const login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',keyId:key.keyId,encryptedPassword})});
 assert.equal(login.status,200);pass('a subsequent regular game boot automatically starts panel and preserves reset admin password');
 console.log('CONSOLE_INPUT_REQUIRED tsweb install');
 await wait(()=>output.includes('已安装，不会重复下载或覆盖账号'));
 assert.equal(await fs.readFile(statePath,'utf8'),before);assert.equal(await fs.readFile(credentialPath,'utf8'),credentialBefore);pass('repeated console install is rejected without downloads, password changes or config replacement');
 const report=JSON.parse(await fs.readFile(path.join(root,'tmp/tsweb-installer-tests/native-validation.json'),'utf8'));
 // The earlier run did not wait for the final manual command. This run confirms it explicitly.
 report.checks=report.checks.filter(c=>c!=='repeated install preserves existing accounts and configuration');
 report.checks.push(...checks);report.rebootVerified=true;
 assert.equal(report.dllSha256,createHash('sha256').update(await fs.readFile(path.join(work,'ServerPlugins/TSWebInstaller.dll'))).digest('hex'));
 await fs.writeFile(path.join(root,'tmp/tsweb-installer-tests/native-validation.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({result:'passed',checks:checks.length}));
}finally{
 const url=new URL('/v3/server/rawcmd',`http://127.0.0.1:${state.restPort}`);url.searchParams.set('token',state.restToken);url.searchParams.set('cmd','exit-nosave');
 try{await fetch(url,{signal:AbortSignal.timeout(10000)});}catch{}
 for(let i=0;i<40&&child.exitCode===null;i++)await delay(250);
 if(child.exitCode===null)child.kill();child.stdout.destroy();child.stderr.destroy();
}
