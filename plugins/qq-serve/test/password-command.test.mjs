import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePasswordCommand } from '../password-command.js'
import { parseCommand } from '../official/commands.js'

test('password parsing accepts omitted Chinese separators and preserves literal password characters', () => {
  for (const name of ['改密码', '修改密码']) {
    for (const gap of ['', ' ', '　', '\t']) {
      const expected = { name, args: ['Ab+/中文改密码123!'] }
      assert.deepEqual(parsePasswordCommand(` /${name}${gap}Ab+/中文改密码123! `), expected)
      assert.deepEqual(parseCommand(`<@!bot_id> /${name}${gap}Ab+/中文改密码123!`), expected)
    }
    assert.deepEqual(parsePasswordCommand(name), { name, args: [] })
    assert.deepEqual(parseCommand(`${name}玩家一 secret123`), { name, args: ['玩家一', 'secret123'] })
  }
  assert.deepEqual(parsePasswordCommand('PASSWORD secret123'), { name: 'password', args: ['secret123'] })
  for (const text of ['password123', 'passwordless', '我想改密码secret123', 'hello 改密码secret123', '']) {
    assert.equal(parsePasswordCommand(text), null)
  }
})
