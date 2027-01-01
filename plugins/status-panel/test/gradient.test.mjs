import assert from 'node:assert/strict'
import test from 'node:test'
import { gradientTemplate, gradientRanges, gradientTargets, renderGradients } from '../ui/gradient.js'

test('gradient preview handles escaped tags, item icons, fixed colors and grapheme clusters', () => {
  const input = String.raw`\<gradient color="#FF0000  00ff00 0000ff">你[i:42][c/008000:é]𠀀\</gradient>`
  assert.equal(renderGradients(input), '[c/ff0000:你][i:42][c/00ff00:e\u0301][c/0000ff:𠀀]')
  assert.equal(renderGradients(gradientTemplate('A[i:42]\\:B', ['00ff00', 'ff00ff'])),
    '[c/00ff00:A][i:42][c/808080::][c/ff00ff:B]')
  assert.deepEqual(gradientRanges(input)[0].colors, ['ff0000', '00ff00', '0000ff'])
})

test('gradient preview handles multiple spans and only recognizes tags in the template', () => {
  const first = gradientTemplate('A', ['123456'])
  const second = gradientTemplate('{name}', ['000000', 'ffffff'])
  const expand = text => text.replace('{name}', '甲乙丙').replace('{player}', first)
  assert.equal(renderGradients(first + second + '{player}', expand),
    '[c/123456:A][c/000000:甲][c/808080:乙][c/ffffff:丙]' + first)
  assert.equal(renderGradients('<gradient color="bad">{name}</gradient>', expand), '<gradient color="bad">甲乙丙</gradient>')
  assert.equal(renderGradients('<gradient color="00ff00">{name}', expand), '<gradient color="00ff00">甲乙丙')
  assert.equal(gradientRanges(first + second).length, 2)
})

test('gradient selection covers entire tokens without crossing or nesting gradients', () => {
  const line = 'hi {PlayerName}[i:42]'
  assert.equal(gradientTargets(line, 4, 6)[0].text, '{PlayerName}')
  assert.equal(gradientTargets(line, 17, 18)[0].text, '[i:42]')
  assert.equal(gradientTargets(line, 5, 5).at(-1).start, 15)
  const span = gradientTemplate('hi', ['abcdef'])
  assert.equal(gradientTargets(span + span, 8, 8)[0].text, 'hi')
  assert.deepEqual(gradientTargets(span + span, 0, span.length + 1), [])
  assert.equal(gradientTargets(span, span.length, span.length).at(-1).start, span.length)
  const bossLine = '[i:1557]进度：{CurrentBossName}[i:{CurrentBossSpawnItemId}]'
  assert.equal(gradientTargets(bossLine, 0, 0)[0].text, '进度：{CurrentBossName}')
})
