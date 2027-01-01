import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { buildHelp, onebotHelp, officialHelpContext, helpText } from '../help.js'
import { HelpImageCache, registerHelpCache } from '../help-cache.js'
import { renderHelpPages } from '../render-templates/help-layout.js'
import { renderVisualReply } from '../official/presentation.js'
import { builtinCommands } from '../official/commands.js'
import { registerQqTemplates } from '../render-templates/index.js'
const names = document => document.sections.flatMap(section => section.items.map(item => item.cmd))
const png = await sharp({ create: { width: 10, height: 10, channels: 4, background: '#fff' } }).png().toBuffer()
const fixture = async t => { const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-help-')); t.after(() => fs.rm(directory, { recursive: true, force: true })); return directory }
test('OneBot help uses only implemented commands and independently registered voting capabilities', () => {
  const bind = { capabilities: new Map([['vote.list', {}]]) }, servers = { list() {} }
  let doc = onebotHelp({ bind, servers })
  assert.ok(names(doc).includes('投票')); assert.ok(!names(doc).includes('参与投票 选项'))
  assert.ok(!names(doc).some(name => ['绑定转移', '领取密码'].includes(name)))
  assert.ok(names(doc).includes('注册 角色名'))
  assert.ok(doc.sections.flatMap(section => section.items).some(item => item.cmd === '改密码 新密码' && item.channel === '仅私聊'))
  assert.equal(doc.hint, '改密码请私信机器人。')
  bind.capabilities.set('vote.cast', {})
  doc = onebotHelp({ bind, servers })
  assert.ok(names(doc).includes('参与投票 选项'))
  assert.deepEqual(names(onebotHelp({ bind, servers, scene: 'private' })), [])
  assert.ok(!names(onebotHelp()).includes('服务器'))
  assert.ok(!names(doc).some(name => ['菜单', '帮助', '测试'].includes(name)))
  assert.ok(doc.sections.flatMap(section => section.items).filter(item => item.cmd !== '改密码 新密码').every(item => item.channel === '群聊'))
})
test('official help responds immediately to mode, command switches, scene, dependencies and transfer transport settings', () => {
  const input = { message: { kind: 'group' }, commands: ['servers', 'online', 'register', 'bind', 'password', 'transfer', 'group-info', 'help', '我的qq号', '获取qq号'].map(name => ({ name })), bind: {}, servers: { list() {} }, bridge: { config: { enabled: true, allowTransfer: true }, beginTransfer() {} }, config: { responseMode: 'markdown', keyboardMode: 'custom' }, settings: { commands: { register: { enabled: false, scene: 'both' }, online: { enabled: true, scene: 'private' }, 'qq-id': { enabled: false, scene: 'both' } } } }
  let doc = officialHelpContext(input).helpDocument
  assert.deepEqual(names(doc), ['服务器', '在线', '绑定 角色名', '改密码 新密码', '帮助', '群信息'])
  doc = officialHelpContext({ ...input, mode: 'hybrid' }).helpDocument
  assert.ok(names(doc).includes('绑定转移')); assert.match(doc.subtitle, /混合模式/)
  input.bridge.config.allowTransfer = false
  assert.ok(!names(officialHelpContext({ ...input, mode: 'hybrid' }).helpDocument).includes('绑定转移'))
  doc = officialHelpContext({ ...input, message: { kind: 'c2c' } }).helpDocument
  assert.ok(names(doc).includes('在线')); assert.ok(names(doc).includes('改密码 新密码')); assert.ok(!names(doc).includes('群信息'))
  doc = officialHelpContext({ ...input, bind: null, servers: null }).helpDocument
  assert.deepEqual(names(doc), ['帮助', '群信息'])
})

test('only official and hybrid help advertise private password commands, including their group help', () => {
  const commands = ['register', 'claimpassword', 'password'].map(name => ({ name }))
  for (const mode of ['official', 'hybrid']) for (const kind of ['group', 'c2c']) {
    const context = officialHelpContext({ mode, message: { kind }, commands, bind: {} })
    const items = context.helpDocument.sections.flatMap(section => section.items)
    assert.ok(items.some(item => item.cmd === '领取密码' && item.channel === '仅私聊'))
    assert.ok(items.some(item => item.cmd === '改密码 新密码' && item.channel === '仅私聊'))
    if (kind === 'group') {
      assert.deepEqual(context.commands.map(command => command.name), ['register'])
      assert.match(context.helpDocument.hint, /请私聊官方机器人/)
    }
  }
})

test('OneBot default help preview uses group commands and startup warms only group help', async t => {
  const directory = await fixture(t), templates = new Map(), warmed = []
  const renderer = {
    config: { enabled: true, theme: 'pixel' },
    registerTemplate(name, value) { templates.set(name, value); return () => templates.delete(name) },
    async render(name, options) { assert.equal(name, 'help'); warmed.push(options.document); return { images: [png] } },
  }
  const services = { qqRenderer: renderer, paths: { dataOf: () => directory }, qqBind: { capabilities: new Map() }, servers: { list() {} }, qqServe: { config: { mode: 'onebot' } } }
  const context = { ...services, get: name => services[name] }
  const dispose = registerQqTemplates({ inject: (_names, build) => build(context) }); t.after(dispose)
  const preview = await templates.get('help').build({})
  assert.match(preview.text, /OneBot 模式 · 群聊/)
  assert.match(preview.text, /绑定 角色名/)
  assert.doesNotMatch(preview.text, /领取密码/)
  assert.match(preview.text, /注册 角色名/)
  assert.match(preview.text, /改密码 新密码[^\n]*仅私聊/)
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.deepEqual(warmed.map(document => document.scene), ['group'])
})
test('help text and visual share exactly the filtered document and available navigation', () => {
  const document = buildHelp({ mode: 'hybrid', commands: ['help'] })
  const reply = builtinCommands.find(c => c.name === 'help').run({ commands: [{ name: 'help' }], helpDocument: document })
  assert.equal(reply.text, helpText(document)); assert.equal(reply.visual.document, document); assert.deepEqual(reply.buttons, [])
})
test('memory and disk caches survive reload, deduplicate requests and change keys by mode, scene, theme and command content', async t => {
  const directory = await fixture(t); let renders = 0
  const render = async () => { renders++; await new Promise(resolve => setTimeout(resolve, 10)); return { images: [png] } }
  let cache = new HelpImageCache({ directory, render })
  const doc = buildHelp({ commands: ['help', 'menu'] })
  await Promise.all(Array.from({ length: 8 }, () => cache.get(doc, 'pixel')))
  assert.equal(renders, 1); await cache.get(doc, 'pixel'); assert.equal(renders, 1)
  cache.dispose(); cache = new HelpImageCache({ directory, render }); t.after(() => cache.dispose())
  await cache.get(doc, 'pixel'); assert.equal(renders, 1)
  await Promise.all([cache.get({ ...doc, mode: 'hybrid' }, 'pixel'), cache.get({ ...doc, scene: 'private' }, 'pixel'), cache.get(doc, 'cream'), cache.get(buildHelp({ commands: ['help'] }), 'pixel')])
  assert.equal(renders, 5)
})
test('corrupt disk cache regenerates, disk write failure still returns image and failed renders can retry', async t => {
  const directory = await fixture(t); let renders = 0
  const render = async () => { renders++; return { images: [png] } }
  let cache = new HelpImageCache({ directory, render }); const doc = buildHelp()
  await cache.get(doc, 'pixel'); cache.dispose()
  const file = path.join(directory, (await fs.readdir(directory))[0]); await fs.writeFile(file, '{broken')
  cache = new HelpImageCache({ directory, render }); await cache.get(doc, 'pixel'); assert.equal(renders, 2); cache.dispose()
  const blocked = path.join(directory, 'not-a-directory'); await fs.writeFile(blocked, 'x')
  cache = new HelpImageCache({ directory: blocked, render }); assert.deepEqual((await cache.get(doc, 'pixel')).images, [png]); cache.dispose()
  let fail = true
  cache = new HelpImageCache({ directory, render: async () => { if (fail) throw Error('renderer unavailable'); return { images: [png] } } })
  await assert.rejects(cache.get(doc, 'space')); fail = false; await cache.get(doc, 'space'); cache.dispose()
})
test('aborting one waiter does not cancel peers and disposal prevents stale output', async t => {
  const directory = await fixture(t); let release
  const cache = new HelpImageCache({ directory, render: () => new Promise(resolve => { release = resolve }) })
  const controller = new AbortController(), doc = buildHelp()
  const a = cache.get(doc, 'pixel', { signal: controller.signal }), rejected = assert.rejects(a)
  const b = cache.get(doc, 'pixel'); controller.abort(); await rejected
  while (!release) await new Promise(resolve => setImmediate(resolve))
  release({ images: [png] }); assert.deepEqual((await b).images, [png])
  release = null
  const c = cache.get(doc, 'cream'), disposed = assert.rejects(c)
  while (!release) await new Promise(resolve => setImmediate(resolve))
  cache.dispose(); release({ images: [png] }); await disposed
  await assert.rejects(cache.get(doc, 'pixel'))
})
test('official help renders cached images and preserves full same-document fallback when renderer is absent or fails', async t => {
  const directory = await fixture(t); let renders = 0
  const renderer = { config: { enabled: true, theme: 'pixel' }, render: async () => { renders++; return { images: [png] } } }
  const off = registerHelpCache(renderer, directory); t.after(off)
  const value = builtinCommands.find(c => c.name === 'help').run({ commands: [{ name: 'help' }] })
  const rendered = await renderVisualReply(value, { renderer })
  assert.equal(rendered.images.length, 1)
  assert.doesNotMatch(rendered.text, /帮助 · 查看当前可用指令/, 'image success uses a short caption even in text response mode')
  assert.match(value.text, /帮助 · 查看当前可用指令/, 'complete fallback remains available on render failure')
  await renderVisualReply(value, { renderer }); assert.equal(renders, 1)
  off(); assert.equal(await renderVisualReply(value, { renderer }), value)
  assert.equal(await renderVisualReply(value), value)
})
for (const theme of ['space', 'pixel', 'cream']) test(`${theme} help produces actual themed PNGs with complete paginated instructions`, async () => {
  const doc = onebotHelp({ bind: { capabilities: new Map(['list', 'cast', 'propose'].map(a => ['vote.' + a, {}])) }, servers: { list() {} } })
  const pages = renderHelpPages(doc, theme)
  for (const cmd of names(doc)) assert.ok(pages.join('').includes(cmd))
  for (const page of pages) { const meta = await sharp(Buffer.from(page)).png().metadata(); assert.equal(meta.width, 820); assert.ok(meta.height <= 1500) }
  const long = { ...doc, sections: [{ title: '长内容', items: Array.from({ length: 40 }, (_, i) => ({ cmd: '命令 ' + i, desc: '很长的功能说明与完整参数'.repeat(12), channel: '私聊' })) }] }
  const many = renderHelpPages(long, theme); assert.ok(many.length > 2)
  assert.ok(many.join('').includes('命令 39'))
})

test('image help keeps permissions, private actions and multi-round examples without repeated labels', () => {
  const doc = onebotHelp({ bind: { capabilities: new Map([['vote.cast', {}], ['vote.propose', {}]]) }, servers: { list() {} }, behavior: { lotteryEnabled: true } })
  const [page] = renderHelpPages(doc)
  assert.match(page, /在线抽奖.*仅群主或管理员/)
  assert.match(page, /改密码 新密码.*仅私聊/)
  assert.match(page, /投票 轮次名 选项.*投票提案 轮次名 内容/)
  assert.doesNotMatch(page, /TSWEB|OneBot 模式|发送 help|1 \/ 1|修改自己的登录密码/)
  assert.equal((page.match(/>群聊</g) || []).length, 1)
  const open = onebotHelp({ servers: { list() {} }, behavior: { lotteryEnabled: true, lotteryAdminsOnly: false } })
  assert.doesNotMatch(renderHelpPages(open)[0], /仅群主或管理员/)
})
