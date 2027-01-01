import test from 'node:test'
import assert from 'node:assert/strict'
import { editChatSelection, parseChatText } from '../ui/chat-rich-text.js'
import { gradientPresets } from '../ui/chat-presets.js'

const visible = text => parseChatText(text).map(part => part.type === 'item' ? `ITEM:${part.itemId}` : part.text).join('')

test('gradients interpolate per visible character and preserve adjacent colors and icons', () => {
  const source = '前[c/ffd166:泰拉][i:29]世界后', start = source.indexOf('泰拉'), end = source.indexOf('后')
  const edit = editChatSelection(source, start, end, { gradient: ['#ff0000', '#0000ff'] })
  assert.equal(visible(edit.value), '前泰拉ITEM:29世界后')
  assert.deepEqual(parseChatText(edit.value).filter(p => p.type === 'color').map(p => p.color), ['#ff0000', '#aa0055', '#5500aa', '#0000ff'])
  assert.equal(edit.value.slice(edit.start, edit.end), edit.value.slice(1, -1))
  const colored = '[c/ffd166:前泰拉后]', at = colored.indexOf('泰')
  const partial = editChatSelection(colored, at, at + 2, { gradient: ['#ff0000', '#0000ff'] })
  assert.equal(partial.value, '[c/ffd166:前][c/ff0000:泰][c/0000ff:拉][c/ffd166:后]')
})

test('every named gradient emits real Terraria tags; brackets, emoji and combining characters survive', () => {
  for (const preset of gradientPresets) {
    const edit = editChatSelection('[泰拉]🌳é', 0, 8, { gradient: preset.colors })
    assert.equal(visible(edit.value), '[泰拉]🌳é', preset.name)
    assert.equal(parseChatText(edit.value).filter(p => p.type === 'color').length, 6)
  }
  const original = '[c/ff0000:[泰\\]]', edit = editChatSelection(original, 0, original.length, { gradient: ['#ff0000', '#0000ff'] })
  assert.equal(visible(edit.value), '[泰]')
  assert.equal(visible(editChatSelection('A\\B', 0, 3, { gradient: ['#ff0000', '#0000ff'] }).value), 'A\\B')
  for (const gradient of [[], ['#ffffff'], ['red', '#ffffff']])
    assert.equal(editChatSelection('泰拉', 0, 2, { gradient }), null)
  assert.equal(editChatSelection('[i:29]', 0, 6, { gradient: gradientPresets[0].colors }), null)
  assert.equal(editChatSelection('泰拉', 0, 0, { gradient: gradientPresets[0].colors }), null)
})

test('chat preview follows Terraria non-recursive color tags, escaped brackets and item options', () => {
  const parts = parseChatText('[i/p5,s3:757][c/ffcc66:[大厅\\]] 欢迎')
  assert.equal(parts[0].type, 'item'); assert.equal(parts[0].itemId, 757); assert.equal(parts[0].stack, 3)
  assert.equal(parts[1].type, 'color'); assert.equal(parts[1].text, '[大厅]'); assert.equal(parts[1].color, '#ffcc66')
  assert.equal(parts[2].text, ' 欢迎')
  assert.equal(parseChatText('[c/fff:原版短色值]')[0].color, '#000fff')
  assert.equal(parseChatText('\\[c/ff0000:不解析]')[0].type, 'text')
  assert.equal(parseChatText('[c/not-a-color:保持原文]')[0].text, '[c/not-a-color:保持原文]')
})

test('coloring a selection preserves literal square brackets and adjacent message text', () => {
  const edit = editChatSelection('[大厅] 欢迎', 0, 4, { color: '#FFCC66' })
  assert.equal(edit.value, '[c/ffcc66:[大厅\\]] 欢迎')
  assert.equal(visible(edit.value), '[大厅] 欢迎')
  assert.equal(edit.value.slice(edit.start, edit.end), '[c/ffcc66:[大厅\\]]')
})

test('recoloring a colored word splits existing color runs without nesting Terraria tags', () => {
  const source = '前[c/ff0000:欢迎来到大厅]后', start = source.indexOf('来到')
  const edit = editChatSelection(source, start, start + 2, { color: '#00ff00' })
  assert.equal(edit.value, '前[c/ff0000:欢迎][c/00ff00:来到][c/ff0000:大厅]后')
  assert.equal(visible(edit.value), '前欢迎来到大厅后')
  const recolored = editChatSelection(edit.value, edit.start, edit.end, { color: '#0000ff' })
  assert.equal(recolored.value, '前[c/ff0000:欢迎][c/0000ff:来到][c/ff0000:大厅]后')
})

test('coloring across item tags preserves icons and never wraps them in color markup', () => {
  const source = 'A[i:29]B[c/ff0000:CD]E'
  const edit = editChatSelection(source, 0, source.length, { color: '#00ff00' })
  const parts = parseChatText(edit.value)
  assert.equal(parts.filter(part => part.type === 'item').length, 1)
  assert.ok(parts.filter(part => part.type === 'color').every(part => part.color === '#00ff00'))
  assert.equal(visible(edit.value), 'AITEM:29BCDE')
  assert.equal(editChatSelection('[i:29]', 0, 6, { color: '#ff0000' }), null)
})

test('inserting an icon at the caret inside a color run closes and reopens that color', () => {
  const source = '[c/ffcc66:大厅欢迎]', at = source.indexOf('欢迎')
  const edit = editChatSelection(source, at, at, { insert: '[i:29]' })
  assert.equal(edit.value, '[c/ffcc66:大厅][i:29][c/ffcc66:欢迎]')
  assert.equal(edit.start, edit.end)
  assert.equal(edit.value.slice(0, edit.end), '[c/ffcc66:大厅][i:29]')
})

test('item replacement expands partial icon selections and a caret in tag syntax inserts after it', () => {
  assert.equal(editChatSelection('A[i:29]B', 3, 5, { insert: '[i:757]' }).value, 'A[i:757]B')
  assert.equal(editChatSelection('A[i:29]B', 3, 3, { insert: '[i:757]' }).value, 'A[i:29][i:757]B')
  assert.equal(editChatSelection('欢迎', 0, 0, { color: '#ff0000' }), null)
  assert.equal(editChatSelection('欢迎', 0, 2, { color: '#f00' }), null)
})

test('bracket escapes, emoji boundaries and trailing backslashes survive toolbar edits', () => {
  const source = '[c/ff0000:[大厅\\]]', bracket = source.indexOf('\\]') + 1
  const edit = editChatSelection(source, bracket, bracket + 1, { color: '#00ff00' })
  assert.equal(visible(edit.value), '[大厅]')
  assert.equal(parseChatText(edit.value).at(-1).color, '#00ff00')
  const path = editChatSelection('path\\', 0, 5, { color: '#ff0000' })
  assert.equal(path.value, '[c/ff0000:path]\\')
  assert.equal(visible(path.value), 'path\\')
  const emoji = editChatSelection('A🌳B', 2, 3, { color: '#ff0000' })
  assert.equal(visible(emoji.value), 'A🌳B')
  assert.equal(parseChatText(emoji.value)[1].text, '🌳')
  assert.equal(parseChatText('[item:29][color/ff0000:红色]')[0].type, 'item')
  assert.equal(parseChatText('[item:29][color/ff0000:红色]')[1].color, '#ff0000')
})
