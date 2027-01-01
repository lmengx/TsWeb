import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import * as tar from 'tar';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const index=process.argv.indexOf('--source');
if(index<0||!process.argv[index+1])throw new Error('Usage: node tools/build-runtime.mjs --source VERIFIED_RUNTIME_DIRECTORY');
const source=path.resolve(process.argv[index+1]);
const output=path.join(root,'output/tsweb-installer/payload');
const entries=['package.json','package-lock.json','src','shared','plugins','resources/TsWebHost.dll'];
for(const entry of entries)await fs.access(path.join(source,entry));
const plugins={};
for(const entry of await fs.readdir(path.join(source,'plugins'),{withFileTypes:true})){
  if(!entry.isDirectory())throw new Error('Unexpected plugin entry: '+entry.name);
  const manifest=JSON.parse(await fs.readFile(path.join(source,'plugins',entry.name,'package.json'),'utf8'));
  plugins[entry.name]=manifest.version;
}
// Only compiled production artifacts; do not accidentally embed private state or dependencies.
const files=[];
async function walk(relative){
 const stat=await fs.lstat(path.join(source,relative));
 if(stat.isSymbolicLink())throw new Error('Symlink in payload: '+relative);
 if(stat.isDirectory()){
   if(/^(node_modules|data|incoming|logs|test|tests|\.git|bin|obj)$/i.test(path.basename(relative)))throw new Error('Non-runtime directory: '+relative);
   for(const name of (await fs.readdir(path.join(source,relative))).sort())await walk(path.join(relative,name));
 }else{
   if(/credentials|\.env(?:\.|$)|\.pem$|\.pfx$|\.key$/i.test(path.basename(relative)))throw new Error('Private file in payload: '+relative);
   files.push(relative.replaceAll('\\','/'));
 }
}
for(const entry of entries)await walk(entry);
await fs.mkdir(output,{recursive:true});
const file=path.join(output,'tsweb-runtime.tgz');
await tar.create({cwd:source,file,gzip:true,portable:true,mtime:new Date('2026-11-30T00:00:00Z'),strict:true},files.sort());
const body=await fs.readFile(file);
const manifest={host:JSON.parse(await fs.readFile(path.join(source,'package.json'),'utf8')).version,plugins,files:files.length,sha256:crypto.createHash('sha256').update(body).digest('hex')};
await fs.writeFile(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({file,bytes:body.length,...manifest},null,2));
