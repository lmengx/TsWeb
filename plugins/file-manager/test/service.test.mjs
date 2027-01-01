import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { FileManagerService, CHUNK_SIZE } from '../service.js'

async function fixture(t, override) {
  const dir = await fs.mkdtemp(path.resolve('tmp/file-manager-service-'))
  const bytes = Buffer.alloc(CHUNK_SIZE + 19, 171)
  const calls = []
  const ctx = { paths: { dataOf: () => dir }, servers: { getRaw: id => ['a', 'b'].includes(id) ? { id } : null },
    tshock: { fetchFor: async (server, endpoint, params) => {
      calls.push({ server, endpoint, params })
      const part = bytes.subarray(params.offset, params.offset + params.length)
      return override ? override({ server, endpoint, params, bytes: part }) : { ok: true, status: 200, data: {
        status: '200', result: { data: part.toString('base64'), sha256: createHash('sha256').update(part).digest('hex'),
          total: bytes.length, version: 'stable', offset: params.offset },
      } }
    } } }
  const service = new FileManagerService(ctx)
  t.after(async () => { service.dispose(); await fs.rm(dir, { recursive: true, force: true }) })
  return { dir, service, calls, bytes }
}

test('backend transfer validates chunks, publishes a complete file, isolates servers and survives plugin re-creation', async t => {
  const f = await fixture(t)
  const result = await f.service.transfer('a', 'worlds/中文.wld')
  assert.equal(result.size, f.bytes.length)
  assert.equal(result.sha256, createHash('sha256').update(f.bytes).digest('hex'))
  assert.ok(f.calls.every(c => c.server.id === 'a' && c.endpoint === '/data/file-manager/download'))
  assert.equal(f.calls[1].params.version, 'stable')
  const list = await f.service.listSaved('a')
  assert.equal(list.entries[0].name, '中文.wld')
  assert.deepEqual(await fs.readFile((await f.service.savedFile('a', '中文.wld')).file), f.bytes)
  assert.equal((await f.service.listSaved('b')).entries.length, 0)
  const second = await f.service.transfer('a', 'other/中文.wld')
  assert.notEqual(second.name, result.name)
  assert.deepEqual((await f.service.listSaved('a')).entries.map(row=>row.sourcePath).sort(), ['other/中文.wld','worlds/中文.wld'])
  await assert.rejects(f.service.deleteSaved('a', '中文.wld', 'stale'), { status: 409 })
  f.service.dispose()
  const reloaded = new FileManagerService(f.service.ctx)
  assert.equal((await reloaded.listSaved('a')).entries.length, 2)
  await reloaded.deleteSaved('a', '中文.wld', list.entries[0].version)
  assert.equal((await reloaded.listSaved('a')).entries.length, 1)
  reloaded.dispose()
})

test('malformed, changed, truncated and corrupted transfers leave no published or partial files', async t => {
  for (const mutate of [
    p => ({ ...p, sha256: 'wrong' }), p => ({ ...p, offset: p.offset + 1 }),
    p => ({ ...p, total: -1 }), p => ({ ...p, data: '', sha256: createHash('sha256').digest('hex') }),
    p => ({ ...p, version: p.offset ? 'changed' : 'stable' }),
  ]) {
    const f = await fixture(t, ({ params, bytes }) => ({ ok: true, status: 200, data: { status: '200', result: mutate({
      data: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'),
      offset: params.offset, total: CHUNK_SIZE + 19, version: 'stable',
    }) } }))
    await assert.rejects(f.service.transfer('a', 'world.wld'), { status: 502 })
    assert.deepEqual(await fs.readdir(await f.service.directory('a')), [])
  }
})

test('cancellation and unload during an upstream request cannot publish stale files', async t => {
  let release
  const f = await fixture(t, async () => { await new Promise(resolve => { release = resolve }); return { ok: true, status: 200, data: { result: {} } } })
  const controller = new AbortController()
  const pending = f.service.transfer('a', 'cancel.wld', controller.signal)
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  controller.abort(); release()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(await fs.readdir(await f.service.directory('a')), [])
  release = null
  const unloading = f.service.transfer('a', 'unload.wld')
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  f.service.dispose(); release()
  await assert.rejects(unloading, { status: 503 })
  assert.deepEqual(await fs.readdir(await f.service.directory('a')), [])
})

test('saved file operations reject traversal and symlinks, and upstream authorization errors stay errors', async t => {
  const f = await fixture(t, () => ({ ok: true, status: 200, data: { status: '401', error: 'Invalid token' } }))
  for (const name of ['../other', '..\\other', '.', '..', '/root', 'C:drive', 'x/y', '.partial-x'])
    await assert.rejects(f.service.savedFile('a', name), { status: 400 })
  const directory = await f.service.directory('a')
  await fs.writeFile(path.join(f.dir, 'external.txt'), 'outside')
  await fs.symlink(f.dir, path.join(directory, 'linked.txt'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(f.service.savedFile('a', 'linked.txt'), { status: 400 })
  assert.equal((await f.service.listSaved('a')).entries.length, 0)
  await assert.rejects(f.service.remote({ id: 'a' }, 'list'), { status: 502 })
  assert.throws(() => f.service.server('unknown'), { status: 404 })
  assert.throws(() => f.service.server(''), { status: 400 })
})

test('restore streams the selected saved version through atomic upload, rejecting stale sources and cleaning failed sessions',async t=>{
  const f=await fixture(t)
  const transfer=await f.service.transfer('a','configs/original.json')
  const saved=(await f.service.listSaved('a')).entries[0]
  const calls=[],received=[]
  let fail=false
  f.service.ctx.tshock.postFor=async(server,endpoint,params)=>{
    calls.push({id:server.id,endpoint,params})
    if(endpoint.endsWith('/chunk')){
      if(fail)throw Error('test upstream failure')
      received.push(Buffer.from(params.data,'base64'))
    }
    return {ok:true,status:200,data:{status:'200',result:endpoint.endsWith('/start')?{id:'restore-session'}:{saved:true,version:'restored'}}}
  }
  await assert.rejects(f.service.restore('a',{name:transfer.name,path:'configs/restored.json',savedVersion:'stale'}),{status:409})
  assert.equal(calls.length,0)
  await f.service.restore('a',{name:transfer.name,path:'configs/restored.json',savedVersion:saved.version,overwrite:true,version:'target-version'})
  assert.deepEqual(Buffer.concat(received),f.bytes)
  assert.equal(calls[0].params.version,'target-version')
  assert.equal(calls[0].params.path,'configs/restored.json')
  assert.ok(calls.every(call=>call.id==='a'))
  assert.match(calls.at(-1).endpoint,/upload\/finish$/)
  fail=true
  await assert.rejects(f.service.restore('a',{name:transfer.name,path:'configs/fail.json',savedVersion:saved.version}),/test upstream failure/)
  assert.match(calls.at(-1).endpoint,/upload\/cancel$/)
  assert.equal(calls.at(-1).params.id,'restore-session')
})
