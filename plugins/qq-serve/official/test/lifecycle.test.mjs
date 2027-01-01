import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply, inject } from '../index.js'

class Platform {
  connections = new Set()
  replies = []
  createBot() {
    const platform = this, handlers = new Map()
    return {
      on: (name, fn) => handlers.set(name, fn),
      off: (name, fn) => { if (handlers.get(name) === fn) handlers.delete(name) },
      start(signal) {
        platform.connections.add(this)
        return new Promise(resolve => {
          this.finish = () => { platform.connections.delete(this); resolve() }
          signal.addEventListener('abort', this.finish, { once: true })
        })
      },
      stop() { this.finish?.() },
      send: async payload => { platform.replies.push(payload) },
      emit: (name, ...args) => handlers.get(name)?.(...args),
    }
  }
  async command(id, content = '<@!9000000007> /help') {
    await Promise.all([...this.connections].map(bot => bot.emit('message', {}, {
      kind: 'group', messageId: id, senderId: 'user', groupOpenid: 'group', content,
      replyTarget: { scope: 'group', targetId: 'group', msgId: id },
    })))
  }
}

test('four real Cordis enable/disable cycles keep exactly one bot and one reply per typed command', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-cordis-lifecycle-'))
  const ctx = new Context(), app = express(), platform = new Platform(), managers = []
  ctx.provide('webServer', { app })
  ctx.provide('auth', { access: { policyApp: () => app } })
  ctx.provide('paths', { dataOf: () => directory })
  let fork
  t.after(async () => {
    await fork?.dispose()
    for (const manager of managers) await manager.dispose()
    await fs.rm(directory, { recursive: true, force: true })
  })
  for (let cycle = 0; cycle < 4; cycle++) {
    fork = await ctx.plugin({ name: `qq-lifecycle-${cycle}`, inject, apply })
    const manager = ctx.qqOfficial.manager
    managers.push(manager)
    manager.createBot = async () => platform.createBot()
    if (!cycle) await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-only' } })
    await manager.start()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(platform.connections.size, 1, `cycle ${cycle}: only current instance receives commands`)
    const before = platform.replies.length
    await platform.command(`input-${cycle}`)
    assert.equal(platform.replies.length - before, 1)
    assert.match(platform.replies.at(-1).content, /使用帮助/)
    await fork.dispose()
    assert.equal(manager.disposed, true)
    assert.equal(manager.current, null)
    assert.equal(platform.connections.size, 0)
    await platform.command(`after-disable-${cycle}`)
    assert.equal(platform.replies.length, before + 1)
  }
})

test('business commands resolve optional services through the real Cordis context', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-cordis-query-'))
  const ctx = new Context(), app = express(), platform = new Platform(), calls = []
  ctx.provide('webServer', { app }); ctx.provide('auth', { access: { policyApp: () => app } }); ctx.provide('paths', { dataOf: () => directory })
  const raw = { id: 'real-context-server', name: '真实上下文', enabled: true, token: 'private-token' }
  ctx.provide('servers', { list: async () => [raw], getRaw: () => raw })
  ctx.provide('tshock', { fetchFor: async (server, endpoint) => {
    calls.push([server.id, endpoint])
    return { ok: true, status: 200, data: { status: '200', playercount: 2, maxplayers: 8, world: '真实服务世界' } }
  } })
  const fork = await ctx.plugin({ name: 'qq-query-context', inject, apply })
  t.after(async () => { await fork.dispose(); await fs.rm(directory, { recursive: true, force: true }) })
  const manager = ctx.qqOfficial.manager; manager.createBot = async () => platform.createBot()
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-only' } })
  await manager.start(); await new Promise(resolve => setImmediate(resolve))
  await platform.command('context-query', '<@!9000000007> /server 1')
  assert.deepEqual(calls, [['real-context-server', '/v2/server/status']])
  assert.match(platform.replies[0].content, /真实服务世界/)
  assert.match(platform.replies[0].content, /2 \/ 8/)
  assert.equal(JSON.stringify(platform.replies).includes('private-token'), false)
})
