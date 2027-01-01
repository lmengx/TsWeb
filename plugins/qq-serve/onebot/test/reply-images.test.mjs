import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { composeReplyImages } from '../reply-images.js'
import { renderFeedbackPages, renderSvgPages } from '../../render-templates/layout.js'

const png = (width, height, color) => sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer()
test('composition preserves both page pixels, order, and aspect ratios', async () => {
  const images = [await png(960, 480, '#ff0000'), await png(480, 480, '#0000ff')]
  const [result] = await composeReplyImages(images), meta = await sharp(result).metadata()
  assert.equal(meta.width, 960); assert.equal(meta.height, 1440)
  const pixel = async top => [...await sharp(result).extract({ left: 10, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer()]
  assert.deepEqual(await pixel(10), [255, 0, 0]); assert.deepEqual(await pixel(1400), [0, 0, 255])
})
test('extreme pages are preserved without vertical squeezing', async () => {
  const images = [await png(960, 2400, '#ff0000'), await png(960, 2400, '#0000ff')]
  assert.deepEqual(await composeReplyImages(images), images)
})
test('feedback uses each configured theme and paginates all Unicode text without truncation', async () => {
  const content = Array.from({ length: 100 }, (_, i) => '中文内容😀完整行' + i).join('\n')
  for (const [theme, color] of [['pixel', '#222c32'], ['cream', '#fcf3e8'], ['space', '#0b1426']]) {
    const pages = renderFeedbackPages(content, theme)
    assert.equal(pages.length, 3); assert.match(pages[0], new RegExp(color)); assert.match(pages[2], /完整行99/)
    for (const source of pages) { const meta = await sharp(Buffer.from(source)).metadata(); assert.equal(meta.width, 960); assert.ok(meta.height <= 1760) }
  }
})
test('account cards preserve channel instructions without redundant button hints', () => {
  const data = { rows: [], generatedAt: new Date().toISOString() }
  const [onebot] = renderSvgPages(data, 'account', 'pixel', { profile: { bound: false, adapter: 'onebot' } })
  assert.match(onebot, /改密码 新密码/); assert.doesNotMatch(onebot, /下方按钮|私聊交付|绑定转移|QQ 官方身份/)
  const [official] = renderSvgPages(data, 'account', 'pixel', { profile: { bound: false } })
  assert.match(official, /私聊交付/)
  assert.doesNotMatch(official, /下方按钮/)
})

for (const theme of ['space', 'pixel', 'cream']) {
  test(`${theme}: short feedback, lottery and errors carry only the relevant information`, async () => {
    const [reply] = renderFeedbackPages('密码修改成功：星夜', theme, { title: '密码修改成功', name: '星夜' })
    assert.match(reply, /密码修改成功.*星夜/)
    assert.equal((await sharp(Buffer.from(reply)).metadata()).height, 158)
    const [error] = renderFeedbackPages('无法连接 <一服>', theme)
    assert.match(error, /无法连接 &lt;一服&gt;/)
    const winner = { serverName: '主服', nickname: '星夜', username: '星夜' }
    const [draw] = renderFeedbackPages('', theme, { lottery: { winner, count: 28 } })
    assert.equal(draw.split('星夜').length, 2)
    assert.match(draw, /奖池 28 个在线连接/)
    assert.match(draw, /管理员发奖/)
    assert.doesNotMatch(draw, /角色账号/)
    const [partial] = renderFeedbackPages('', theme, { lottery: {
      winner: { ...winner, username: 'A&B' }, count: 1, unavailable: ['二服']
    } })
    assert.match(partial, /角色账号.*A&amp;B.*未响应、未纳入：二服/)
    for (const page of [draw, reply, error, partial]) {
      assert.doesNotMatch(page, /TSWEB|操作反馈|OneBot|1\s*\/\s*1/)
      await sharp(Buffer.from(page)).png().toBuffer()
    }
  })
  test(`${theme}: account actions match the current step and offline totals stay unknown`, () => {
    const data = { rows: [{ name: '主服', available: false, players: [] }], generatedAt: '2026-01-01T00:00:00Z' }
    const account = profile => renderSvgPages(data, 'account', theme, { profile: { bound: false, ...profile } })[0]
    const unbound = account({ adapter: 'onebot', central: true })
    assert.match(unbound, /尚未绑定角色.*注册 角色名.*绑定 角色名.*改密码 新密码.*私聊/)
    assert.doesNotMatch(unbound, /未关联游戏账号|群聊发送|TSWEB/)
    const waiting = account({ pending: true, username: '荷月' })
    assert.match(waiting, /荷月.*进入游戏完成验证.*取消绑定/)
    assert.doesNotMatch(waiting, /注册 角色名|绑定 角色名|绑定转移|密码/)
    const [offline] = renderSvgPages(data, 'players', theme)
    assert.match(offline, /在线人数未知.*主服.*未响应/)
    assert.doesNotMatch(offline, /0 人在线|暂无在线玩家/)
  })
}
