import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { themes, defaults, validate, collect, sample } from '../render-templates/data.js'
import { renderSvgPages } from '../render-templates/layout.js'
import { renderProgressPages } from '../render-templates/progress-layout.js'
import { sampleProfile } from '../render-templates/data.js'
const renderPages = (data, kind, theme, options) => Promise.all(renderSvgPages(data, kind, theme, options).map(source => sharp(Buffer.from(source)).png().toBuffer()))

for (const theme of ['space', 'pixel', 'cream']) test(theme + ': central and migration profiles keep complete, consistent account cards', async () => {
  const profile = { adapter: 'onebot', qq: '12345678', bound: true, central: true, username: '星夜', group: 'vip', accounts: [{ username: '星夜' }, { username: '第二角色' }], pendingLogins: 2,
    game: { found: true, server: '中心生存服', deaths: 0, fishingQuests: 8, onlineMinutes: 1365 } }
  const svg = renderSvgPages(sample(), 'account', theme, { profile })[0]
  for (const label of ['>QQ<', '>12345678<', '第二角色', 'vip', '死亡次数', '钓鱼任务', '待确认登录：2']) assert.ok(svg.includes(label), label)
  assert.doesNotMatch(svg, /账号来源|仅展示当前|密码操作|游戏资料/)
  const password = renderSvgPages(sample(), 'account', theme, { profile: { ...profile, qqLogin: false } })[0]
  assert.doesNotMatch(password, /允许登录|待确认登录|账号来源|仅展示当前|密码操作|游戏资料/)
  const migration = renderSvgPages(sample(), 'account', theme, { profile: { adapter: 'onebot', bound: false, central: true, migrationRequired: true, username: '历史角色' } })[0]
  assert.match(migration, /历史账号待迁入/);assert.match(migration, /无需重新注册/)
  assert.doesNotMatch(migration, /注册新账号|群聊发送「注册/)
  for (const source of [svg, migration]) assert.equal((await sharp(Buffer.from(source)).png().toBuffer()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
})

test('OneBot progress card embeds legacy boss and event icons, status marks, counts and escaped server title', async () => {
  const progress = {
    DownedBossCount: 1, TotalBossCount: 2, DownedBossPercent: 50,
    DownedEventCount: 1, TotalEventCount: 2, DownedEventPercent: 50,
    Bosses: [{ Name: '史莱姆王', Downed: true, KillCount: 3 }, { Name: '克苏鲁之眼', Downed: false }],
    Events: [{ Name: '哥布林军队', Downed: true }, { Name: '血月', Downed: false }],
  }
  const pages = renderProgressPages(progress, '<主服>', 'pixel')
  assert.equal(pages.length, 2)
  const source = pages.join('')
  assert.match(source, /世界进度：&lt;主服&gt;/)
  assert.match(source, /Boss 击杀进度/)
  assert.match(source, /事件进度/)
  assert.match(source, /3 击杀/)
  assert.match(source, /史莱姆王/)
  assert.match(source, /哥布林军队/)
  assert.equal((source.match(/<image href="data:image/g) || []).length, 3)
  for (const page of pages) {
    const image = await sharp(Buffer.from(page)).png().toBuffer()
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    const metadata = await sharp(image).metadata()
    assert.equal(metadata.width, 960)
    assert.ok(metadata.height <= 1280)
  }
})
test('only chosen themes 2/3/4 are available and theme 3 is default', () => {
  assert.deepEqual(
    themes.map((value) => value.number),
    [2, 3, 4],
  )
  assert.equal(defaults().theme, 'pixel')
  assert.equal(defaults().enabled, true)
  assert.throws(() => validate({ theme: 'forest' }), { status: 400 })
  assert.throws(() => validate({ enabled: 'true' }), { status: 400 })
})
test('public game addresses require an explicit safe game endpoint', () => {
  for (const value of [
    'play.example.com:7777',
    '203.0.113.20:7777',
    '[2001:db8::1]:7777',
    '',
  ])
    assert.equal(validate({ addresses: { a: value } }).addresses.a, value)
  for (const value of [
    'http://private:7878/?token=secret',
    'admin:secret@host:7777',
    'x:99999',
    'x:0',
    'x:7777/path',
    'x:7777\n',
  ])
    assert.throws(() => validate({ addresses: { a: value } }), { status: 400 })
})
test('all-server collection ignores disabled servers, preserves zero and unknown, and never publishes REST hosts or tokens', async () => {
  const listed = [
      { id: 'a', name: '<生存服>' },
      { id: 'b', name: '建筑服' },
      { id: 'c', name: '停用', enabled: false },
      { id: 'd', name: '空服' },
    ],
    calls = []
  const result = await collect(
    {
      servers: {
        list: async () => listed,
        getRaw: (id) => ({
          id,
          host: 'private-host',
          port: 7878,
          token: 'secret-token',
        }),
      },
      tshock: {
        fetchFor: async (raw, route, params, options) => {
          calls.push([raw.id, route, options.timeoutMs])
          if (raw.id === 'b') throw Error('secret-token')
          return {
            ok: true,
            data: {
              players:
                raw.id === 'd'
                  ? []
                  : [
                      { name: 'A&B' },
                      { nickname: '月见草' },
                      { name: '不在线', active: false },
                    ],
            },
          }
        },
      },
    },
    { a: '203.0.113.20:7777' },
  )
  assert.equal(result.rows.length, 3)
  assert.equal(result.rows[0].players.length, 2)
  assert.equal(result.rows[1].available, false)
  assert.equal(result.rows[2].available, true)
  assert.deepEqual(result.rows[2].players, [])
  assert.equal(result.rows[0].address, '203.0.113.20:7777')
  assert.equal(result.rows[1].address, '未配置游戏地址')
  assert.equal(calls.length, 3)
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-host|secret-token|7878|不在线/,
  )
  assert.match(
    renderSvgPages(result, 'players', 'pixel').join(''),
    /&lt;生存服&gt;/,
  )
  assert.match(renderSvgPages(result, 'players', 'pixel').join(''), /A&amp;B/)
})
for (const theme of ['space', 'pixel', 'cream'])
  test(
    theme +
      ': both message types render real PNG and every player survives pagination',
    async () => {
      for (const kind of ['servers', 'players']) {
        const images = await renderPages(sample(), kind, theme)
        assert.equal(images.length, 1)
        assert.equal(
          images[0].subarray(0, 8).toString('hex'),
          '89504e470d0a1a0a',
        )
        const metadata = await sharp(images[0]).metadata()
        assert.equal(metadata.width, 960)
        assert.ok(metadata.height <= 1280)
      }
      const data = sample('long'),
        pages = renderSvgPages(data, 'players', theme)
      assert.ok(pages.length > 1)
      const source = pages.join('')
      for (const row of data.rows)
        for (const name of row.players) assert.ok(source.includes(name), name)
      assert.match(source, / · 续/)
      assert.match(source, /DEMO/)
      const longNames = sample()
      longNames.rows[0].players = Array.from(
        { length: 60 },
        (_, i) =>
          '超长名字'.repeat(28) + '玩家编号' + String(i).padStart(3, '0'),
      )
      const tallPages = renderSvgPages(longNames, 'players', theme)
      assert.ok(tallPages.length > 1)
      for (const page of tallPages)
        assert.ok(Number(/height="(\d+)"/.exec(page)[1]) <= 1280)
      for (let i = 0; i < 60; i++)
        assert.ok(
          tallPages.join('').includes('玩家编号' + String(i).padStart(3, '0')),
        )
      assert.match(
        renderSvgPages(sample('partial'), 'players', theme).join(''),
        /仅统计已响应服务器/,
      )
      assert.match(
        renderSvgPages(sample('empty'), 'players', theme).join(''),
        /暂无在线玩家/,
      )
      assert.match(
        renderSvgPages(
          { rows: [], generatedAt: new Date().toISOString() },
          'servers',
          theme,
        ).join(''),
        /暂无可用服务器/,
      )
    },
  )

for (const theme of ['space', 'pixel', 'cream']) test(theme + ': home is 16:9 and account cards distinguish real binding and missing game data', async () => {
  const data = sample('partial')
  const [image] = await renderPages(data, 'home', theme, { botStatus: { connected: true } })
  const size = await sharp(image).metadata()
  assert.equal(size.width, 960); assert.equal(size.height, 540)
  assert.match(renderSvgPages(data, 'home', theme, { botStatus: { connected: false } })[0], /机器人未连接/)
  for (const scenario of ['normal', 'empty', 'partial', 'long']) {
    const profile = sampleProfile(scenario), source = renderSvgPages(data, 'account', theme, { profile })[0]
    assert.doesNotMatch(source, /绑定状态：|身份中心|你的游戏身份|TSWEB|1\/1/)
    assert.match(source, /演示数据 DEMO/)
    assert.match(source, scenario === 'empty' ? /未绑定/ : scenario === 'partial' ? /等待游戏内验证/ : /已绑定/)
    const [account] = await renderPages(data, 'account', theme, { profile })
    const dimensions = await sharp(account).metadata()
    assert.ok(dimensions.height >= 287 && dimensions.height <= 1280)
  }
  const offline = renderSvgPages(data, 'account', theme, { profile: { bound: true, username: '<角色&名字>', game: null } })[0]
  assert.match(offline, /&lt;角色&amp;名字&gt;/)
  assert.match(offline, /暂不可用/)
  assert.match(offline, /未获取/)
  const missingCharacter = renderSvgPages(data, 'account', theme, { profile: { bound: true, username: '已绑定但尚未进服', boundAt: '2025-01-02T12:00:00+08:00', game: { found: false, server: '一服', group: '不应展示的默认组', deaths: 999, fishingQuests: 888, onlineMinutes: 60 } } })[0]
  assert.match(missingCharacter, /未获取/)
  assert.doesNotMatch(missingCharacter, /游戏资料|尚无角色资料/)
  assert.match(missingCharacter, /1 小时 0 分钟/)
  assert.match(missingCharacter, /2025/)
  assert.doesNotMatch(missingCharacter, /不应展示的默认组|>999<|>888</)
  assert.throws(() => renderSvgPages(data, 'account', theme), /需要真实绑定状态/)
})
