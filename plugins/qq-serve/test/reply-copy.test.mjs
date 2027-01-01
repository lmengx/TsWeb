import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderSvgPages } from '../render-templates/layout.js'
import { sample } from '../render-templates/data.js'
import { renderVisualReply } from '../official/presentation.js'
import { builtinCommands } from '../official/commands.js'
import { registerServerCommands } from '../official/server-commands.js'
import { ui } from '../official/messages.js'
import { buildHelp, helpText } from '../help.js'

const redundant = /下方按钮|下方菜单|下方入口|只读实时查询|图片显示最新查询结果|仅展示当前|仅显示此会话|账号来源|游戏资料：已获取/

for (const theme of ['space', 'pixel', 'cream']) {
  test(`${theme}: account states and query cards omit redundant UI instructions`, () => {
    for (const adapter of ['official', 'onebot']) {
      for (const profile of [
        { bound: true, username: '星夜', game: { found: true, server: '生存服', deaths: 2 } },
        { bound: true, central: true, username: '星夜', accounts: [{ username: '星夜' }], qqLogin: false },
        { bound: false },
        { bound: false, central: true },
        { bound: false, pending: true, username: '待验证角色' },
        { bound: false, migrationRequired: true, username: '旧角色' },
      ]) {
        const svg = renderSvgPages(sample(), 'account', theme, { profile: { ...profile, adapter } }).join('')
        assert.doesNotMatch(svg, redundant)
        if (profile.bound) assert.match(svg, /星夜/)
        if (profile.migrationRequired) assert.match(svg, /无需重新注册/)
        if (profile.pending) assert.match(svg, /完成验证/)
      }
    }
    for (const kind of ['home', 'servers', 'players']) {
      const svg = renderSvgPages(sample(), kind, theme, {}).join('')
      assert.doesNotMatch(svg, redundant)
      if (kind !== 'home') assert.match(svg, /星落/)
    }
    for (const kind of ['servers', 'players']) {
      const svg = renderSvgPages(sample('partial'), kind, theme, {}).join('')
      assert.match(svg, /未响应/)
      assert.match(svg, kind === 'players' ? /仅统计已响应服务器/ : /2 \/ 3 可用/)
      assert.doesNotMatch(svg, /TSWEB|一起冒险|下一站|未计入在线人数/)
      assert.doesNotMatch(svg, redundant)
    }
  })
}

test('official home keeps actions in text, visual, and failed-render replies without button narration', async () => {
  const home = builtinCommands.find(command => command.name === 'menu').run({ commands: builtinCommands.concat([{ name: 'account' }, { name: 'servers' }, { name: 'online' }]) })
  const value = { ...home, visual: { kind: 'home' } }
  assert.doesNotMatch(home.text + home.markdown, redundant)
  assert.doesNotMatch(home.text, /发送“菜单”可随时返回/)
  const renderer = { config: { enabled: true }, render: async () => ({ images: [Buffer.from('image')] }) }
  const visual = await renderVisualReply(value, { renderer })
  assert.equal(visual.markdown, '# TSWeb 机器人')
  assert.deepEqual(visual.buttons, home.buttons)
  assert.ok(visual.buttons.flat().some(button => button.action === 'account'))
  renderer.render = async () => { throw new Error('offline') }
  assert.equal(await renderVisualReply(value, { renderer }), value)
})

test('official rendered queries retain refresh and menu actions without explaining the image', async () => {
  const commands = new Map()
  const manager = { registerCommand: command => { commands.set(command.name, command); return () => {} }, registerAction: () => () => {}, log() {} }
  registerServerCommands(manager, { getService: name => name === 'qqRenderer' ? { config: { enabled: true }, render: async () => ({ images: [Buffer.from('image')] }) } : undefined })
  for (const name of ['servers', 'online']) {
    const reply = await commands.get(name).run({ ui, args: [], signal: new AbortController().signal })
    assert.doesNotMatch(reply.text + reply.markdown, redundant)
    assert.equal(reply.images.length, 1)
    assert.deepEqual(reply.buttons.flat().map(button => button.label), ['刷新图片', '主菜单'])
  }
})

test('help in every mode and scene keeps password guidance without self-description', () => {
  for (const mode of ['official', 'onebot', 'hybrid']) for (const scene of ['group', 'private']) {
    const document = buildHelp({ mode, scene, commands: ['me', 'password'] })
    assert.doesNotMatch(helpText(document), redundant)
    assert.doesNotMatch(document.hint, /私信仅处理改密码/)
    assert.match(helpText(document), /改密码 新密码/)
  }
})
