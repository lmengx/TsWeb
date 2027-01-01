export function parseIdentifier(value) {
  const identifier = String(value ?? "")
  const lower = identifier.toLowerCase()
  if (lower.startsWith("ip:")) return { type: "IP", value: identifier.slice(3) }
  if (lower.startsWith("uuid:")) return { type: "UUID", value: identifier.slice(5) }
  if (lower.startsWith("acc:") || lower.startsWith("acc："))
    return { type: "账户", value: identifier.slice(4) }
  return { type: "未知", value: identifier || "-" }
}

// Base and AntiCheat write all identifiers with the same start and expiry.
// Tickets may be reused on renewal, so their order/adjacency is irrelevant.
export function groupBans(rows) {
  const buckets = new Map()
  const records = rows.map(row => {
    const target = parseIdentifier(row.identifier)
    const member = { ...row, target }
    if (!Number.isFinite(row.startMs) || (!row.permanent && !Number.isFinite(row.endMs)) ||
        !row.operator || row.ticket == null || target.type === "未知" || !target.value)
      return { member }
    // 整组逐票解封的实际结束时间各异。按原期限和解封人合并，单票明细保留各自时间。
    const key = JSON.stringify([row.startMs, row.releasedBy ? row.originalEndMs : row.endMs,
      row.permanent, row.expired, row.operator, row.reason, row.releasedBy])
    if (!buckets.has(key)) buckets.set(key, { members: [], accounts: 0 })
    const bucket = buckets.get(key)
    if (target.type === "账户") bucket.accounts++
    bucket.members.push(member)
    return { member, bucket }
  })
  const groups = []
  for (const { member, bucket } of records) {
    // Keep ambiguous batches separate, in the original list order.
    if (!bucket || bucket.accounts > 1 || bucket.members.length === 1) {
      groups.push({ ...member, members: [member], summary: "" })
      continue
    }
    if (bucket.members[0] !== member) continue
    const accounts = bucket.members.filter(m => m.target.type === "账户")
    const ips = bucket.members.filter(m => m.target.type === "IP")
    const uuids = bucket.members.filter(m => m.target.type === "UUID")
    const members = [...accounts, ...ips, ...uuids]
    const summary = [ips.length && ips.length + " IP", uuids.length && uuids.length + " UUID"]
      .filter(Boolean).join(" · ")
    const group = { ...members[0], members, summary }
    if (group.releasedBy) group.releasedAt = members.reduce((latest, m) => Math.max(latest, m.releasedAt), 0)
    groups.push(group)
  }
  return groups
}
