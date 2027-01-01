/**
 * 主体登记表测试：原子落盘、并发串行、损坏拒绝
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { REJECT, SubjectStore, subjectKey } from '../identity/index.js'

const APPID = '102000000'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'tsweb-subjects-'))
  const file = join(dir, 'identity-subjects.json')
  return { dir, file, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

const ROW = {
  platform: 'qq-official',
  botId: APPID,
  sceneKey: 'GROUP000000000000000000000000000',
  subject: 'OPENID00000000000000000000000000',
  qq: '10001',
  username: '小明',
}

test('绑定后重新加载仍然存在', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new SubjectStore({ file })
    await store.load()
    await store.bind(ROW)
    assert.equal(store.size, 1)

    const again = new SubjectStore({ file })
    await again.load()
    const row = again.get(ROW)
    assert.equal(row.qq, '10001')
    assert.equal(row.username, '小明')
    assert.equal(row.proof, 'panel')
  } finally {
    await cleanup()
  }
})

test('并发绑定不会互相覆盖（写入串行）', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new SubjectStore({ file })
    await store.load()
    const rows = Array.from({ length: 8 }, (_, i) => ({
      ...ROW,
      sceneKey: `GROUP00000000000000000000000000${i}`,
      subject: `OPENID0000000000000000000000000${i}`,
    }))
    await Promise.all(rows.map((r) => store.bind(r)))

    const reloaded = new SubjectStore({ file })
    await reloaded.load()
    assert.equal(reloaded.size, rows.length)
    for (const r of rows) assert.ok(reloaded.get(r), `缺少 ${subjectKey(r)}`)
  } finally {
    await cleanup()
  }
})

test('文件损坏时拒绝加载，且不覆盖原始字节', async () => {
  const { file, cleanup } = await fixture()
  try {
    await writeFile(file, '{ not json', 'utf8')
    const store = new SubjectStore({ file })
    await assert.rejects(store.load(), (err) => err.code === REJECT.MALFORMED)
    assert.equal(await readFile(file, 'utf8'), '{ not json')
  } finally {
    await cleanup()
  }
})

test('未加载就绑定会报错（不隐式建空表）', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new SubjectStore({ file })
    await assert.rejects(async () => store.bind(ROW), (err) => err.code === REJECT.MALFORMED)
  } finally {
    await cleanup()
  }
})

test('字段校验：非法 QQ / 空角色 / 非法主体都被拒绝', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new SubjectStore({ file })
    await store.load()
    await assert.rejects(store.bind({ ...ROW, qq: 'abc' }), (err) => err.code === REJECT.MALFORMED)
    await assert.rejects(store.bind({ ...ROW, username: '  ' }), (err) => err.code === REJECT.MALFORMED)
    await assert.rejects(store.bind({ ...ROW, subject: '短' }), (err) => err.code === REJECT.MALFORMED)
    // qq 允许为空：官方通道可能只登记到角色
    const okRow = await store.bind({ ...ROW, qq: '' })
    assert.equal(okRow.qq, '')
  } finally {
    await cleanup()
  }
})

test('同一主体在不同群是不同行（主体键含场景）', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new SubjectStore({ file })
    await store.load()
    await store.bind({ ...ROW, qq: '10001', username: '小明' })
    await store.bind({ ...ROW, sceneKey: 'GROUP1111111111111111111111111111', qq: '10002', username: '小李' })
    assert.equal(store.size, 2)
    assert.equal(store.get(ROW).username, '小明')
    assert.equal(store.list({ username: '小李' }).length, 1)
    assert.equal(store.findByQq('10002').length, 1)
  } finally {
    await cleanup()
  }
})

test('解绑', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new SubjectStore({ file })
    await store.load()
    await store.bind(ROW)
    assert.equal(await store.unbind(ROW), true)
    assert.equal(await store.unbind(ROW), false)
    const reloaded = new SubjectStore({ file })
    await reloaded.load()
    assert.equal(reloaded.size, 0)
  } finally {
    await cleanup()
  }
})
