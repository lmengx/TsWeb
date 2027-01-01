/**
 * Plugin deployment over the game's existing authenticated REST connection.
 * POST carries upload chunks; the same REST listener's SSE returns inventory/acks.
 * The game never connects back to the panel and no machine callback API is exposed.
 */
import { Service } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'

export const name = 'push-channel'
export const inject = ['servers', 'tshock', 'connection']
export const pushPlugin = { name, inject, apply }
/**
 * TShock 的 REST 监听（HttpServer 库）对请求体有长度上限：`HttpListener.ContentLengthLimit`
 * 与 `Server.MaxContentSize` 默认 64 KiB，超出时**不回响应、直接关闭连接**，Node 侧只会看到
 * undici 的 `fetch failed`。实测该监听对「请求行 + 头 + 体」合计的容忍约 65.3 KB，
 * 65,364 B 的请求体已被掐断、64,964 B 仍能正常返回。
 *
 * 分块是 base64 传输（膨胀 4/3）再加表单字段，所以 48 KiB 原始块会编码成 65,536 字符，
 * 请求体 65,620 B —— 正好越线，于是任何含 DLL 的部署都死在第 0 块（实测 anti-cheat 下发）。
 * 40 KiB 原始块的请求体约 54.7 KB，留约 10 KB 余量。
 */
export const CHUNK_SIZE = 40 * 1024
/** 游戏服 REST 监听能接受的请求体上限（超过即被对端断连），见上。 */
export const UPLOAD_BODY_LIMIT = 64 * 1024
/**
 * 真正允许用到的预算：那个上限是按「请求行 + 头 + 体」合计算的，实测 64,964 B 的体
 * 还能过、65,364 B 就被掐，说明留给体的余量不到 1 KB。这里再退 4 KiB 做安全边界，
 * 避免贴着线发出去正好踩中（错误地在面板侧放行了必然被断连的请求）。
 */
export const UPLOAD_BODY_BUDGET = UPLOAD_BODY_LIMIT - 4 * 1024
const MAX_UPLOAD = 128 * 1024 * 1024

/** HTTP 请求行与请求头的额外开销（实测约 300 B，上限是按体 + 头合起来算的）。 */
const REQUEST_OVERHEAD = 512

/** undici 把传输层错误包成 `TypeError: fetch failed`，真实原因只在 cause 里。 */
function uploadFailure(error) {
  const cause = error?.cause
  const detail = [cause?.code, cause?.message].filter(Boolean).join(' ')
  return new Error(`插件 REST 上传失败：${error?.message || '未知错误'}${detail ? `（${detail}）` : ''}`)
}

export class PushChannelService extends Service {
  constructor(ctx) {
    super(ctx, 'push')
    this.ctx = ctx
    this.pending = new Set()
    this.stopped = false
    this.uploadTimeout = 5 * 60 * 1000
  }

  hasChannel(serverId) { return !!this.session(serverId) }
  session(serverId) { return this.stopped ? null : this.ctx.tshock.getServerInstance(serverId)?.receiverSession || null }
  channelError(serverId) { return this.ctx.tshock.getServerInstance(serverId)?.deploymentError || null }
  count() { return this.ctx.servers.servers.filter(server => this.hasChannel(server.id)).length }

  async send(serverId, event, payload) {
    const sessionId = this.session(serverId)
    if (this.stopped || !sessionId || sessionId !== payload.sessionId) {
      const error = new Error('游戏服没有可用的 REST SSE 部署连接，请确认已更新 TsWebHost')
      error.type = 'no-channel'
      throw error
    }
    const server = this.ctx.servers.getRaw(serverId)
    if (!server) throw new Error('服务器不存在')
    const bytes = Buffer.from(JSON.stringify({ event, payload }))
    if (bytes.length > MAX_UPLOAD) throw new Error('插件部署包超过 128 MiB 上传限制')
    const transferId = randomUUID(), parts = Math.ceil(bytes.length / CHUNK_SIZE)
    const url = new URL('/tsweb/plugins/task', this.ctx.tshock.baseUrl(server))
    url.searchParams.set('token', server.token || '')
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), this.uploadTimeout)
    this.pending.add(controller)
    try {
      for (let part = 0; part < parts; part++) {
        if (this.session(serverId) !== sessionId) throw new Error('REST SSE 连接已更换，停止旧任务上传')
        const form = new URLSearchParams({ sessionId, transferId, part: String(part), parts: String(parts),
          data: bytes.subarray(part * CHUNK_SIZE, (part + 1) * CHUNK_SIZE).toString('base64') })
        const formBody = form.toString()
        const bodyBytes = Buffer.byteLength(formBody)
        // Fail loudly instead of letting the game server close the socket without
        // a response: an oversized body is undetectable from the wire (see CHUNK_SIZE).
        if (bodyBytes + REQUEST_OVERHEAD > UPLOAD_BODY_BUDGET)
          throw new Error(`插件部署分块（${bodyBytes} B）超过游戏服 REST 的请求体预算（${UPLOAD_BODY_BUDGET} B），请调小分块大小`)
        const partTimer = setTimeout(() => controller.abort(), 15000)
        let response, result
        try {
          response = await fetch(url, { method: 'POST', body: formBody, redirect: 'error', signal: controller.signal,
            headers: { 'content-type': 'application/x-www-form-urlencoded' } })
          result = await response.json()
        } catch (error) {
          // Aborts are timeout/dispose signals and must keep their own identity.
          if (error?.name === 'AbortError' || controller.signal.aborted) throw error
          throw uploadFailure(error)
        } finally { clearTimeout(partTimer) }
        if (!response.ok || String(result.status) !== '200')
          throw new Error(`插件 REST 上传失败（${result.status || response.status}）：${result.error || '未知错误'}`)
        if (part === parts - 1 && result.accepted !== true) throw new Error('游戏服未确认接收部署任务')
      }
      return true
    } finally { clearTimeout(deadline); this.pending.delete(controller) }
  }

  install(serverId, { name, version, dlls, hash, taskId, sessionId }) {
    return this.send(serverId, 'plugin.install', { name, version, hash, taskId, sessionId, dlls: dlls || [] })
  }
  unload(serverId, name, task = {}) { return this.send(serverId, 'plugin.unload', { name, ...task }) }
  dispose() {
    this.stopped = true
    for (const request of this.pending) request.abort()
    this.pending.clear()
  }
}

export function apply(ctx) {
  const push = new PushChannelService(ctx)
  ctx.on('host/connected', event => ctx.emit('push/connected', event))
  ctx.on('host/disconnected', event => ctx.emit('push/disconnected', event))
  ctx.on('host/report', report => {
    if (push.session(report.serverId) !== report.sessionId || report.protocol !== 2 || !Array.isArray(report.plugins)
        || report.plugins.length > 1000 || report.plugins.some(plugin => !plugin ||
          typeof plugin.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(plugin.name) ||
          [plugin.runningHash, plugin.installedHash].some(hash => hash != null && !/^[a-f0-9]{64}$/.test(hash)))) return
    return ctx.emit('push/report', report)
  })
  ctx.on('host/ack', ack => {
    if (push.session(ack.serverId) === ack.sessionId) return ctx.emit('push/ack', ack)
  })
  ctx.effect(() => () => push.dispose())
}
