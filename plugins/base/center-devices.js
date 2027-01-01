// The optional 2.0.4 adapter runs only on the trusted panel. No browser-supplied
// device values are forwarded, and an operation is never retried after a write.
async function projection(ctx, user, server, query) {
  const directory = ctx.get?.('dimensionAccounts')
  return directory?.legacyDevices ? directory.legacyDevices(user, server.id, query) : null
}

export async function fillDevices(ctx, user, server, data) {
  const account = (data?.document ?? data)?.account
  const missing = account?.devicesAvailable === false ? [account] :
    (data?.users || []).filter(u => u.DevicesAvailable === false)
  if (!missing.length) return data
  try {
    const rows = await projection(ctx, user, server, account?.username ?? '')
    if (!rows) return data
    const index = new Map(rows.map(row => [row.localId, row]))
    for (const entry of missing) {
      const row = index.get(entry.id ?? entry.ID)
      if (!row || row.name !== (entry.username ?? entry.Username)) continue
      const { uuids } = row, uuid = uuids.at(-1) || ''
      Object.assign(entry, account ? { uuid, uuids, devicesAvailable: true }
        : { UUID: uuid, UUIDs: uuids, DevicesAvailable: true })
    }
  } catch { /* Keep the explicit unavailable state and preserve the rest of the player page. */ }
  return data
}

export async function playerRequest(ctx, user, server, path, params) {
  const operation = path.match(/^\/data\/base\/players\/(ban|timed-ban|ban-scope|duplicateips|allduplicateips)$/)?.[1]
  if (operation) {
    const banning = operation === 'ban' || operation === 'timed-ban'
    // Both preview and execution need the other accounts' device associations.
    const rows = await projection(ctx, user, server, '')
    if (rows) {
      const fields = operation === 'ban-scope' ? { player: params.player } :
        banning ? { player: params.player, reason: params.reason ?? '' } :
        { username: params.username ?? '' }
      if (banning && params.scopeRevision) fields.scopeRevision = params.scopeRevision
      if (operation === 'timed-ban') fields.durationSeconds = params.durationSeconds
      return ctx.tshock.postFor(server, '/data/base/players/center-operation', {
        ...fields, operation, projection: JSON.stringify(rows),
      })
    }
  }
  const result = await ctx.tshock.fetchFor(server, path, params)
  if (result.ok && (path === '/data/base/players/list' || path === '/data/base/players/detail'))
    await fillDevices(ctx, user, server, result.data)
  return result
}
