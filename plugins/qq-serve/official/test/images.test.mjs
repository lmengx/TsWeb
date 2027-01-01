import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import { BotManager } from '../service.js'
import { registerServerCommands } from '../server-commands.js'
import { createBot } from '../engine/sdk.js'
const png = () =>
  sharp({ create: { width: 2, height: 2, channels: 3, background: '#557755' } })
    .png()
    .toBuffer()
test('server list and all-server online use renderer, upload native PNG, and never replay an inbound image request', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qq-image-')),
    handlers = new Map(),
    sent = [],
    uploads = [],
    renders = []
  let now = 10000
  const bot = {
    on: (name, fn) => handlers.set(name, fn),
    off: (name) => handlers.delete(name),
    start: (signal) =>
      new Promise((resolve) => {
        bot.finish = resolve
        signal.addEventListener('abort', resolve, { once: true })
      }),
    stop: () => bot.finish?.(),
    uploadMedia: async (input) => {
      uploads.push(input)
      return { file_info: 'opaque-private-file-info' }
    },
    send: async (value) => {
      sent.push(value)
    },
  }
  const image = await png(),
    renderer = {
      config: { enabled: true },
      render: async (kind) => {
        renders.push(kind)
        return { text: '渲染图', images: [image, image] }
      },
    }
  const services = {
    qqRenderer: renderer,
    servers: {
      list: async () => {
        throw Error('renderer handles collection')
      },
    },
  }
  const manager = new BotManager({
    dataDir: dir,
    now: () => now,
    createBot: async () => bot,
  })
  await manager.load()
  registerServerCommands(manager, { getService: (name) => services[name] })
  t.after(async () => {
    await manager.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await manager.saveConfig({
    expectedRevision: manager.revision,
    config: { appId: '123', appSecret: 'offline-only', responseMode: 'markdown', keyboardMode: 'custom' },
  })
  await manager.start()
  await new Promise((resolve) => setImmediate(resolve))
  const message = {
    kind: 'group',
    messageId: 'message-1',
    senderId: 'member',
    groupOpenid: 'group',
    content: '服务器列表',
    replyTarget: {
      scope: 'group',
      targetId: 'group',
      msgId: 'message-1',
      eventId: 'event-1',
    },
  }
  await handlers.get('message')({}, message)
  await handlers.get('message')({}, message)
  assert.deepEqual(renders, ['servers'])
  assert.equal(uploads.length, 2)
  assert.deepEqual(
    sent.map((value) => value.extra.msg_seq),
    [1, 2, 3],
  )
  assert.ok(
    sent.slice(0, 2).every(
      (value) =>
        value.msgType === 7 &&
        value.media.file_info === 'opaque-private-file-info' &&
        value.extra.event_id === 'event-1',
    ),
  )
  assert.equal(sent[2].msgType, 2)
  assert.equal(sent[2].extra.event_id, 'event-1')
  assert.deepEqual(sent[2].keyboard.content.rows[0].buttons.map(button => button.render_data.label), ['刷新图片', '主菜单'])
  assert.ok(
    uploads.every(
      (value) =>
        value.srvSendMsg === false &&
        value.fileType === 1 &&
        Buffer.isBuffer(value.buffer),
    ),
  )
  now += 2000
  await handlers.get('message')(
    {},
    {
      ...message,
      messageId: 'message-2',
      content: '在线玩家',
      replyTarget: { ...message.replyTarget, msgId: 'message-2' },
    },
  )
  assert.deepEqual(renders, ['servers', 'players'])
  assert.equal(sent.length, 6)
  manager.registerCommand({
    name: 'multipage',
    run: async (context) => {
      await context.reply({ text: '图', images: [image, image] })
      return '后续消息'
    },
  })
  now += 2000
  await handlers.get('message')(
    {},
    {
      ...message,
      messageId: 'message-3',
      content: 'multipage',
      replyTarget: { ...message.replyTarget, msgId: 'message-3' },
    },
  )
  assert.deepEqual(
    sent.slice(-3).map((value) => value.extra.msg_seq),
    [1, 2, 3],
  )
  assert.doesNotMatch(
    JSON.stringify(manager.logs()),
    /opaque-private-file-info|base64|offline-only/,
  )
})
test('real SDK uploads group and private media then preserves caller msg_id/event_id/msg_seq on send', async (t) => {
  const saved = globalThis.fetch,
    calls = []
  globalThis.fetch = async (url, init = {}) => {
    const route = new URL(url).pathname,
      body = JSON.parse(init.body || '{}')
    calls.push({ route, body })
    if (route.endsWith('getAppAccessToken'))
      return Response.json({
        access_token: 'test-only-token',
        expires_in: 7200,
      })
    if (route.endsWith('/files'))
      return Response.json({
        file_info: 'uploaded-info',
        file_uuid: 'uuid',
        ttl: 60,
      })
    if (route.endsWith('/messages')) return Response.json({ id: 'sent' })
    throw Error('Unexpected route ' + route)
  }
  t.after(() => {
    globalThis.fetch = saved
  })
  const bot = createBot({ appId: '123', appSecret: 'offline-secret' }),
    image = await png()
  for (const scope of ['group', 'c2c']) {
    const target = {
      scope,
      targetId: 'target-' + scope,
      msgId: 'source-message',
    }
    const media = await bot.uploadMedia({
      target,
      fileType: 1,
      buffer: image,
      srvSendMsg: false,
    })
    await bot.send({
      target,
      msgType: 7,
      media: { file_info: media.file_info },
      extra: { event_id: 'source-event', msg_seq: 3 },
    })
  }
  const upload = calls.filter((call) => call.route.endsWith('/files'))
  assert.equal(upload.length, 2)
  assert.ok(
    upload.every(
      (call) =>
        call.body.file_type === 1 &&
        call.body.srv_send_msg === false &&
        Buffer.from(call.body.file_data, 'base64').equals(image),
    ),
  )
  const send = calls.filter((call) => call.route.endsWith('/messages'))
  assert.equal(send.length, 2)
  assert.ok(
    send.every(
      (call) =>
        call.body.msg_type === 7 &&
        call.body.msg_id === 'source-message' &&
        call.body.event_id === 'source-event' &&
        call.body.msg_seq === 3,
    ),
  )
  await bot.stop()
})
