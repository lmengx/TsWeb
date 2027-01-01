import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { emit } from './replica.mjs'
const sockets = new Map()
let server
// A spawn can send thousands of short frames in one event-loop turn. Do
// not structured-clone a pooled Buffer (often 8 KiB) for each frame.
let batch = null
export function flush() {
  if (!batch) return
  const { id, parts, length } = batch
  batch = null
  const arg = Buffer.allocUnsafeSlow(length)
  let offset = 0
  for (const part of parts) {
    arg.set(part, offset)
    offset += part.length
  }
  emit({ type: 'io', id, op: 'write', arg }, [arg.buffer])
}
export function createServer() {
  server = new EventEmitter()
  server.listen = (_port, _host, cb) => {
    server.listening = true
    queueMicrotask(() => {
      cb?.()
      server.emit('listening')
    })
  }
  server.close = () => {
    server.listening = false
    server.emit('close')
  }
  return server
}
export class Socket extends EventEmitter {
  constructor(id = randomUUID(), address) {
    super()
    this.id = id
    this.remoteAddress = address
    this.writable = !!address
    this.destroyed = false
    this.writableLength = 0
    if (address) sockets.set(id, this)
  }
  command(op, arg) {
    flush()
    emit({ type: 'io', id: this.id, op, arg })
  }
  connect(port, host, cb) {
    sockets.set(this.id, this)
    this.once('connect', cb)
    this.command('connect', { port, host })
    return this
  }
  setNoDelay() {
    return this
  }
  setTimeout() {
    return this
  }
  pause() {
    this.command('pause')
    return this
  }
  resume() {
    this.command('resume')
    return this
  }
  write(buf) {
    if (!this.writable) return false
    if (batch && (batch.id !== this.id || batch.length + buf.length > 65536)) flush()
    if (!batch) {
      batch = { id: this.id, parts: [], length: 0 }
      queueMicrotask(flush)
    }
    // Some handlers reuse their packet backing storage before the microtask.
    // Take ownership now so a later write cannot mutate a queued frame.
    batch.parts.push(Buffer.from(buf))
    batch.length += buf.length
    return true
  }
  end(buf) {
    if (buf) this.write(buf)
    this.writable = false
    this.command('end')
    return this
  }
  destroy() {
    if (!this.destroyed) {
      this.destroyed = true
      this.writable = false
      if (sockets.has(this.id)) this.command('destroy')
      else queueMicrotask(() => this.emit('close'))
    }
    return this
  }
}
export function ingress({ id, event, arg }) {
  if (event === 'accept') {
    server.emit('connection', new Socket(id, arg))
    return
  }
  const socket = sockets.get(id)
  if (!socket) return
  if (event === 'connect') socket.writable = true
  if (event === 'close') {
    sockets.delete(id)
    socket.destroyed = true
    socket.writable = false
  }
  if (event === 'error' && !socket.listenerCount('error')) return
  if (event === 'data' && socket.destroyed) return
  socket.emit(event, event === 'data' ? Buffer.from(arg) : arg)
}
