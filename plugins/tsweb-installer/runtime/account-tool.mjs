// Offline only. Secrets arrive over stdin, never command-line arguments.
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {hashPassword} from './plugins/accounts/index.js';
process.umask(0o077);
let input=''; for await(const chunk of process.stdin) {input+=chunk; if(input.length>32768) throw new Error('Input too large');}
const request=JSON.parse(input);
const write=async(file,value)=>{
  await fs.mkdir(new URL('.',new URL(file,import.meta.url)),{recursive:true});
  const tmp=file+'.'+crypto.randomUUID()+'.tmp';
  await fs.writeFile(tmp,JSON.stringify(value,null,2),{mode:0o600,flag:'wx'});
  await fs.rename(tmp,file);
};
if(typeof request.password!=='string'||request.password.length<6||request.password.length>128||/[\r\n\0]/.test(request.password)) throw new Error('Password must be 6-128 characters');
const now=new Date().toISOString(), accountFile='data/accounts/accounts.json';
if(request.action==='seed') {
  try {await fs.access(accountFile); throw new Error('Accounts already exist');} catch(e) {if(e.code!=='ENOENT')throw e;}
  const account={username:'admin',passwordHash:hashPassword(request.password),role:'superadmin',serverId:null,globalPermissions:[],serverPermissions:{},authorizationRevision:1,permissionVersion:2,sessionVersion:crypto.randomUUID(),createdAt:now,updatedAt:now};
  await write(accountFile,{admin:account});
  await write('data/servers/servers.json',{servers:[{id:request.serverId,name:'本机 TShock',host:'127.0.0.1',port:request.restPort,token:request.restToken,enabled:true,initializationStep:'base:ssc',note:'TSWebInstaller 自动对接',createdAt:now,updatedAt:now}]});
  await write('credentials.json',{username:'admin',password:request.password,serverId:request.serverId,restPort:request.restPort,restToken:request.restToken});
} else if(request.action==='password') {
  const accounts=JSON.parse(await fs.readFile(accountFile,'utf8'));
  if(!accounts.admin||accounts.admin.role!=='superadmin')throw new Error('admin superadmin account missing');
  accounts.admin.passwordHash=hashPassword(request.password);
  accounts.admin.sessionVersion=crypto.randomUUID(); accounts.admin.updatedAt=now;
  // Keep the recovery copy consistent. A failed recovery write must not change the account.
  const previous=JSON.parse(await fs.readFile('credentials.json','utf8'));
  await write('credentials.json',{...previous,password:request.password});
  try { await write(accountFile,accounts); }
  catch(error) {
    try { await write('credentials.json',previous); }
    catch { throw new Error('Account update failed; recovery copy rollback also failed. Account password is unchanged.'); }
    throw error;
  }
} else throw new Error('Unknown action');
console.log(JSON.stringify({ok:true,username:'admin'}));
