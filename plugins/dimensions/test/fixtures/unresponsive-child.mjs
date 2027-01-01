let pings = 0
process.on('message', request => {
  if (request.method === 'ping' && ++pings > 1) return
  if (request.method === 'stop') { process.exit(0); return }
  process.send({ kind: 'response', id: request.id, ok: true, result: {} })
})
process.on('disconnect', () => process.exit(0))
