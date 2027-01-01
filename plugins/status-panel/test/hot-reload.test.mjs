import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,copyFile,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'

test('hot reload refreshes configuration and game transport dependencies in the same process',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'status-panel-hot-reload-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 await writeFile(path.join(dir,'package.json'),JSON.stringify({type:'module'}))
 for(const file of ['index.js','access.js','config.js','gameOps.js','audit.js','legacy-import.js'])await copyFile(new URL('../'+file,import.meta.url),path.join(dir,file))
 const calls=[]
 const ctx={tshock:{async fetchFor(_server,pathname){calls.push(pathname);return {ok:true,status:200,data:{status:'200',enabled:false,version:1,panels:{default:[]}}}}}}
 const options={ctx,dataDir:dir,configFile:path.join(dir,'config.json'),auditFile:path.join(dir,'audit.jsonl')}
 const first=await import(pathToFileURL(path.join(dir,'index.js')).href+'?tsweb-load=first')
 const before=new first.StatusPanelService(options)
 assert.equal((await import(pathToFileURL(path.join(dir,'config.js')).href+'?tsweb-load=first')).DEFAULT_SPACER_WIDTH,60)
 await before.gameOps.fetchConfig({id:'one'})
 assert.deepEqual(calls.splice(0),['/data/statuspanel/config','/data/statuspanel/status'])
 const config=path.join(dir,'config.js')
 await writeFile(config,(await readFile(config,'utf8')).replace('export const DEFAULT_SPACER_WIDTH = 60','export const DEFAULT_SPACER_WIDTH = 65'))
 const transport=path.join(dir,'gameOps.js')
 await writeFile(transport,(await readFile(transport,'utf8')).replace("export const SERVER_HALF_PREFIX = '/data/statuspanel'","export const SERVER_HALF_PREFIX = '/data/statuspanel-updated'"))
 const second=await import(pathToFileURL(path.join(dir,'index.js')).href+'?tsweb-load=second')
 const after=new second.StatusPanelService(options)
 assert.equal((await import(pathToFileURL(path.join(dir,'config.js')).href+'?tsweb-load=second')).DEFAULT_SPACER_WIDTH,65)
 await after.gameOps.fetchConfig({id:'one'})
 assert.deepEqual(calls.splice(0),['/data/statuspanel-updated/config','/data/statuspanel-updated/status'])
 assert.equal((await import(pathToFileURL(path.join(dir,'config.js')).href+'?tsweb-load=first')).DEFAULT_SPACER_WIDTH,60)
})
