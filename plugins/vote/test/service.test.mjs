import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { VoteStore, roundStatus } from '../service.js'
import { registerBot } from '../bot.js'
import { CapabilityRegistry } from '../../qq-serve/bind/adapters/registry.js'

const alice = { username: 'Alice', qq: '123456', bound: true }
const guest = { username: 'qq:123456', qq: '123456', bound: false }
async function fixture(t, options = {}) {
  await mkdir('tmp', { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/vote-store-'))
  const store = new VoteStore({ dir, playtime: async () => 60, ...options })
  t.after(async () => { await store.dispose(); await rm(dir, { recursive: true, force: true }) })
  return store
}
const config = overrides => ({ title: '地图类型', options: ['经典', '专家', '大师'], ...overrides })

test('playtime bonuses use one inclusive threshold for new and legacy rules without repricing historical votes', async t => {
  let hours=49.999;
  const store=await fixture(t,{playtime:async()=>hours});
  const round=await store.create(config({maxVotesPerUser:3,weightRules:[{field:'playtime_hours',op:'>',threshold:50,weight:.5}]}),'root');
  assert.equal(round.weightRules[0].op,'>=','legacy API syntax normalizes on write');
  assert.equal((await store.cast(round.id,alice,round.options[0].id)).vote.weight,1);
  hours=50;
  assert.equal((await store.list({identity:alice}))[0].my.weight,1.5,'exact threshold qualifies');
  hours=50.001;
  assert.equal((await store.list({identity:alice}))[0].my.weight,1.5);
  const legacy=JSON.parse(await readFile(store.file,'utf8'));
  legacy.rounds[0].weightRules[0].op='>';
  await writeFile(store.file,JSON.stringify(legacy),'utf8');
  const before=await readFile(store.file,'utf8');
  hours=50;
  const listed=(await store.list({identity:alice}))[0];
  assert.equal(listed.weightRules[0].op,'>=');
  assert.equal(listed.my.weight,1.5);
  assert.equal(await readFile(store.file,'utf8'),before,'read-only normalization does not rewrite existing data');
  await store.cast(round.id,alice,round.options[1].id);
  const saved=await store.read();
  assert.equal(saved.votes[0].weight,1,'historical vote remains unchanged');
  assert.equal(saved.votes[1].weight,1.5,'new vote uses inclusive rule');
  await store.update(round.id,{weightRules:[{field:'playtime_hours',op:'>',threshold:50.5,weight:.75}]},'root');
  hours=50.499;
  assert.equal((await store.list({identity:alice}))[0].my.weight,1);
  hours=50.5;
  assert.equal((await store.list({identity:alice}))[0].my.weight,1.75,'decimal thresholds also include equality');
});

test('bot results carry the full active-round count even when a query selects just one round', async t => {
  const store=await fixture(t), handlers=new Map();
  const off=registerBot({registerCapability(name,handler){handlers.set(name,handler);return()=>handlers.delete(name)}},store,async()=>alice);
  t.after(off);
  const first=await store.create(config({title:'第一轮',allowProposals:true,maxVotesPerUser:2}),'root');
  const second=await store.create(config({title:'第二轮'}),'root');
  const archived=await store.create(config({title:'已归档'}),'root');
  await store.manage(archived.id,'archive','root');
  const input=params=>({principal:{qq:alice.qq},params});
  assert.equal((await handlers.get('vote.list')(input({name:'第一轮'}))).activeRoundCount,2);
  assert.equal((await handlers.get('vote.cast')(input({option:'第一轮 1'}))).activeRoundCount,2);
  await store.manage(second.id,'close','root');
  const only=await handlers.get('vote.list')(input({name:'第一轮'}));
  assert.equal(only.activeRoundCount,1);
  assert.equal(only.round.my.votesLeft,1);
  assert.equal(only.round.my.weight,1);
  assert.equal((await handlers.get('vote.propose')(input({text:'新想法'}))).activeRoundCount,1);
  await store.manage(first.id,'close','root');
  assert.equal((await handlers.get('vote.list')(input({}))).activeRoundCount,0);
});

test('serial writes enforce the same QQ quota across web, bot, binding and concurrent requests', async t => {
  const store = await fixture(t)
  const round = await store.create(config({ maxVotesPerUser: 1 }), 'root')
  const results = await Promise.allSettled([store.cast(round.id, guest, round.options[0].id), store.cast(round.id, alice, round.options[1].id)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal((await store.read()).votes.length, 1)
  const mine = (await store.list({ identity: alice }))[0].my
  assert.equal(mine.votesLeft, 0)
  await assert.rejects(store.cast(round.id, alice, round.options[0].id), /重复/)
})
test('weights accumulate and remain historical snapshots after rule changes', async t => {
  const store = await fixture(t)
  const round = await store.create(config({ maxVotesPerUser: 3, baseWeight: 1.5, weightRules: [
    { field: 'playtime_hours', op: '>', threshold: 50, weight: .5 },
    { field: 'playtime_hours', op: '>=', threshold: 60, weight: 1 },
  ] }), 'root')
  assert.equal((await store.cast(round.id, alice, round.options[0].id)).vote.weight, 3)
  await store.update(round.id, { baseWeight: 2, weightRules: [] }, 'root')
  assert.equal((await store.cast(round.id, alice, round.options[1].id)).vote.weight, 2)
  const state = (await store.list())[0]
  assert.deepEqual(state.options.map(o => o.score), [3, 2, 0])
  await assert.rejects(store.update(round.id, { maxVotesPerUser: 1 }, 'root'), /低于/)
})

test('admin participation counts people once per round across binding and multiple selections', async t => {
  const store = await fixture(t)
  const round = await store.create(config({ maxVotesPerUser: 3 }), 'root')
  await store.cast(round.id, guest, round.options[0].id)
  await store.cast(round.id, alice, round.options[1].id)
  await store.cast(round.id, { username:'Bob', qq:'654321', bound:true }, round.options[0].id)
  const [admin] = await store.list({ admin:true })
  assert.equal(admin.participants, 2)
  assert.equal(admin.options.reduce((n,o) => n+o.votes,0), 3)
  assert.equal((await store.list({ admin:true, detail:round.id })).participants, 2)
  assert.equal((await store.list())[0].participants, undefined)
  await store.manage(round.id, 'removeOption', 'root', round.options[0].id)
  assert.equal((await store.list({ admin:true }))[0].participants, 1)
})
test('unbound users get base weight; missing or partial time data does not silently downgrade bound votes', async t => {
  const store = await fixture(t, { playtime: async () => { throw new Error('unavailable') } })
  const round = await store.create(config({ weightRules: [{ field: 'playtime_hours', op: '>', threshold: 0, weight: 1 }] }), 'root')
  await assert.rejects(store.cast(round.id, alice, round.options[0].id), /unavailable/)
  assert.equal((await store.read()).votes.length, 0)
  assert.equal((await store.list({ identity: alice }))[0].my.weight, null)
  assert.equal((await store.cast(round.id, guest, round.options[0].id)).vote.weight, 1)
  const boundOnly = await store.create(config({ allowUnbound: false }), 'root')
  await assert.rejects(store.cast(boundOnly.id, guest, boundOnly.options[0].id), /绑定/)
})
test('anonymous proposals hide raw identity in every public response, enforce QQ quota and merge duplicates', async t => {
  const store = await fixture(t)
  const round = await store.create(config({ allowProposals: true }), 'root')
  const result = await store.propose(round.id, guest, '新的世界', true)
  assert.equal(result.option.proposer, undefined)
  assert.equal(result.option.proposerQq, undefined)
  const cast = await store.cast(round.id, alice, result.option.id)
  assert.equal(cast.option.proposer, undefined)
  assert.equal(cast.option.proposerQq, undefined)
  assert.equal((await store.read()).audit.find(e => e.action === 'vote.propose').roundId, round.id)
  assert.equal((await store.propose(round.id, alice, '新的世界', false)).existing, true)
  await assert.rejects(store.propose(round.id, alice, '另一张图'), /额度/)
  const pub = JSON.stringify(await store.list())
  assert.equal(pub.includes('123456'), false)
  const detail = await store.list({ admin: true, detail: round.id })
  assert.equal(detail.options.at(-1).proposer, guest.username)
})
test('public proposal responses and bot queries display the proposer consistently without exposing anonymous identities', async t => {
  const store = await fixture(t)
  const round = await store.create(config({ allowProposals: true, maxProposalsPerUser: 3 }), 'root')
  const publicProposal = await store.propose(round.id, alice, '已绑定玩家提案')
  const guestProposal = await store.propose(round.id, guest, '未绑定玩家提案')
  const privateProposal = await store.propose(round.id, alice, '匿名提案', true)
  assert.equal(publicProposal.option.proposerDisplay, 'Alice')
  assert.equal(guestProposal.option.proposerDisplay, 'QQ 123456')
  for (const key of ['proposer', 'proposerQq', 'proposerDisplay']) assert.equal(Object.hasOwn(privateProposal.option, key), false)
  const capabilities = new Map()
  const off = registerBot({ registerCapability(name, handler) { capabilities.set(name, handler); return () => capabilities.delete(name) } }, store, async () => alice)
  t.after(off)
  for (const params of [{}, { name: round.title }]) {
    const result = await capabilities.get('vote.list')({ principal: { qq: alice.qq }, params })
    const visible = result.round || result.rounds[0]
    assert.equal(visible.options.find(o => o.id === publicProposal.option.id).proposerDisplay, 'Alice')
    assert.equal(visible.options.find(o => o.id === guestProposal.option.id).proposerDisplay, 'QQ 123456')
    const anonymous = visible.options.find(o => o.id === privateProposal.option.id)
    for (const key of ['proposer', 'proposerQq', 'proposerDisplay']) assert.equal(Object.hasOwn(anonymous, key), false)
  }
  const cast = await store.cast(round.id, alice, guestProposal.option.id)
  assert.equal(cast.option.proposerDisplay, 'QQ 123456')
})
test('round management closes, archives, restores, removes votes with options, and records audit', async t => {
  const store = await fixture(t)
  const round = await store.create(config(), 'root')
  await store.cast(round.id, alice, round.options[0].id)
  const removed = await store.manage(round.id, 'removeOption', 'root', round.options[0].id)
  assert.equal(removed.removedVotes, 1)
  assert.equal((await store.list({ identity: alice }))[0].my.votesLeft, 1)
  await store.manage(round.id, 'archive', 'root')
  assert.equal((await store.list()).length, 0)
  await assert.rejects(store.cast(round.id, alice, round.options[1].id), /归档/)
  await store.manage(round.id, 'unarchive', 'root')
  await store.manage(round.id, 'close', 'root')
  await assert.rejects(store.manage(round.id, 'addOption', 'root', '旅途'), /锁定/)
  await assert.rejects(store.update(round.id, { endAt: '2099-01-01', baseWeight: 2 }, 'root'), /已结束/)
  await store.update(round.id, { title: '修改说明' }, 'root')
  await store.manage(round.id, 'delete', 'root')
  assert.equal((await store.read()).rounds.length, 0)
  assert.ok((await store.read()).audit.some(e => e.action === 'vote.cast' && e.roundId === round.id))
  assert.equal(roundStatus({ endAt: '2020-01-01' }), 'closed')
})
test('validation rejects duplicate options, bad rules, invalid dates, and non-finite weights without writes', async t => {
  const store = await fixture(t)
  for (const patch of [{ options: ['A', 'a'] }, { options: [] }, { weightRules: [{ field: 'other' }] }, { baseWeight: -1 }, { maxVotesPerUser: 1.5 }, { endAt: 'bad' }]) {
    await assert.rejects(store.create(config(patch), 'root'))
  }
  assert.equal((await store.read()).rounds.length, 0)
})
test('legacy import preserves IDs, historical weights, archived rounds and author visibility; cannot overwrite', async t => {
  const store = await fixture(t)
  const source = { rounds: [{ id: 'old', title: '旧投票', archived: true, options: [{ id: 'a', text: '选项', type: 'custom', proposer: 'qq:123456', anonymous: true }] }], votes: [{ roundId: 'old', optionId: 'a', username: 'qq:123456', qq: '123456', weight: 2.5 }] }
  assert.deepEqual(await store.importData(source, 'root'), { rounds: 1, votes: 1 })
  const r = await store.list({ admin: true, detail: 'old' })
  assert.equal(r.options[0].score, 2.5)
  assert.equal((await store.list()).length, 0)
  await assert.rejects(store.importData(source, 'root'), /仅空/)
})
test('invalid legacy references and corrupt state preserve existing bytes', async t => {
  const store = await fixture(t)
  await assert.rejects(store.importData({ rounds: [], votes: [{ roundId: 'missing' }] }, 'root'), /不存在/)
  await writeFile(store.file, '{broken')
  await assert.rejects(store.create(config(), 'root'), /无法读取/)
  assert.equal(await readFile(store.file, 'utf8'), '{broken')
})
test('failed atomic rename is reported and leaves previous file and vote quota intact', async t => {
  const store = await fixture(t)
  const round = await store.create(config(), 'root')
  const before = await readFile(store.file, 'utf8')
  store.fs.rename = async () => { throw new Error('disk failure') }
  await assert.rejects(store.cast(round.id, alice, round.options[0].id), /保存失败/)
  assert.equal(await readFile(store.file, 'utf8'), before)
})
test('legacy robot commands resolve names/numbers, share web quotas, and unregister cleanly', async t => {
  const store = await fixture(t)
  const registry = new CapabilityRegistry()
  const qq = { registerCapability: registry.register.bind(registry) }
  const off = registerBot(qq, store, async () => alice)
  const r = await store.create(config({ allowProposals: true, maxVotesPerUser: 2 }), 'root')
  assert.equal((await registry.invoke('vote.list', { params: { name: '地图' } })).mode, 'single')
  const cast = await registry.invoke('vote.cast', { principal: { qq: alice.qq }, params: { option: '地图类型 2' } })
  assert.equal(cast.mode, 'voted'); assert.equal(cast.round.my.votesLeft, 1)
  assert.deepEqual(cast.castOption, { id: r.options[1].id, text: r.options[1].text, index: 2 })
  await assert.rejects(store.cast(r.id, alice, r.options[1].id), /重复/)
  const proposal = await registry.invoke('vote.propose', { principal: { qq: alice.qq }, params: { text: '地图类型 活动图' } })
  assert.equal(proposal.mode, 'proposed')
  const own = await registry.invoke('vote.list', { principal: { qq: alice.qq }, params: { name: '地图' } })
  assert.deepEqual(own.round.my.votedOptions, [r.options[1].id])
  assert.equal(own.round.my.myProposals, 1)
  assert.equal(own.viewer.name, alice.username)
  const guest = await registry.invoke('vote.list', { principal: { qq: '654321' }, params: { name: '地图', qq: alice.qq } })
  assert.deepEqual(guest.round.my.votedOptions, [], 'principal takes precedence over supplied QQ')
  assert.equal(guest.round.my.myProposals, 0)
  const anonymous = await registry.invoke('vote.list', { params: { name: '地图' } })
  assert.equal(anonymous.round.my, undefined)
  assert.equal(anonymous.viewer, null)
  assert.equal(registry.findByLegacy('post', '/api/bot/vote-cast').name, 'vote.cast')
  off(); assert.equal(registry.list().length, 0)
  await store.dispose(); await assert.rejects(store.create(config(), 'root'), /停用/)
})
