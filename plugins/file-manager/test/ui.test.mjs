import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<body></body>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] })
let mount, flushPromises, reactive, h, Files
before(async () => {
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: 'tmp/file-manager-ui-test', emptyOutDir: true,
      lib: { entry: path.resolve('plugins/file-manager/ui/Files.vue'), formats: ['es'], fileName: () => 'files.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] } } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  ;({ reactive, h } = await import('vue'))
  ;({ default: Files } = await import('../../../tmp/file-manager-ui-test/files.mjs'))
})
const row = { name: 'config.json', path: 'config.json', directory: false, size: 2, modified: '2026-10-17T00:00:00Z', version: '2:1' }
async function fixture(t, handler, listing = async () => ({ entries: [row] })) {
  const calls = []
  const host = { state: reactive({ serverId: 'a', token: 'test', disposing: [] }), leaveGuards: new Set(),
    api: async (url, options = {}) => {
      calls.push({ url, options, serverId: host.state.serverId })
      if (url.includes('list?')) return listing(url)
      if (url.endsWith('/saved')) return { entries: [] }
      return handler(url, options)
    } }
  // Use the real Teleport: stubbing it remounts stateful editor slots on updates.
  const overlays=document.createElement('div');overlays.id='tsweb-overlays';document.body.append(overlays)
  const wrapper = mount({render:()=>h('div',[h(Files)])}, { attachTo: document.body, global: {
    provide: { [Symbol.for('tsweb.vue.host')]: host },
  } })
  wrapper.element.append(overlays)
  t.after(() => wrapper.unmount())
  await flushPromises()
  const button = text => wrapper.findAll('button').find(b => b.text() === text)
  return { host, calls, wrapper, button }
}
async function rawEditor(f) {
  const tab=f.wrapper.findAll('[role=tab]').find(button=>button.text()==='原始 JSON')
  if(tab){await tab.trigger('click');await flushPromises()}
}

const field=(f,path)=>f.wrapper.find(`[data-json-path="${path}"]`)
async function configFixture(t,content) {
  const f=await fixture(t,async url=>url.includes('/read?')?{content,version:'2:1'}:{version:'3:2'})
  t.after(()=>window.sessionStorage.clear())
  await f.wrapper.find('[data-path="config.json"]').trigger('dblclick');await flushPromises()
  return f
}
async function configMode(f) {
  await f.wrapper.findAll('[role=tab]').find(b=>b.text()==='配置视图').trigger('click');await flushPromises()
}

test('JSON defaults to configuration without changing source and synchronizes types with raw JSON',async t=>{
  const source='{ "name":"12", "enabled":false, "count":2, "nested":{"text":"old"}, "empty":null, "unknown":[1,"two"] }'
  const f=await configFixture(t,source)
  assert.ok(f.wrapper.find('.json-configurator').exists())
  assert.equal(f.button('保存修改').attributes('disabled'),'')
  await rawEditor(f);assert.equal(f.wrapper.find('textarea').element.value,source)
  await configMode(f)
  await field(f,'/name').find('.json-control input').setValue('13')
  await field(f,'/enabled').find('[role=switch]').trigger('click')
  await field(f,'/count').find('.json-number input').setValue('3.5')
  await field(f,'/nested/text').find('.json-control input').setValue('changed')
  await field(f,'/empty').find('.json-control select').setValue('boolean')
  await rawEditor(f)
  const value=JSON.parse(f.wrapper.find('textarea').element.value)
  assert.deepEqual(value,{name:'13',enabled:true,count:3.5,nested:{text:'changed'},empty:false,unknown:[1,'two']})
  value.name='from raw';await f.wrapper.find('textarea').setValue(JSON.stringify(value));await configMode(f)
  assert.equal(field(f,'/name').find('.json-control input').element.value,'from raw')
  await f.button('保存修改').trigger('click');await flushPromises()
  const writes=f.calls.filter(c=>c.url.endsWith('/write'));assert.equal(writes.length,1)
  assert.deepEqual(JSON.parse(writes[0].options.json.content),value)
})

test('invalid numeric edits block form saving and history but transfer verbatim into raw JSON for repair',async t=>{
  const f=await configFixture(t,'{"count":2,"name":"old"}')
  await field(f,'/name').find('.json-control input').setValue('new')
  await field(f,'/count').find('.json-number input').setValue('-')
  await flushPromises()
  assert.equal(f.button('保存修改').attributes('disabled'),'')
  assert.equal(f.button('撤销').attributes('disabled'),'')
  await rawEditor(f);assert.equal(f.wrapper.find('.json-configurator').exists(),false)
  assert.equal(f.wrapper.find('textarea').element.value.includes('"count": -'),true)
  await f.button('保存修改').trigger('click');await flushPromises()
  assert.equal(f.calls.filter(c=>c.url.endsWith('/write')).length,0)
  await configMode(f);assert.equal(f.wrapper.find('.json-configurator').exists(),false)
  await f.wrapper.find('textarea').setValue('{"count":4,"name":"new"}')
  await configMode(f)
  assert.equal(f.button('保存修改').attributes('disabled'),undefined)
  await rawEditor(f);assert.deepEqual(JSON.parse(f.wrapper.find('textarea').element.value),{count:4,name:'new'})
})

test('unsafe numeric input transfers without precision loss and saves exact raw text',async t=>{
  const f=await configFixture(t,'{"count":2,"nested":{"id":3},"name":"old"}')
  await field(f,'/name').find('.json-control input').setValue('changed')
  await field(f,'/count').find('input').setValue('9007199254740993')
  await field(f,'/nested/id').find('input').setValue('1.0000000000000001')
  await rawEditor(f)
  const raw=f.wrapper.find('textarea').element.value
  assert.match(raw,/"count": 9007199254740993/);assert.match(raw,/"id": 1\.0000000000000001/)
  assert.match(raw,/"name": "changed"/)
  await configMode(f);assert.equal(f.wrapper.find('.json-configurator').exists(),false)
  await f.button('保存修改').trigger('click');await flushPromises()
  const write=f.calls.find(c=>c.url.endsWith('/write'));assert.ok(write);assert.equal(write.options.json.content,raw)
})

test('multiline secret values retain line breaks through reveal, editing, hiding and saving',async t=>{
  const secret='first\r\nsecond',f=await configFixture(t,JSON.stringify({secret,other:'unchanged'}))
  const node=()=>field(f,'/secret')
  assert.equal(node().find('input').element.readOnly,true)
  assert.equal(node().find('textarea').exists(),false)
  assert.equal(f.button('保存修改').attributes('disabled'),'')
  await node().find('.json-secret button').trigger('click')
  assert.equal(node().find('textarea').element.value,'first\nsecond')
  await node().find('textarea').setValue('first\nsecond!')
  await node().find('.json-secret button').trigger('click')
  await rawEditor(f);assert.deepEqual(JSON.parse(f.wrapper.find('textarea').element.value),{secret:secret+'!',other:'unchanged'})
  await f.button('保存修改').trigger('click');await flushPromises()
  assert.equal(JSON.parse(f.calls.find(c=>c.url.endsWith('/write')).options.json.content).secret,secret+'!')
})

test('removing the final newline keeps the same focused textarea for text and revealed secrets',async t=>{
  const f=await configFixture(t,JSON.stringify({text:'a\nb',secret:'c\nd'}))
  await field(f,'/secret').find('.json-secret button').trigger('click')
  for(const path of ['/text','/secret']) {
    const input=field(f,path).find('textarea'),element=input.element
    element.focus();await input.setValue('joined')
    assert.equal(field(f,path).find('textarea').element,element)
    assert.equal(document.activeElement,element)
    await input.setValue('joined again');assert.equal(document.activeElement,element)
  }
  await rawEditor(f);assert.deepEqual(JSON.parse(f.wrapper.find('textarea').element.value),{text:'joined again',secret:'joined again'})
})

test('configuration supports object and array additions, reorder, delete, reset and undo',async t=>{
  const f=await configFixture(t,'{"items":[1,2],"name":"old"}')
  await field(f,'/items/1').findAll('button').find(b=>b.text()==='上移').trigger('click')
  assert.equal(field(f,'/items/0').find('input').element.value,'2')
  await field(f,'/items/0').findAll('button').find(b=>b.text()==='删除项目').trigger('click')
  await field(f,'/items').find('.json-add').trigger('click')
  await field(f,'/items').find('form').trigger('submit')
  assert.equal(field(f,'/items/1').find('input').element.value,'0')
  await f.wrapper.find('.json-root-heading button').trigger('click')
  const form=f.wrapper.find('.json-root > .json-add-form')
  await form.find('input').setValue('added');await form.find('select').setValue('boolean');await form.trigger('submit')
  assert.ok(field(f,'/added').find('[role=switch]').exists())
  await f.button('撤销').trigger('click');assert.equal(field(f,'/added').exists(),false)
  await f.button('重做').trigger('click');assert.ok(field(f,'/added').exists())
  await field(f,'/name').find('.json-control input').setValue('changed')
  await field(f,'/name').findAll('button').find(b=>b.text()==='恢复原值').trigger('click')
  await rawEditor(f);assert.deepEqual(JSON.parse(f.wrapper.find('textarea').element.value),{items:[1,0],name:'old',added:false})
})

test('Koishi metadata maps descriptions, secrets, enums and numeric bounds without losing unknown values',async t=>{
  const f=await configFixture(t,JSON.stringify({'生效群列表':[],'后端地址':'localhost:3000','机器人密钥':'fake-test-only','样式主题':'custom-theme','昵称刷新轮询秒':15,'样式微调':{'宽度缩放':1}}))
  assert.match(f.wrapper.text(),/机器人响应的群号列表/)
  const secret=field(f,'/机器人密钥').find('input');assert.equal(secret.attributes('type'),'password')
  await field(f,'/机器人密钥').find('.json-secret button').trigger('click');assert.equal(secret.attributes('type'),'text')
  const theme=field(f,'/样式主题').find('.json-control select')
  assert.equal(theme.element.value,'custom-theme');assert.match(theme.text(),/当前值/)
  await theme.setValue('dark-glass')
  const number=field(f,'/昵称刷新轮询秒').find('input');await number.setValue('601');assert.match(f.wrapper.text(),/不能大于 600/)
  await number.setValue('20');await rawEditor(f)
  assert.equal(JSON.parse(f.wrapper.find('textarea').element.value)['样式主题'],'dark-glass')
})

test('malformed and unsafe JSON open as raw and can return to configuration after explicit repair',async t=>{
  for(const source of ['{','{"id":9007199254740993}']) {
    const f=await configFixture(t,source)
    assert.equal(f.wrapper.find('.json-configurator').exists(),false)
    assert.equal(f.wrapper.find('textarea').element.value,source)
    await configMode(f);assert.equal(f.wrapper.find('textarea').element.value,source)
    await f.wrapper.find('textarea').setValue('{"fixed":true}');await configMode(f)
    assert.ok(field(f,'/fixed').find('[role=switch]').exists());f.wrapper.unmount()
  }
})

test('number stepping preserves safe large integers and search finds nested descriptions and whole groups',async t=>{
  const f=await configFixture(t,JSON.stringify({large:1234567890123456,'生效群列表':[],'后端地址':'local','样式主题':'dark-glass','样式微调':{'主色':'red','卡片圆角':'12px'}}))
  await field(f,'/large').find('[aria-label="增加 large"]').trigger('click')
  assert.equal(field(f,'/large').find('input').element.value,'1234567890123457')
  const search=f.wrapper.find('[aria-label="搜索配置字段"]')
  await search.setValue('主题强调色');assert.ok(field(f,'/样式微调/主色').exists())
  assert.equal(field(f,'/large').exists(),false)
  await search.setValue('样式微调');assert.ok(field(f,'/样式微调/卡片圆角').exists())
})

test('failed directory navigation never leaves stale actionable files under a different breadcrumb', async t => {
  const f = await fixture(t, async()=>({}), async url=>{
    if(new URL(url,'http://localhost').searchParams.get('path')==='broken')throw Error('directory unavailable')
    return {entries:[row,{name:'broken',path:'broken',directory:true,size:0,modified:row.modified}]}
  })
  await f.wrapper.find('[data-path=broken]').trigger('dblclick');await flushPromises()
  assert.match(f.wrapper.text(),/无法打开 broken/)
  assert.equal(f.wrapper.find('.file-breadcrumbs').text().includes('broken'),false)
  assert.equal(f.wrapper.findAll('tbody tr').length,0)
  assert.equal(f.button('上传文件').attributes('disabled'),'')
  await f.button('返回当前目录并重试').trigger('click');await flushPromises()
  assert.equal(f.wrapper.findAll('tbody tr').length,2)
  assert.equal(f.button('上传文件').attributes('disabled'),undefined)
})

test('breadcrumb arrows list direct child folders and navigate through the selected hierarchy', async t=>{
  const f=await fixture(t,async url=>{
    if(url.includes('/tree?'))return {children:[{name:'nested',path:'nested'}]}
  })
  await f.wrapper.find('[aria-label="展开 游戏服 的子目录"]').trigger('click');await flushPromises()
  assert.ok(f.calls.some(call=>call.url.includes('/tree?path=&depth=1')))
  await f.wrapper.find('[role=menuitem]').trigger('click');await flushPromises()
  assert.ok(f.calls.some(call=>call.url.includes('/list?path=nested')))
  assert.match(f.wrapper.find('.file-breadcrumbs').text(),/nested/)
  assert.equal(f.wrapper.find('[role=menu]').exists(),false)
})

test('dragging from the editor onto the backdrop preserves the modal and closing retains a recoverable draft',async t=>{
  const oldConfirm=globalThis.confirm
  globalThis.confirm=()=>true
  t.after(()=>{globalThis.confirm=oldConfirm;window.sessionStorage.clear()})
  const f=await fixture(t,async url=>url.includes('/read?')?{content:'{}',version:'2:1'}:undefined)
  await f.wrapper.find('[data-path="config.json"]').trigger('dblclick');await flushPromises()
  await rawEditor(f)
  await f.wrapper.find('textarea').setValue('{"draft":true}')
  await f.wrapper.find('textarea').trigger('pointerdown',{button:0})
  await f.wrapper.find('.ui-backdrop').trigger('pointerup',{button:0})
  await f.wrapper.find('.ui-backdrop').trigger('click')
  assert.equal(f.wrapper.find('textarea').element.value,'{"draft":true}')
  await f.button('关闭').trigger('click');await flushPromises()
  assert.equal(f.wrapper.find('textarea').exists(),false)
  await f.wrapper.find('[data-path="config.json"]').trigger('dblclick');await flushPromises()
  await rawEditor(f)
  assert.equal(f.wrapper.find('textarea').element.value,'{"draft":true}')
  globalThis.confirm=()=>false
  assert.equal([...f.host.leaveGuards][0](),false)
})

test('editor blocks invalid JSON and can compare a conflict then retry against the latest version',async t=>{
  const oldConfirm=globalThis.confirm;globalThis.confirm=()=>true
  t.after(()=>{globalThis.confirm=oldConfirm;window.sessionStorage.clear()})
  let reads=0,writes=0
  const f=await fixture(t,async(url,options)=>{
    if(url.includes('/read?'))return ++reads===1?{content:'{}',version:'2:1'}:{content:'{"external":true}',version:'17:2'}
    if(url.endsWith('/write')){
      if(++writes===1)throw Error('文件已变化，请刷新后重试')
      assert.equal(options.json.version,'17:2');assert.equal(options.json.content,'{"mine":1}')
      return {version:'10:3'}
    }
  })
  await f.wrapper.find('[data-path="config.json"]').trigger('dblclick');await flushPromises()
  await rawEditor(f)
  await f.wrapper.find('textarea').setValue('{')
  await f.button('保存修改').trigger('click');await flushPromises()
  assert.match(f.wrapper.text(),/JSON 格式有误/);assert.equal(writes,0)
  await f.wrapper.find('textarea').setValue('{"mine":1}')
  await f.button('保存修改').trigger('click');await flushPromises()
  await f.button('读取最新版本并比较').trigger('click');await flushPromises()
  assert.match(f.wrapper.find('.remote-version').text(),/external/)
  assert.equal(f.wrapper.find('textarea').element.value,'{"mine":1}')
  await f.button('基于最新版本重试保存').trigger('click');await flushPromises()
  assert.equal(writes,2);assert.equal([...f.host.leaveGuards][0](),true)
})

test('file editor keeps failed saves dirty, uses version checks and clears pending reads on server switch', async t => {
  const oldConfirm = globalThis.confirm
  globalThis.confirm = () => false
  t.after(() => { globalThis.confirm = oldConfirm })
  let fail = true, read
  const f = await fixture(t, async (url, options) => {
    if (url.includes('/read?')) return read ? new Promise(resolve => { read = resolve }) : { content: '{}', version: '2:1' }
    if (url.endsWith('/write')) {
      assert.equal(options.json.version, '2:1')
      if (fail) throw new Error('文件已变化，请刷新后重试')
      return { saved: true, version: '3:2' }
    }
  })
  assert.equal(f.wrapper.findAll('tbody tr').length, 1)
  await f.wrapper.find('[data-path="config.json"]').trigger('dblclick'); await flushPromises()
  await rawEditor(f)
  await f.wrapper.find('textarea').setValue('{"x":1}')
  assert.equal([...f.host.leaveGuards][0](), false)
  await f.button('保存修改').trigger('click'); await flushPromises()
  assert.match(f.wrapper.text(), /文件已变化/)
  assert.equal([...f.host.leaveGuards][0](), false)
  fail = false
  await f.button('保存修改').trigger('click'); await flushPromises()
  assert.equal([...f.host.leaveGuards][0](), true)
  await f.button('关闭').trigger('click'); await flushPromises()
  read = true
  await f.wrapper.find('[data-path="config.json"]').trigger('dblclick'); await flushPromises()
  f.host.state.serverId = 'b'; await flushPromises()
  read({ content: 'old server text', version: 'old' }); await flushPromises()
  assert.equal(f.wrapper.find('textarea').exists(), false)
  assert.ok(f.calls.some(c => c.serverId === 'b' && c.url.includes('/list?path=')))
  f.wrapper.unmount()
  assert.equal(f.host.leaveGuards.size, 0)
})

test('explorer selects on click, supports range selection and only opens on double click', async t => {
  const other = {...row,name:'notes.txt',path:'notes.txt'}
  const f=await fixture(t,async url=>url.includes('/read?')?{content:'{}',version:'2:1'}:{},async()=>({entries:[row,other]}))
  await f.wrapper.find('[data-path="config.json"]').trigger('click')
  assert.equal(f.wrapper.find('textarea').exists(),false)
  assert.equal(f.wrapper.find('[data-path="config.json"]').attributes('aria-selected'),'true')
  await f.wrapper.find('[data-path="notes.txt"]').trigger('click',{shiftKey:true})
  assert.equal(f.wrapper.findAll('tr[aria-selected="true"]').length,2)
  await f.wrapper.find('[data-path="notes.txt"]').trigger('click',{ctrlKey:true})
  assert.equal(f.wrapper.findAll('tr[aria-selected="true"]').length,1)
  await f.wrapper.find('[data-path="config.json"]').trigger('dblclick');await flushPromises()
  assert.equal(f.wrapper.find('.json-configurator').exists(),true)
})

test('explorer clipboard pastes into the current directory, chooses a free duplicate name and clears on server switch',async t=>{
  const f=await fixture(t,async()=>({}))
  await f.wrapper.find('[data-path="config.json"]').trigger('click')
  await f.wrapper.find('[aria-label="复制"]').trigger('click')
  await f.wrapper.find('[aria-label="粘贴"]').trigger('click');await flushPromises()
  assert.deepEqual(f.calls.find(c=>c.url.endsWith('/copy')).options.json,{path:'config.json',destination:'副本-config.json',version:'2:1'})
  f.host.state.serverId='b';await flushPromises()
  assert.equal(f.wrapper.find('[aria-label="粘贴"]').attributes('disabled'),'')
})

test('range selection moves its focus in both directions and toolbar Enter keeps its native action',async t=>{
  const listing=[row,...['b.txt','c.txt','d.txt'].map(name=>({...row,name,path:name}))]
  const f=await fixture(t,async()=>({}),async()=>({entries:listing}))
  await f.wrapper.find('[data-path="d.txt"]').trigger('click')
  await f.wrapper.find('.explorer').trigger('keydown',{key:'ArrowUp',shiftKey:true})
  await f.wrapper.find('.explorer').trigger('keydown',{key:'ArrowUp',shiftKey:true})
  assert.equal(f.wrapper.findAll('tr[aria-selected="true"]').length,3)
  await f.wrapper.find('.explorer').trigger('keydown',{key:'ArrowDown',shiftKey:true})
  assert.equal(f.wrapper.findAll('tr[aria-selected="true"]').length,2)
  const button=f.wrapper.find('[aria-label="查看"]')
  const event=new window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})
  button.element.dispatchEvent(event)
  assert.equal(event.defaultPrevented,false)
  assert.equal(f.calls.filter(c=>c.url.includes('/read?')).length,0)
})

test('shortcuts open verified relative locations, history stays within the explorer and config shortcuts open the editor',async t=>{
  const f=await fixture(t,async url=>url.includes('/read?')?{content:'{}',version:'2:1'}:{},async url=>{
    const path=new URL(url,'http://localhost').searchParams.get('path')
    return {entries:path==='tshock'?[{...row,path:'tshock/config.json'}]:[row]}
  })
  await f.wrapper.find('.explorer-sidebar button[title="tshock/logs"]').trigger('click');await flushPromises()
  assert.match(f.wrapper.find('.file-breadcrumbs').text(),/logs/)
  await f.wrapper.find('[aria-label="后退"]').trigger('click');await flushPromises()
  assert.equal(f.wrapper.find('.file-breadcrumbs').text().includes('logs'),false)
  await f.wrapper.find('[aria-label="前进"]').trigger('click');await flushPromises()
  assert.match(f.wrapper.find('.file-breadcrumbs').text(),/logs/)
  await f.wrapper.find('.explorer-sidebar button[title="tshock/config.json"]').trigger('click');await flushPromises()
  assert.equal(f.wrapper.find('.json-configurator').exists(),true)
  assert.ok(f.calls.some(c=>c.url.includes('/read?path=tshock%2Fconfig.json')))
})

test('details are open by default and file context menu edits its clicked file and shows properties',async t=>{
  const f=await fixture(t,async url=>url.includes('/read?')?{content:'{}',version:'2:1'}:{})
  assert.equal(f.wrapper.find('[aria-label="详细信息"]').exists(),true)
  const target=f.wrapper.find('[data-path="config.json"]')
  await target.trigger('contextmenu',{clientX:900,clientY:700});await flushPromises()
  const context=f.wrapper.find('[aria-label="文件右键菜单"]')
  assert.equal(target.attributes('aria-selected'),'true')
  assert.equal(context.findAll('button').length,7)
  await context.findAll('button').find(button=>button.text().startsWith('属性')).trigger('click');await flushPromises()
  assert.match(f.wrapper.find('.file-properties').text(),/config.json/)
  assert.equal(f.wrapper.find('[aria-label="文件右键菜单"]').exists(),false)
  await f.button('关闭').trigger('click');await flushPromises()
  await target.trigger('contextmenu',{clientX:100,clientY:100});await flushPromises()
  await f.wrapper.find('[aria-label="文件右键菜单"]').findAll('button').find(button=>button.text().startsWith('编辑')).trigger('click');await flushPromises()
  assert.equal(f.wrapper.find('.json-configurator').exists(),true)
})

test('context menu preserves multi-selection, transfers selected files through its submenu and disables editing multiple files',async t=>{
  const other={...row,name:'notes.txt',path:'notes.txt'}
  const f=await fixture(t,async()=>({}),async()=>({entries:[row,other]}))
  await f.wrapper.find('[data-path="config.json"]').trigger('click')
  await f.wrapper.find('[data-path="notes.txt"]').trigger('click',{ctrlKey:true})
  await f.wrapper.find('[data-path="config.json"]').trigger('contextmenu',{clientX:100,clientY:100});await flushPromises()
  assert.equal(f.wrapper.findAll('tr[aria-selected="true"]').length,2)
  const context=f.wrapper.find('[aria-label="文件右键菜单"]')
  assert.equal(context.find('button').attributes('disabled'),'')
  await context.find('[aria-haspopup="menu"]').trigger('keydown',{key:'ArrowRight'});await flushPromises()
  assert.equal(f.wrapper.find('[aria-label="发送到"]').findAll('button').length,2)
  await f.wrapper.find('[aria-label="发送到"]').findAll('button').find(button=>button.text()==='后端转存').trigger('click');await flushPromises()
  assert.deepEqual(f.calls.filter(call=>call.url.endsWith('/transfer')).map(call=>call.options.json.path),['config.json','notes.txt'])
  assert.equal(f.wrapper.find('[aria-label="文件右键菜单"]').exists(),false)
})

test('context menu switches selection for another row, closes on Escape and refuses to edit a binary file',async t=>{
  const binary={...row,name:'world.wld',path:'world.wld'}
  const f=await fixture(t,async()=>({}),async()=>({entries:[row,binary]}))
  await f.wrapper.find('[data-path="config.json"]').trigger('click')
  await f.wrapper.find('[data-path="world.wld"]').trigger('contextmenu',{clientX:100,clientY:100});await flushPromises()
  assert.equal(f.wrapper.findAll('tr[aria-selected="true"]').length,1)
  assert.equal(f.wrapper.find('[data-path="world.wld"]').attributes('aria-selected'),'true')
  assert.equal(f.wrapper.find('[aria-label="文件右键菜单"]').find('button').attributes('disabled'),'')
  await f.wrapper.find('[aria-label="文件右键菜单"]').trigger('keydown',{key:'Escape'});await flushPromises()
  assert.equal(f.wrapper.find('[aria-label="文件右键菜单"]').exists(),false)
  assert.equal(document.activeElement,f.wrapper.find('.explorer').element)
})

test('switching servers cancels an upload, targets cleanup at its original server and never commits later chunks', async t => {
  let release
  const cleanup = [], oldFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => { cleanup.push({ url, options }); return {} }
  t.after(() => { globalThis.fetch = oldFetch })
  const f = await fixture(t, async url => {
    if (url.endsWith('/upload/start')) return { id: 'original-session' }
    if (url.endsWith('/upload/chunk')) return new Promise(resolve => { release = resolve })
    throw new Error('Unexpected call: ' + url)
  })
  const input = f.wrapper.find('input[type=file]')
  Object.defineProperty(input.element, 'files', { configurable: true, value: [{ name: 'new.txt', size: 3,
    slice: () => ({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }) }] })
  await input.trigger('change'); await flushPromises()
  assert.equal(typeof release, 'function')
  f.host.state.serverId = 'b'; await flushPromises(); release({ offset: 3 }); await flushPromises()
  assert.ok(!f.calls.some(c => c.url.endsWith('/upload/finish')))
  assert.equal(cleanup.length, 1)
  assert.equal(cleanup[0].options.headers['x-server-id'], 'a')
  assert.deepEqual(JSON.parse(cleanup[0].options.body), { id: 'original-session' })
  assert.equal(f.calls.find(c => c.url.endsWith('/upload/chunk')).options.signal.aborted, true)
  assert.doesNotMatch(f.wrapper.text(), /上传完成/)
})
