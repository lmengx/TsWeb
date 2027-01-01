import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleVoteCommand } from '../votes.js'
import sharp from 'sharp'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { VoteStore } from '../../../vote/service.js'
import { registerBot } from '../../../vote/bot.js'
import { buildVotePages } from '../../../vote/render.js'

test('text replies display public proposal authors and keep anonymous identity hidden when images fail', async () => {
  const sent = []
  const round = { id: 'r1', title: '提案人显示', status: 'open', options: [
    { text: '绑定玩家', type: 'custom', proposerDisplay: 'Alice', votes: 2, score: 2 },
    { text: '未绑定玩家', type: 'custom', proposer: 'qq:123456', votes: 1, score: 1 },
    { text: '仅QQ', type: 'custom', proposerQq: '654321', votes: 0, score: 0 },
    { text: '匿名内容', type: 'custom', anonymous: true, proposer: 'private-account', proposerDisplay: 'private-name', proposerQq: '998877', votes: 0, score: 0 },
    { text: '旧提案', type: 'custom', votes: 0, score: 0 },
    { text: '预设内容', type: 'preset', votes: 0, score: 0 },
  ] }
  for (const present of [undefined, async () => { throw new Error('renderer unavailable') }]) {
    const capability = { meta: { present } }
    const bind = { capabilities: { get: () => capability }, invoke: async () => ({ round }) }
    await handleVoteCommand(bind, { user_id: 123456 }, '投票', ['提案人显示'], async message => sent.push(message))
    const text = sent.at(-1)
    assert.match(text, /绑定玩家 · 2 票 \/ 2 分 · 提案人：Alice/)
    assert.match(text, /未绑定玩家 · 1 票 \/ 1 分 · 提案人：QQ 123456/)
    assert.match(text, /仅QQ · 0 票 \/ 0 分 · 提案人：QQ 654321/)
    assert.match(text, /匿名内容 · 0 票 \/ 0 分 · 匿名提案/)
    assert.match(text, /旧提案 · 0 票 \/ 0 分 · 提案人：未记录/)
    assert.equal((text.match(/提案人：/g) || []).length, 4)
    assert.doesNotMatch(text, /private-account|private-name|998877|qq:/)
  }
})

test('old-style participation and proposal commands select explicit rounds without guessing or repeating writes', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vote-old-commands-'))
  const store = new VoteStore({ dir, identity: async () => null }), capabilities = new Map(), calls = [], sent = []
  const bind = {
    capabilities,
    registerCapability(name, handler, meta) { capabilities.set(name, { handler, meta }); return () => capabilities.delete(name) },
    invoke(name, input) { calls.push(name); return capabilities.get(name).handler(input) },
  }
  const off = registerBot(bind, store, async () => null)
  t.after(async () => { off(); await store.dispose(); await rm(dir, { recursive: true, force: true }) })
  const event = { user_id: 123456 }, send = value => sent.push(value)
  const first = await store.create({ title: '地图 类型', options: ['普通', '专家'], allowUnbound: true, allowProposals: true, maxVotesPerUser: 2 }, 'test')
  await handleVoteCommand(bind, event, '参与投票', ['1'], send)
  assert.match(sent.at(-1), /投票成功/)
  assert.match(sent.at(-1), /本次投给：1. 普通/)
  assert.equal((await store.read()).votes.length, 1)
  const second = await store.create({ title: '活动 地图', options: ['普通', '专家'], allowUnbound: true, allowProposals: true, maxVotesPerUser: 2 }, 'test')
  await assert.rejects(handleVoteCommand(bind, event, '参与投票', ['2'], send), /多个投票.*投票轮次名/)
  await assert.rejects(handleVoteCommand(bind, event, '投票提案', ['新活动'], send), /多个投票.*投票提案/)
  assert.equal((await store.read()).votes.length, 1)
  calls.length = 0
  await handleVoteCommand(bind, event, '投票', ['活动', '地图', '2'], send)
  assert.deepEqual(calls, ['vote.list', 'vote.cast'])
  assert.match(sent.at(-1), /投票成功/)
  assert.equal((await store.read()).votes.at(-1).roundId, second.id)
  await handleVoteCommand(bind, event, '投票提案', ['地图', '类型', '新的普通图'], send)
  assert.match(sent.at(-1), /提案已提交/)
  assert.ok((await store.list()).find(r => r.id === first.id).options.some(option => option.text === '新的普通图'))
  const before = (await store.read()).votes.length
  await handleVoteCommand(bind, event, '投票', ['活动', '地图'], send)
  assert.equal((await store.read()).votes.length, before, 'round-only query never casts a vote')
  await assert.rejects(handleVoteCommand(bind, event, '投票', ['活动', '地图', '不存在'], send), /未找到选项/)
  assert.equal((await store.read()).votes.length, before)
  const titleWithNumber = await store.create({ title: '活动 地图 1', options: ['A', 'B'], allowUnbound: true }, 'test')
  await handleVoteCommand(bind, event, '投票', ['活动', '地图', '1'], send)
  assert.match(sent.at(-1), /活动 地图 1/)
  assert.equal((await store.read()).votes.length, before, 'exact full title wins over a cast prefix')
  await handleVoteCommand(bind, event, '投票', ['活动', '地图', '1', '2'], send)
  assert.equal((await store.read()).votes.at(-1).roundId, titleWithNumber.id, 'longest round title wins')
})

test('multi-page vote images are sent in one message without repeating the business invocation', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#ffffff' } }).png().toBuffer()
  const sent = []; let calls = 0
  const capability = { meta: { present: async () => ({ images: [png, png, png], text: '投票结果' }) } }
  const bind = { capabilities: { get: () => capability }, invoke: async () => { calls++; return { rounds: [] } } }
  await handleVoteCommand(bind, { user_id: 123456 }, '投票', [], async value => sent.push(value))
  assert.equal(calls, 1); assert.equal(sent.length, 1)
  assert.equal(sent[0].filter(segment => segment.type === 'image').length, 3)
  assert.ok(sent[0].every(segment => segment.type === 'image'), 'image replies contain no separate text segments')
})

test('query, participation and proposal keep instructions and feedback inside images; render failure falls back without another write', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vote-image-reply-'))
  const store = new VoteStore({ dir, identity: async () => null })
  const capabilities = new Map(), sent = [], pages = []
  let invocations = 0, failRendering = false
  const bind = {
    capabilities,
    registerCapability(name, handler, meta) { capabilities.set(name, { handler, meta }); return () => capabilities.delete(name) },
    invoke(name, input) { invocations++; return capabilities.get(name).handler(input) },
  }
  const off = registerBot(bind, store, async () => null, { present: async (result, { action }) => {
    if (failRendering) throw new Error('renderer unavailable')
    const built = buildVotePages({ result, action })
    pages.push(built.pages.join(''))
    assert.equal(built.text, undefined)
    return { images: await Promise.all(built.pages.map(page => sharp(Buffer.from(page)).png().toBuffer())) }
  } })
  try {
    await store.create({ title: '地图 类型', options: ['普通', '专家'], allowUnbound: true, allowProposals: true, maxVotesPerUser: 2, baseWeight: 1 }, 'test')
    for (const [command, args] of [['投票', []], ['参与投票', ['地图', '类型', '1']], ['投票提案', ['地图', '类型', '新活动图']]]) {
      await handleVoteCommand(bind, { user_id: 123456 }, command, args, async message => sent.push(message))
      assert.ok(sent.at(-1).every(segment => segment.type === 'image'))
    }
    assert.match(pages[0], /参与投票 1/)
    assert.match(pages[1], /data-option-index="1" data-current="true" data-voted="true"/)
    assert.match(pages[1], /data-vote-check="true"/)
    assert.equal((pages[1].match(/\+1 分/g) || []).length, 1)
    assert.equal((pages[1].match(/投票成功/g) || []).length, 1)
    assert.doesNotMatch(pages[1], /此前已投|本次投给/)
    assert.match(pages[1], /data-stat="votesLeft" data-value="1"/)
    assert.match(pages[1], /剩余票数/)
    assert.match(pages[1], /参与投票 2/, 'continuation command points at an unselected option')
    assert.match(pages[2], /新活动图/)
    assert.match(pages[2], /data-option-index="3" data-current="true" data-voted="false"/)
    assert.equal((pages[2].match(/提案已加入/g) || []).length, 1)
    assert.ok(pages[2].indexOf('提案已加入') > pages[2].indexOf('data-option-index="3"'))
    assert.equal((pages[2].match(/data-vote-check="true"/g) || []).length, 1)
    assert.doesNotMatch(pages[2], /提案已提交|本次新增|未自动投票|官方选项/)
    assert.equal((await store.read()).votes.length, 1)
    failRendering = true
    await handleVoteCommand(bind, { user_id: 123456 }, '投', ['2'], async message => sent.push(message))
    assert.equal(typeof sent.at(-1), 'string')
    assert.match(sent.at(-1), /投票成功/)
    assert.match(sent.at(-1), /本轮投票额度已用完/)
    assert.doesNotMatch(sent.at(-1), /参与：参与投票/)
    assert.equal((await store.read()).votes.length, 2)
    assert.equal(invocations, 4, 'one business invocation per command, including failed rendering')
  } finally { off(); await store.dispose(); await rm(dir, { recursive: true, force: true }) }
})

test('large vote catalogs produce a bounded overview and unknown commands remain ignored', async () => {
  const sent = [], rounds = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}`, title: `轮次${i}`, status: 'open', options: [{ text: '具体选项' }] }))
  const bind = { capabilities: { get: () => true }, invoke: async () => ({ mode: 'list', rounds }) }
  assert.equal(await handleVoteCommand(bind, { user_id: 123456 }, '投票', [], async text => sent.push(text)), true)
  assert.ok(sent.length <= 3)
  assert.match(sent.join('\n'), /共 1000 轮/)
  assert.doesNotMatch(sent.join('\n'), /轮次20|具体选项/)
  assert.equal(await handleVoteCommand(bind, { user_id: 123456 }, 'toString', [], () => assert.fail('unknown command replied')), false)
})

test('text fallback advertises no participation for ended rounds or disabled proposals', async () => {
  const sent = [], round = { title: '已结束轮次', id: 'r1', status: 'closed', options: [] }
  const bind = { capabilities: { get: () => true }, invoke: async () => ({ mode: 'single', round }) }
  await handleVoteCommand(bind, { user_id: 123456 }, '投票', [], value => sent.push(value))
  assert.match(sent.at(-1), /仅可查看结果/)
  assert.doesNotMatch(sent.at(-1), /参与投票|投票提案/)
  round.status = 'open'; round.allowProposals = false
  await handleVoteCommand(bind, { user_id: 123456 }, '投票', [], value => sent.push(value))
  assert.match(sent.at(-1), /参与投票 选项/)
  assert.doesNotMatch(sent.at(-1), /投票提案/)
})
