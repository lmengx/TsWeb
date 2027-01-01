// EventSource 会在连接中断后重连。限制单个客户端等待鉴权和写出的数据量，
// 不让慢客户端拖住其他客户端，也不为每条待发消息同时启动一次鉴权。
const MAX_PENDING_BYTES = 2 * 1024 * 1024
const MAX_PENDING_EVENTS = 512
const DRAIN_TIMEOUT_MS = 30_000

export function eventFrame(event, payload, permission) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
  return { data, bytes: Buffer.byteLength(data), permission, serverId: payload.id ?? payload.serverId }
}

export class EventStream {
  constructor(res, auth, token, clients) {
    this.res = res
    this.auth = auth
    this.token = token
    this.clients = clients
    this.queue = []
    this.bytes = 0
    this.running = false
    this.closed = false
    this.onDrain = () => {
      clearTimeout(this.timer)
      this.timer = null
      this.flush()
    }
    res.once('close', () => this.close())
    res.once('error', () => this.close(true))
    if (res.destroyed || res.writableEnded) this.close()
    else clients.add(this)
  }

  send(frame) {
    if (this.closed) return
    if (this.res.destroyed || this.res.writableEnded) return this.close()
    // 单帧本身超限不代表客户端积压，跳过该帧，保留后续推送。
    if (frame.bytes > MAX_PENDING_BYTES) return
    if (this.queue.length >= MAX_PENDING_EVENTS ||
        this.bytes + this.res.writableLength + frame.bytes > MAX_PENDING_BYTES) {
      return this.close(true)
    }
    this.queue.push(frame)
    this.bytes += frame.bytes
    if (!this.running && !this.timer) this.flush()
  }

  async flush() {
    this.running = true
    try {
      while (this.queue.length) {
        const frame = this.queue[0]
        // 出队时校验，排队期间撤权或会话过期也不会收到消息。
        const user = await this.auth.authenticateToken(this.token)
        if (this.closed || this.res.destroyed || this.res.writableEnded) return this.close()
        this.queue.shift()
        this.bytes -= frame.bytes
        const access = this.auth.access
        if (frame.permission && !access.authorize(user, access.action(frame.permission), frame.serverId)) continue
        if (!this.res.write(frame.data)) {
          this.res.once('drain', this.onDrain)
          this.timer = setTimeout(() => this.close(true), DRAIN_TIMEOUT_MS)
          this.timer.unref()
          break
        }
      }
    } catch {
      this.close(true)
    } finally {
      this.running = false
    }
  }

  close(force = false) {
    if (this.closed) return
    this.closed = true
    this.clients.delete(this)
    clearTimeout(this.timer)
    this.res.off('drain', this.onDrain)
    this.queue.length = this.bytes = 0
    if (force || this.res.writableNeedDrain) this.res.destroy()
    else if (!this.res.destroyed && !this.res.writableEnded) this.res.end()
  }
}
