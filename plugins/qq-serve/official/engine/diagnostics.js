import { createHash, randomUUID } from 'node:crypto'

const hash = value => value == null ? undefined : createHash('sha256').update(String(value)).digest('hex').slice(0, 12)

// Observe the actual API boundary, never credentials, identities or text bodies.
// One attempt is one HTTP request; do not retry an ambiguous message delivery.
export function observeMessageRequests(bot, report) {
  const client = bot.messageApi?.client
  if (typeof client?.request !== 'function') throw new Error('QQ SDK HTTP 接口已变化')
  const original = client.request.bind(client)
  client.request = async (token, method, path, body, options) => {
    const match = /^\/v2\/(users|groups)\/([^/]+)\/messages$/.exec(path)
    if (!match || method !== 'POST') return original(token, method, path, body, options)
    const started = Date.now(), requestId = randomUUID().slice(0, 8)
    const details = { requestId, route: match[1] === 'groups' ? 'group/messages' : 'c2c/messages',
      targetFingerprint: hash(match[2]), referenceFingerprint: hash(body.msg_id || body.event_id),
      msgType: body.msg_type, msgSeq: body.msg_seq,
      markdownChars: body.markdown?.content?.length || 0,
      payloadFingerprint: hash(JSON.stringify(body)),
      buttonIds: body.keyboard?.content?.rows.flatMap(row => row.buttons.map(button => button.id)) || [],
    }
    report({ ...details, phase: 'request' })
    try {
      const response = await original(token, method, path, body, options)
      report({ ...details, phase: 'response', durationMs: Date.now() - started,
        replyFingerprint: hash(response?.id) })
      return response
    } catch (error) {
      report({ ...details, phase: 'failure', durationMs: Date.now() - started,
        httpStatus: error.httpStatus, platformCode: error.bizCode })
      throw error
    }
  }
}
