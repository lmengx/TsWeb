// Sandbox only. Keep the unmodified TSWeb host and all its test HTTP routes local.
import http from 'node:http'
const listen = http.Server.prototype.listen
http.Server.prototype.listen = function (port, cb) {
  if (port !== Number(process.env.TSWEB_PORT) || typeof cb !== 'function') throw Error('unexpected lab listener')
  return listen.call(this, port, '127.0.0.1', cb)
}
await import('../src/index.js')
