import { QQBot } from '@tencent-connect/qqbot-nodejs'
import { GatewayConnection } from '@tencent-connect/qqbot-nodejs/protocol'

// Pinned SDK 1.0.5 drops the envelope's id before emitting an interaction.
// payload.id authorizes a passive reply; payload.d.id acknowledges the click.
// Keep the two distinct. Override per instance, without patching global SDK state
// or node_modules. The integration test exercises the actual WebSocket decoder.
export class EventIdGateway extends GatewayConnection {
  handleDispatch(payload) {
    if (payload.d && typeof payload.d === 'object' && typeof payload.id === 'string') {
      payload = { ...payload, d: { ...payload.d,
        gatewayEventId: payload.id.length <= 512 ? payload.id : undefined } }
    }
    return super.handleDispatch(payload)
  }
}

export class EventIdBot extends QQBot {
  async getGroupInfo(groupId) {
    const token = await this.tokenManager.getAccessToken(this.creds.appId, this.creds.clientSecret)
    return this.apiClient.request(token, 'GET', `/v2/groups/${encodeURIComponent(groupId)}/info`)
  }
  async listJoinRequests(groupId) {
    const token = await this.tokenManager.getAccessToken(this.creds.appId, this.creds.clientSecret)
    return this.apiClient.request(token, 'GET', `/v2/groups/${encodeURIComponent(groupId)}/join_request_list`)
  }
  async approveJoinRequest(groupId, memberId, body) {
    const token = await this.tokenManager.getAccessToken(this.creds.appId, this.creds.clientSecret)
    return this.apiClient.request(token, 'POST', `/v2/groups/${encodeURIComponent(groupId)}/approval_join_request/${encodeURIComponent(memberId)}`, body)
  }
  async startWebSocket(signal) {
    if (typeof this.initToken !== 'function' || typeof GatewayConnection.prototype.handleDispatch !== 'function') throw new Error('QQ SDK 网关接口已变化，请更新事件 ID 适配层')
    await this.initToken(signal)
    if (signal.aborted) return
    this.gateway = new EventIdGateway({
      account: this.account, abortSignal: signal, log: this.logger, userAgent: this.userAgent,
      intents: this.opts.intents, reconnect: this.opts.reconnect, session: this.opts.sessionPersistence,
      getAccessToken: () => this.tokenManager.getAccessToken(this.creds.appId, this.creds.clientSecret),
      clearTokenCache: () => this.tokenManager.clearCache(this.creds.appId),
      getGatewayUrl: () => this.messageApi.getGatewayUrl(this.creds),
      onReady: data => { void this.emit('ready', data) },
      onResumed: data => { void this.emit('resumed', data) },
      onError: error => { void this.emit('error', error) },
      onDisconnected: event => { void this.emit('disconnected', event) },
      onMessage: message => this.handleInboundMessage(message),
      onInteraction: event => {
        const context = { bot: this, event, state: {}, receivedAt: Date.now() }
        void this.emit('interaction', context, event)
      },
      onRawEvent: (eventType, data) => {
        void this.emit('rawEvent', { bot: this, eventType, data, state: {}, receivedAt: Date.now() })
      },
    })
    await this.gateway.start()
  }
}
