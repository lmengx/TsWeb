import { randomUUID } from 'node:crypto'

export class DimensionChannels {
  constructor(policy, { now = Date.now } = {}) { this.policy = policy; this.now = now; this.seen = new Map(); this.limits = new Map() }
  route({ id = randomUUID(), source, name, text, verified = true, sessionId }) {
    if (typeof id !== 'string' || id.length > 128 || typeof text !== 'string' || !text.trim() || text.length > 500 || /^[/.]/.test(text.trim()) || /[\x00-\x1f\x7f]/.test(text)) return []
    const now = this.now(), policy = this.policy()
    for (const [id, at] of this.seen) if (at + 60000 <= now) this.seen.delete(id)
    if (this.seen.has(id)) return []
    this.seen.set(id, now); if (this.seen.size > 10000) this.seen.delete(this.seen.keys().next().value)
    if (!verified) {
      if (!policy.unverifiedChat || !sessionId) return []
      const bucket = this.limits.get(sessionId), active = bucket && bucket.at + 60000 > now
      if (active && bucket.count >= policy.chatRate || !active && policy.chatRate === 0) return []
      this.limits.set(sessionId, { at: active ? bucket.at : now, count: active ? bucket.count + 1 : 1 })
      if (this.limits.size > 10000) this.limits.delete(this.limits.keys().next().value)
    }
    const destinations = new Set(), messages = []
    for (const channel of policy.channels) {
      if (!verified && !policy.unverifiedChannels.includes(channel.id)) continue
      const member = channel.members.find(m => m.targetId === source)
      if (!member) continue
      for (const target of channel.members) {
        if (target.targetId === source && source !== '$mainCity' && verified || destinations.has(target.targetId)) continue
        destinations.add(target.targetId)
        messages.push({ id, targetId: target.targetId, channelId: channel.id, color: verified ? 'FFFFFF' : 'FF3333', text: `${member.prefix}${name}${verified || name.endsWith('（未验证）') ? '' : '（未验证）'}: ${text}${member.suffix}` })
      }
    }
    return messages
  }
  release(sessionId) { this.limits.delete(sessionId) }
}
