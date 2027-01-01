import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { reactive } from 'vue'
import { cloneJson } from '../core/clone-json.js'
import { union } from '../../plugins/curfew/ui/schedule.js'
import { pointAtlas } from '../../plugins/history/ui/coverage.js'

test('host installs only missing methods before loading Vue or plugins', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const boot = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  assert.ok(html.indexOf(boot) < html.indexOf('type="module"'))
  const ctx = vm.createContext({document:{documentElement:{dataset:{}}}, localStorage:{getItem:()=>null}})
  const run = code => vm.runInContext(code, ctx)
  run('delete Array.prototype.at; delete Object.hasOwn')
  run(boot)
  assert.equal(run('[3,7].at(-1)'),7)
  assert.equal(run('[3,7].at(-2)'),3)
  assert.equal(run('[3,7].at(-3)'),undefined)
  assert.equal(run('[3,7].at()'),3)
  assert.equal(run('Array.prototype.propertyIsEnumerable("at")'), false)
  assert.equal(run('Object.hasOwn(Object.create({x:1}), "x")'),false)
  assert.equal(run('Object.hasOwn({__proto__:null,x:0},"x")'),true)
  run('const at = Array.prototype.at, own = Object.hasOwn')
  run(boot)
  assert.equal(run('at === Array.prototype.at && own === Object.hasOwn'),true)
})

test('legacy browser can copy JSON from Vue, merge frozen spans and render all mark levels', t => {
  for(const [target,name] of [[globalThis,'structuredClone'],[Array.prototype,'at'],[Array.prototype,'toSorted'],[Array.prototype,'findLast']]){
    const descriptor=Object.getOwnPropertyDescriptor(target,name)
    delete target[name]
    if(descriptor)t.after(()=>Object.defineProperty(target,name,descriptor))
  }
  const original=reactive({ text:'跨夜', groups:[{ids:[1,2]}] })
  const copy=cloneJson(original)
  copy.groups[0].ids.push(3)
  assert.deepEqual(original.groups[0].ids,[1,2])
  assert.deepEqual(union([]),[])
  const spans=Object.freeze([[10,12],[2,5],[5,8],[4,9]].map(Object.freeze))
  assert.deepEqual(union(spans),[[2,9],[10,12]])
  const marks=[1,9,10,49,50,199,200].map((count,x)=>({x,y:0,count}))
  const atlas=pointAtlas(marks,1,10,1,1)
  assert.deepEqual([...atlas.groups.values()].map(p=>p.diameter),[5.5,5.5,7,7,9,9,11])
})

test('production plugin entries avoid unguarded browser-only methods', () => {
  const root = new URL('../../plugins/', import.meta.url)
  const bad=[]
  for (const name of fs.readdirSync(root)) {
    const file=new URL(name+'/dist/index.js',root)
    if (!fs.existsSync(file)) continue
    const hits=fs.readFileSync(file,'utf8').match(/\.(?:toSorted|toReversed|toSpliced|findLast|findLastIndex)\s*\(|\bstructuredClone\s*\(|\bcrypto\.randomUUID\s*\(/g)
    if(hits)bad.push([name,...new Set(hits)])
  }
  assert.deepEqual(bad,[])
})
