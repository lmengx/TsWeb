// One outstanding destination per session. A repeated command joins the
// existing result. Never replay a request against a different session ID.
const conflict = (message) => Object.assign(Error(message), { status: 409 })
export class TransferGate {
  constructor(limit = 10) {
    this.limit = limit
  }
  #waiting = new Map()
  #running = new Map()
  #closed = false
  get queued() {
    return this.#waiting.size
  }
  get running() {
    return this.#running.size
  }
  close() {
    this.#closed = true
  }
  cancel(sessionId, message = '玩家已离线') {
    const row = this.#waiting.get(sessionId)
    if (!row) return
    this.#waiting.delete(sessionId)
    row.reject(conflict(message))
  }
  rejectAll(message) {
    for (const id of this.#waiting.keys()) this.cancel(id, message)
  }
  submit(data, execute) {
    const { sessionId, targetId } = data ?? {}
    if (
      !sessionId ||
      !targetId ||
      typeof sessionId !== 'string' ||
      typeof targetId !== 'string' ||
      sessionId.length > 128 ||
      targetId.length > 128
    )
      return Promise.reject(conflict('缺少会话或目标世界'))
    const existing = this.#running.get(sessionId) ?? this.#waiting.get(sessionId)
    if (existing)
      return existing.targetId === targetId
        ? existing.promise
        : Promise.reject(conflict('已有切服请求，请等待完成'))
    if (this.#waiting.size >= 1024) return Promise.reject(conflict('更新队列已满，请稍后再试'))
    const row = { targetId, ...Promise.withResolvers() }
    row.start = () => {
      this.#running.set(sessionId, row)
      const finish = (fn, value) => {
        this.#running.delete(sessionId)
        fn(value)
        this.pump()
      }
      try {
        Promise.resolve(execute()).then(
          (v) => finish(row.resolve, v),
          (e) => finish(row.reject, e),
        )
      } catch (e) {
        finish(row.reject, e)
      }
    }
    this.#waiting.set(sessionId, row)
    this.pump()
    return row.promise
  }
  pump() {
    while (!this.#closed && this.#running.size < this.limit && this.#waiting.size) {
      const [id, row] = this.#waiting.entries().next().value
      this.#waiting.delete(id)
      row.start()
    }
  }
  open() {
    const count = this.queued
    this.#closed = false
    this.pump()
    return count
  }
}
