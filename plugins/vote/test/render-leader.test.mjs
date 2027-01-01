import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { buildVotePages, voteDesigns } from '../render.js'

const themes = { mist: 'paper', space: 'orbit', pixel: 'grove', cream: 'ticket' }
const now = Date.parse('2026-11-07T08:00:00Z')
function round(options, mine = {}) {
  return { title: '最高分样式验收', status: 'closed', options, maxVotesPerUser: 3, baseWeight: 1, allowProposals: true,
    my: { votedOptions: [], votesLeft: 2, proposalsLeft: 1, weight: 1, myProposals: 0, ...mine } }
}
const option = (id, score, votes = 1) => ({ id, text: `选项 ${id}`, score, votes, type: 'preset' })
function cards(svg) {
  const anchors = [...svg.matchAll(/<g data-option-index="(\d+)"[^>]*>/g)]
  return anchors.map((a, i) => ({ index: Number(a[1]), content: svg.slice(a.index, anchors[i + 1]?.index ?? svg.length) }))
}

test('finished rounds highlight the highest weighted score in every theme without reordering options', async () => {
  for (const [theme, design] of Object.entries(themes)) {
    const data = round([option('a', 4, 40), option('b', 8, 2), option('c', 3, 30)])
    const svg = buildVotePages({ result: { round: data }, theme, now }).pages.join('')
    assert.deepEqual(cards(svg).map(c => c.index), [1, 2, 3])
    const leader = cards(svg).filter(c => /data-leading="true"/.test(c.content))
    assert.equal(leader.length, 1); assert.equal(leader[0].index, 2)
    assert.match(leader[0].content, /data-leader-badge="true"/); assert.match(leader[0].content, />最高分<\/text>/)
    assert.ok(leader[0].content.includes(`stroke="${voteDesigns[design].leaderLine}"`))
    assert.ok(leader[0].content.includes(`fill="${voteDesigns[design].leaderBg}"`))
    const meta = await sharp(await sharp(Buffer.from(svg)).png().toBuffer()).metadata()
    assert.equal(meta.width, 960); assert.ok(meta.height <= 3600)
  }
})

test('ongoing rounds never highlight a leader in queries, votes or proposals, including ties and later pages', () => {
  for (const [theme, design] of Object.entries(themes)) {
    for (const patch of [{}, { endAt: new Date(now + 1).toISOString() }, { endAt: 'invalid' }]) {
      for (const action of ['list', 'cast', 'propose']) {
        const options = Array.from({ length: 25 }, (_, i) => option(String(i + 1), i > 22 ? 100 : i + 1))
        const data = { ...round(options, { votedOptions: ['25'] }), status: 'open', ...patch }
        const svg = buildVotePages({ theme, now, optionsPerPage: 6, action,
          result: { round: data, castOption: options[24], option: options[24], weight: 1 } }).pages.join('')
        assert.doesNotMatch(svg, /data-leading="true"|data-leader-badge="true"|>最高分<\/text>|>并列最高<\/text>/)
        assert.ok(!svg.includes(voteDesigns[design].leaderLine))
        assert.equal((svg.match(/data-vote-check="true"/g) || []).length, 1)
        if (action === 'cast') assert.match(svg, /\+1 分/)
        if (action === 'propose') assert.match(svg, /提案已加入/)
      }
    }
    const missingStatus = { ...round([option('a', 8)]), status: undefined }
    assert.doesNotMatch(buildVotePages({ theme, now, result: { round: missingStatus } }).pages.join(''), /data-leading="true"/)
  }
})

test('leader visibility follows the render clock at the deadline and explicit close or archive state', () => {
  for (const theme of Object.keys(themes)) {
    const data = { ...round([option('a', 8), option('b', 3)]), status: 'open', endAt: new Date(now).toISOString() }
    const render = (round, clock = now) => buildVotePages({ theme, now: clock, result: { round } }).pages.join('')
    assert.doesNotMatch(render(data, now - 1), /data-leading="true"|data-leader-badge="true"/)
    assert.match(render(data), /data-leader-badge="true"/)
    assert.match(render(data, now + 1), /data-leader-badge="true"/)
    for (const patch of [{ status: 'closed' }, { closedAt: new Date(now - 1000).toISOString() }, { archived: true }]) {
      const svg = render({ ...data, endAt: new Date(now + 60000).toISOString(), ...patch })
      assert.match(svg, /data-leader-badge="true"/)
      assert.match(svg, /已结束|已归档/)
    }
  }
})

test('all positive ties are marked, while all-zero or invalid scores have no artificial leader', () => {
  for (const theme of Object.keys(themes)) {
    const svg = buildVotePages({ theme, now, result: { round: round([option('a', 8), option('b', 8), option('c', 2)]) } }).pages.join('')
    assert.equal((svg.match(/data-leading="true"/g) || []).length, 2)
    assert.equal((svg.match(/>并列最高<\/text>/g) || []).length, 2)
    for (const options of [[], [option('a', 0), option('b', 0)], [option('a', NaN), option('b', Infinity)], [option('a', -1)]]) {
      const zero = buildVotePages({ theme, now, result: { round: round(options) } }).pages.join('')
      assert.doesNotMatch(zero, /data-leading="true"|data-leader-badge="true"/)
    }
    const precise = buildVotePages({ theme, now, result: { round: round([option('a', 2.5001), option('b', 2.5002)]) } }).pages.join('')
    assert.equal(cards(precise).filter(c => /data-leading="true"/.test(c.content))[0].index, 2, 'compare actual scores rather than rounded display values')
  }
})

test('leader treatment coexists with voted checks, operation background and option-local proposal feedback', () => {
  for (const [theme, design] of Object.entries(themes)) {
    const options = [option('a', 8), option('b', 3)]
    const data = round(options, { votedOptions: ['a', 'b'] })
    const svg = buildVotePages({ theme, now, action: 'cast', result: { round: data, castOption: options[0], weight: 1 } }).pages.join('')
    const leading = cards(svg)[0].content
    assert.match(leading, /data-current="true" data-voted="true" data-leading="true"/)
    assert.match(leading, /data-vote-check="true"/); assert.match(leading, /\+1 分/)
    assert.ok(leading.includes(`fill="${voteDesigns[design].opBg}"`))
    assert.equal((svg.match(/data-vote-check="true"/g) || []).length, 2)
    const proposed = buildVotePages({ theme, now, action: 'propose', result: { round: data, option: options[0], existing: true } }).pages.join('')
    assert.match(cards(proposed)[0].content, /提案已存在/)
    assert.match(cards(proposed)[0].content, /data-leader-badge="true"/)
    assert.doesNotMatch(svg, /官方选项|此前已投|本次新增/)
  }
})

test('leaders are computed across the whole round, including later pages and anonymous public results', () => {
  for (const theme of Object.keys(themes)) {
    const options = Array.from({ length: 45 }, (_, i) => option(String(i + 1), i + 1))
    const data = round(options); delete data.my
    const { pages } = buildVotePages({ theme, now, optionsPerPage: 6, result: { round: data } })
    assert.equal(pages.length, 8)
    assert.equal((pages.join('').match(/data-leading="true"/g) || []).length, 1)
    assert.match(pages.at(-1), /data-option-index="45" data-current="false" data-voted="false" data-leading="true"/)
    assert.doesNotMatch(pages[0], /data-leader-badge="true"/)
    assert.doesNotMatch(pages.join(''), /data-vote-check="true"/)
  }
})
