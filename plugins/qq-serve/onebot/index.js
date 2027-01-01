import { collect } from '../render-templates/data.js'
import { onlinePages } from '../online.js'
import { onebotHelp, helpText } from '../help.js'
import { renderHelp } from '../help-cache.js'
import { Service } from '@deepseek-ai/cordis'
import { randomInt } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { OneBotClient } from './client.js'
import { OneBotEvents } from './events.js'
import { handleVoteCommand } from './votes.js'
import { composeReplyImages } from './reply-images.js'
import { behaviorDefaults, normalizeBehavior } from './behavior-config.js'
import { drawOnlineLottery } from './lottery.js'
import { renderFeedbackPages } from '../render-templates/layout.js'
import { dimensionAccounts, dimensionCommand, dimensionProfile, migrationHint } from '../dimensions.js'
import { isPasswordCommand, parsePasswordCommand } from '../password-command.js'

import accessContract from './access.js'

// 合并后本目录由 ../index.js 组合根以 applyOnebot(ctx, deps) 装配。
// name/inject 与无 deps 的单域装配仅为测试与旧调用保留。
export const name = 'onebot-bridge'
export const inject = ['webServer', 'auth', 'paths', 'qqBind', 'servers', 'tshock']
function domainDeps(ctx) {
  return {
    app: ctx.auth.access.policyApp(ctx.webServer.app, accessContract, ctx),
    dataDir: ctx.paths.dataOf('onebot-bridge'),
    serve: (() => { try { return ctx.get('qqServe') } catch { return null } })(),
  }
}

const defaults = () => ({ enabled: false, endpoint: '', accessToken: '', webhookToken: '', botQq: '', allowTransfer: true, behavior: behaviorDefaults() })
const transferAlphabet = '.-_|\\/'
const transferCodePattern = /^[.\-_|\\/]{20}$/
const eventText = event => Array.isArray(event.message) ? event.message.filter(x => x.type === 'text').map(x => x.data?.text || '').join('') : String(event.raw_message || event.message || '').replace(/\[CQ:at,qq=\d+\]/g, '')
const eventCommand = event => parsePasswordCommand(eventText(event))?.name ?? eventText(event).trim().replace(/^\/?/, '').split(/\s+/)[0].toLowerCase()
function transferCode() {
  // Six base-6 digits hold a compact seconds counter; 14 independent random
  // digits distinguish requests. Time is never used to match platform events.
  let stamp = Math.floor(Date.now() / 1000) % (6 ** 6), prefix = ''
  for (let i = 0; i < 6; i++) { prefix = transferAlphabet[stamp % 6] + prefix; stamp = Math.floor(stamp / 6) }
  return prefix + Array.from({ length: 14 }, () => transferAlphabet[randomInt(6)]).join('')
}
function normalize(patch, base = defaults()) {
  const out = { ...base }
  out.behavior = normalizeBehavior(patch.behavior, base.behavior)
  if (patch.enabled !== undefined) out.enabled = patch.enabled === true
  if (patch.allowTransfer !== undefined) out.allowTransfer = patch.allowTransfer !== false
  for (const key of ['endpoint', 'accessToken', 'webhookToken', 'botQq']) if (patch[key] !== undefined) out[key] = String(patch[key] || '').trim().slice(0, 512)
  return out
}

class OneBotBridge extends Service {
  constructor(ctx, configFile) {
    super(ctx, 'onebotBridge')
    this.configFile = configFile; this.config = defaults(); this.pending = new Map()
    this.seen = new Map(); this.queues = new Map(); this.mode = 'onebot'; this.disposed = false
    this.events = new OneBotEvents({ onEvent: event => this.handleEvent(event), onStatus: state => {
      if (state.connected !== this.connected) {
        this.connected = state.connected
        console.log(`[qq_serve] OneBot ${state.connected ? '已连接，QQ ' + state.qq : '未连接'}`)
        if (state.connected) void this.groups()?.refreshNumeric({ force: true })
      }
    } })
  }
  async load() {
    await mkdir(path.dirname(this.configFile), { recursive: true })
    let qqServe = null
    try { qqServe = this.ctx.get('qqServe') } catch {}
    const canonical = qqServe?.config?.onebot
    try {
      const stored = JSON.parse(await readFile(this.configFile, 'utf8'))
      this.config = normalize(canonical || stored)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      this.config = normalize(canonical || {})
      await this.save()
    }
    if (qqServe?.config?.mode) this.config.enabled = ['onebot', 'hybrid'].includes(qqServe.config.mode)
  }
  async save() {
    await writeFile(this.configFile, JSON.stringify(this.config, null, 2) + '\n', { mode: 0o600 })
    // 合并后模式域是唯一配置源：本域保存后同步回 qqServe，避免两份配置互相覆盖。
    // 单域装配/测试里可能只有占位属主（没有 config/save），此时只落本域文件。
    let qqServe = null
    try { qqServe = this.ctx.get('qqServe') } catch {}
    if (qqServe?.config && typeof qqServe.save === 'function') {
      qqServe.config.onebot = { ...this.config }
      await qqServe.save()
    }
  }
  publicConfig() { return { ...this.config, accessToken: this.config.accessToken ? '***已设置***' : '', webhookToken: this.config.webhookToken ? '***已设置***' : '' } }
  setEnabled(enabled) { this.configure({ enabled: Boolean(enabled) }) }
  configure(value) {
    if (this.disposed) return
    this.config = normalize(value, this.config)
    this.mode = value.mode || this.mode
    if (!this.config.enabled || this.mode !== 'hybrid' || !this.config.allowTransfer) this.pending.clear()
    this.events.configure(this.config)
  }
  status() { return { enabled: this.config.enabled, configured: Boolean(this.config.endpoint), pendingTransfers: this.pending.size, ...this.events.state } }
  dispose() { this.disposed = true; this.events.stop(); this.pending.clear(); this.seen.clear() }
  client() { return new OneBotClient({ endpoint: this.config.endpoint, token: this.config.accessToken }) }
  groups() { try { return this.ctx.get('qqServe')?.groups || null } catch { return null } }
  privateCommand(event) { return isPasswordCommand(eventCommand(event)) || !!dimensionAccounts(this.ctx) && ['允许登录', '确认登录', 'login-requests'].includes(eventCommand(event)) }
  groupAllowed(event) {
    if (event?.message_type === 'private') return this.privateCommand(event)
    return event?.message_type === 'group' && (!this.groups() || this.groups().allowsNumeric(event.group_id))
  }
  groupId(groupOpenid) { return this.groups()?.groupOf(String(groupOpenid || '')) || '' }
  beginTransfer({ identity, groupOpenid }) {
    if (this.disposed || !this.config.enabled || this.mode !== 'hybrid' || !this.config.allowTransfer) throw Object.assign(new Error('OneBot 身份补全未启用。'), { status: 503, publicMessage: 'OneBot 身份补全未启用。' })
    for (const [key, value] of this.pending) if (value.expiresAt <= Date.now()) this.pending.delete(key)
    const key = `${identity.appId}:${identity.subject}`
    if (this.pending.get(key)?.completing) throw Object.assign(new Error('转移正在完成。'), { publicMessage: '绑定转移正在完成，请稍后查看结果。' })
    if (this.pending.size >= 100 && !this.pending.has(key)) throw Object.assign(new Error('待处理请求已满。'), { publicMessage: '请稍后再试。' })
    const groupId = this.groupId(groupOpenid)
    if (!groupId) throw Object.assign(new Error('官方群与 OneBot 群尚未自动关联。'), { status: 400, publicMessage: '该群正在等待双端消息自动关联，请稍后重试。' })
    if (!this.groups()?.allowsNumeric(groupId)) throw Object.assign(new Error('该群未启用。'), { status: 403, publicMessage: '管理员尚未启用该群。' })
    let code
    do { code = transferCode() } while ([...this.pending.values()].some(item => item.code === code))
    const expiresAt = Date.now() + 5 * 60_000
    this.pending.set(key, { key, identity, groupOpenid: String(groupOpenid), groupId, code, expiresAt })
    return { code, expiresAt }
  }
  async handleEvent(event) {
    if (this.disposed || !this.config.enabled) return { ok: true, ignored: true }
    const self = this.config.botQq || this.events.state.qq
    if (self && event?.self_id && String(event.self_id) !== String(self)) return { ok: true, ignored: true }
    this.groups()?.observeNumericMembership(event, self)
    const welcome = event?.post_type === 'notice' && event.notice_type === 'group_increase'
    if (!welcome && (event?.post_type !== 'message' || !['group', 'private'].includes(event.message_type) || (event.message_type === 'private' && !this.privateCommand(event)))) return { ok: true, ignored: true }
    if (!welcome && event.message_id == null) return { ok: true, ignored: true }
    if (event.message_type === 'group') this.groups()?.observeNumeric(event)
    const id = JSON.stringify([event.self_id || self, welcome ? 'join' : event.message_type, event.group_id || '', event.user_id, welcome ? event.time : event.message_id])
    const time = Date.now()
    for (const [key, expires] of this.seen) if (expires <= time) this.seen.delete(key)
    if (this.seen.has(id)) return { ok: true, duplicate: true }
    if (this.seen.size >= 5000) this.seen.delete(this.seen.keys().next().value)
    this.seen.set(id, time + 5 * 60_000)
    const user = String(event.user_id || '')
    if (this.queues.size >= 100 && !this.queues.has(user)) return { ok: false, error: '正在处理其他消息，请稍后再试' }
    const generation = this.events.generation
    const queued = (this.queues.get(user) || Promise.resolve()).catch(() => {}).then(() => generation === this.events.generation ? this.processEvent(event) : { ok: true, ignored: true })
    this.queues.set(user, queued)
    try { return await queued } finally { if (this.queues.get(user) === queued) this.queues.delete(user) }
  }
  async processEvent(event) {
    if (this.disposed || !this.config.enabled) return { ok: true, ignored: true }
    if (event.post_type === 'notice') return this.handleWelcome(event)
    if (!this.groupAllowed(event)) return { ok: true, ignored: true }
    const text = eventText(event)
    const password = parsePasswordCommand(text)
    if (event.message_type === 'group' && this.config.behavior.recallPasswordEnabled && password?.args.length) return this.handlePasswordRecall(event)
    const match = /^\s*\/?绑定转移\s+([.\-_|\\/]{20})\s*$/.exec(text)
    if (match && event.message_type === 'group') return this.handleTransferEvent(event, match[1])
    if (this.mode === 'hybrid') {
      const parsed = text.trim().replace(/^\//, '').split(/\s+/), service = dimensionAccounts(this.ctx)
      if (service && ['允许登录', '确认登录', 'login-requests'].includes(parsed[0])) {
        let reply
        try { reply = await dimensionCommand(service, { provider: 'onebot', subject: String(event.user_id) }, parsed[0], parsed.slice(1)) }
        catch (error) { reply = error.publicMessage || error.message }
        return this.client().sendMessage(event.message_type === 'group' ? { group_id: event.group_id } : { user_id: String(event.user_id) }, reply)
      }
      return { ok: true, ignored: true }
    }
    // 旧版中文长指令允许紧接参数；只匹配明确前缀，避免短别名吞掉普通聊天。
    const clean = text.trim().replace(/^\/?/, '')
    const compactVote = /^(参与投票|投票提案)([\s\S]*)$/.exec(clean)
    const command = password ? [password.name, ...password.args] : compactVote ? [compactVote[1], ...compactVote[2].trim().split(/\s+/).filter(Boolean)] : clean.split(/\s+/)
    if (!command[0]) return { ok: true, ignored: true }
    return this.handleCommand(event, command[0].toLowerCase(), command.slice(1))
  }
  activeGroupFeature(event, generation, key) {
    return !this.disposed && this.config.enabled && ['onebot', 'hybrid'].includes(this.mode) &&
      generation === this.events.generation && this.config.behavior[key] &&
      /^[0-9]{5,15}$/.test(String(event.group_id || '')) && /^[0-9]{5,15}$/.test(String(event.user_id || '')) &&
      this.groupAllowed({ ...event, message_type: 'group' })
  }
  async handleWelcome(event) {
    const generation = this.events.generation
    if (String(event.user_id) === String(this.config.botQq || this.events.state.qq) || !this.activeGroupFeature(event, generation, 'welcomeEnabled')) return { ok: true, ignored: true }
    await this.client().sendGroupMessage(event.group_id, [
      { type: 'at', data: { qq: String(event.user_id) } },
      { type: 'text', data: { text: ' ' + this.config.behavior.welcomeText } },
    ])
    return { ok: true, welcomed: true }
  }
  async handlePasswordRecall(event) {
    const generation = this.events.generation
    if (!this.activeGroupFeature(event, generation, 'recallPasswordEnabled')) return { ok: true, ignored: true }
    let recalled = false
    try { await this.client().deleteMessage(event.message_id); recalled = true }
    catch { this.ctx.logger?.warn?.('[qq-serve] 群密码消息撤回未确认，请检查机器人群管理员权限') }
    if (!this.activeGroupFeature(event, generation, 'recallPasswordEnabled')) return { ok: true, ignored: true }
    await this.client().sendGroupMessage(event.group_id, [
      { type: 'at', data: { qq: String(event.user_id) } },
      { type: 'text', data: { text: recalled ? ' 已撤回含密码的消息。请私信机器人发送“改密码 新密码”；本次没有修改密码。' : ' 未能确认撤回，请自行撤回刚才的消息，并检查机器人群管理员权限。请私信机器人改密码；本次没有修改密码。' } },
    ])
    return { ok: true, recalled }
  }
  async handleTransferEvent(event, rawCode) {
    if (!this.groupAllowed(event)) return { ok: true, ignored: true }
    if (!this.config.enabled || this.mode !== 'hybrid' || !this.config.allowTransfer || event.message_type !== 'group' || !transferCodePattern.test(rawCode)) return { ok: true, ignored: true }
    const groupId = String(event.group_id || ''), code = rawCode
    const item = [...this.pending.values()].find(x => x.groupId === groupId && x.code === code && x.expiresAt > Date.now())
    if (!item || item.claiming || item.claimedQq) return { ok: true, ignored: true }
    const userId = String(event.user_id || '')
    if (!/^\d{5,15}$/.test(userId)) return { ok: true, ignored: true }
    item.claiming = true
    try {
      const member = await this.client().getGroupMemberInfo(groupId, userId)
      if (String(member?.user_id || '') !== userId) throw new Error('OneBot 返回的 QQ 身份不一致')
      if (!this.activeTransfer(item)) return { ok: true, ignored: true }
      item.claimedQq = userId; item.nickname = member?.card || member?.nickname || ''
      return await this.completeTransfer(item)
    } finally { item.claiming = false }
  }
  activeTransfer(item) {
    return !this.disposed && this.config.enabled && this.mode === 'hybrid' && this.config.allowTransfer &&
      this.groups()?.allowsNumeric(item.groupId) === true &&
      this.pending.get(item.key) === item && item.expiresAt > Date.now() && this.groupId(item.groupOpenid) === item.groupId
  }
  async observeOfficialTransfer({ identity, code, groupOpenid, context }) {
    const key = `${identity.appId}:${identity.subject}`, item = this.pending.get(key)
    if (!item || !this.activeTransfer(item) || item.code !== code || item.groupOpenid !== String(groupOpenid || ''))
      throw Object.assign(new Error('绑定转移编码无效或已过期。'), { publicMessage: '绑定转移编码无效或已过期，请重新打开“绑定转移”菜单。' })
    if (!item.officialContext) item.officialContext = context
    return this.completeTransfer(item)
  }
  async completeTransfer(item) {
    if (!this.activeTransfer(item) || item.completing) return { ok: true, ignored: true }
    if (!item.officialContext || !item.claimedQq) return { ok: true, awaitingPeer: true }
    item.completing = true
    let reply, completed = false
    try {
      const qqBind = this.ctx.get('qqBind')
      await qqBind.enrichOfficialIdentity({ identity: item.identity, qq: item.claimedQq, nickname: item.nickname })
      completed = true
      reply = { text: `绑定转移成功\nQQ：${item.claimedQq}\n已关联原角色与官方 OpenID，原有凭据保持不变。`, buttons: [] }
    } catch (error) {
      reply = { text: `绑定转移未完成\n${error.publicMessage || '请管理员检查绑定记录，重新打开绑定转移菜单后重试。'}`, buttons: [] }
    } finally {
      if (this.pending.get(item.key) === item) this.pending.delete(item.key)
    }
    if (!this.disposed && !item.officialContext.signal?.aborted) await item.officialContext.reply(reply).catch(() => {})
    return { ok: true, completed }
  }
  async sendPasswordFeedback(event, message, active) {
    const qq = String(event.user_id), groups = this.groups(), client = this.client()
    // Private events do not identify a trusted source group. Use the enabled
    // group list and verify membership, as the legacy adapter did.
    for (const row of groups?.snapshot().groups || []) {
      if (!active()) return
      if (!/^[0-9]{5,15}$/.test(row.id) || !groups.allowsNumeric(row.id)) continue
      let member
      try { member = await client.call('get_group_member_info', { group_id: row.id, user_id: qq, no_cache: true }) }
      catch { continue }
      if (!active()) return
      if (String(member?.user_id || '') !== qq || !groups.allowsNumeric(row.id)) continue
      const content = Array.isArray(message) ? message : [{ type: 'text', data: { text: ' ' + message } }]
      // Once a send is attempted, an uncertain result must not trigger another
      // group/private delivery or execute the password change again.
      return client.sendMessage({ group_id: row.id }, [{ type: 'at', data: { qq } }, ...content])
    }
    if (active()) return client.sendMessage({ user_id: qq }, message)
  }
  async handleCommand(event, command, args) {
    if (!this.groupAllowed(event)) return { ok: true, ignored: true }
    if (event.message_type === 'private' && !isPasswordCommand(command) && !['允许登录', '确认登录', 'login-requests'].includes(command)) return { ok: true, ignored: true }
    const generation = this.events.generation
    const qq = String(event.user_id || '')
    if (!/^\d{5,15}$/.test(qq)) return { ok: true, ignored: true }
    const target = event.message_type === 'group' ? { group_id: event.group_id } : { user_id: qq }
    const privatePasswordReply = event.message_type === 'private' && isPasswordCommand(command)
    let sendAttempted = false
    const active = () => !this.disposed && this.config.enabled && this.mode !== 'hybrid' && generation === this.events.generation && this.groupAllowed(event)
    const send = async (content, feedback) => {
      if (!active() || sendAttempted) return
      if (privatePasswordReply && typeof content === 'string') {
        const redact = value => args.reduce((text, secret) => secret ? text.split(secret).join('[已隐藏]') : text, value)
        content = redact(content)
        if (feedback?.name) feedback = { ...feedback, name: redact(feedback.name) }
      }
      let message = content, renderer
      try { renderer = this.ctx.get('qqRenderer') } catch {}
      if (renderer?.config?.enabled) {
        let images = []
        try {
          images = Array.isArray(content) ? content.filter(segment => segment.type === 'image').map(segment => { const file = segment.data?.file || ''; return file.startsWith('base64://') ? Buffer.from(file.slice(9), 'base64') : null }).filter(Boolean) : []
          if (!images.length) {
            for (const page of renderFeedbackPages(content, renderer.config.theme, feedback)) images.push(await renderer.rasterize(page))
          }
          let output = images
          try { output = await composeReplyImages(images) } catch { this.ctx.logger?.warn?.('[qq-serve] 图片合并失败，保留全部原始页面') }
          message = output.map(image => ({ type: 'image', data: { file: 'base64://' + image.toString('base64') } }))
        } catch {
          // Incomplete rasterization retains the complete original response.
          this.ctx.logger?.warn?.('[qq-serve] 反馈图片生成失败，已回退完整文字')
        }
      }
      if (!active() || sendAttempted) return
      sendAttempted = true
      if (privatePasswordReply) return this.sendPasswordFeedback(event, message, active)
      return this.client().sendMessage(target, message)
    }
    const render = async (kind, options) => {
      let renderer
      try { renderer = this.ctx.get('qqRenderer') } catch {}
      if (!renderer?.config?.enabled) return null
      try { return await renderer.render(kind, options) }
      catch { this.ctx.logger?.warn?.('[qq-serve] 图片渲染失败，已回退文字'); return null }
    }
    if (['菜单', 'menu', '帮助', '测试', 'ping'].includes(command)) return { ok: true, ignored: true }
    const bind = this.ctx.qqBind
    if (!bind) return send('QQ 绑定服务尚未启用。')
    await bind.ready
    if (!this.groupAllowed(event) || generation !== this.events.generation) return { ok: true, ignored: true }
    const saveNickname = async () => {
      const nickname = String(event.sender?.nickname || '').trim()
      if (nickname && bind.nicknames?.saveNicknames) await bind.nicknames.saveNicknames([{ qq, nickname }], { source: 'onebot' }).catch(() => {})
    }
    try {
      const dimension = dimensionAccounts(this.ctx)
      if (dimension) {
        let feedback
        const result = await dimensionCommand(dimension, { provider: 'onebot', subject: qq }, command, args, {
          onFeedback: value => { feedback = value }, privateMessage: event.message_type === 'private',
          legacyBindingName: isPasswordCommand(command) ? bind.ledger?.getByQq(qq)?.username : '' })
        if (result !== null) return send(result, feedback)
      }
      if (command === '在线抽奖') {
        if (!this.config.behavior.lotteryEnabled) return send('在线抽奖未开启，请管理员在 OneBot 设置中启用。', { title: '在线抽奖未开启', notice: true })
        const authorized = async () => {
          if (!this.config.behavior.lotteryAdminsOnly) return true
          try {
            const member = await this.client().call('get_group_member_info', { group_id: event.group_id, user_id: event.user_id, no_cache: true })
            return String(member?.user_id) === qq && ['owner', 'admin'].includes(member?.role)
          } catch { return false }
        }
        if (!await authorized()) return send('在线抽奖仅允许群主或管理员发起，当前身份未通过核验。', { title: '无法发起抽奖', tip: '仅群主或管理员可发起在线抽奖。', notice: true })
        const drawActive = () => active() && this.config.behavior.lotteryEnabled
        const adminsOnlyAtStart = this.config.behavior.lotteryAdminsOnly
        const result = await drawOnlineLottery({ servers: this.ctx.servers, tshock: this.ctx.tshock }, { active: drawActive })
        if (!result || !drawActive()) return { ok: true, ignored: true }
        if (!adminsOnlyAtStart && this.config.behavior.lotteryAdminsOnly && !await authorized()) return { ok: true, ignored: true }
        try { await bind.audit?.append('qqbind.lottery.draw', { operatorQq: qq, groupId: String(event.group_id), ...result }) }
        catch { this.ctx.logger?.warn?.('[qq-serve] 在线抽奖审计记录失败，保留本次开奖结果') }
        if (!drawActive()) return { ok: true, ignored: true }
        return send(['在线抽奖 · 开奖结果', '中奖玩家：' + result.winner.nickname, '角色账号：' + result.winner.username, '来源服务器：' + result.winner.serverName, '本次奖池：' + result.count + ' 名在线玩家（按在线连接计）', ...(result.unavailable.length ? ['未响应、未纳入：' + result.unavailable.join('、')] : []), '本次仅抽取一名玩家；奖励请管理员发放。'].join(String.fromCharCode(10)), { lottery: result })
      }
      if (await handleVoteCommand(bind, event, command, args, send)) return { ok: true }
      if (command === 'help') {
        const document = onebotHelp({ mode: this.mode, scene: event.message_type === 'group' ? 'group' : 'private', bind, servers: this.ctx.servers, behavior: this.config.behavior })
        let result
        try { result = await renderHelp(this.ctx.get('qqRenderer'), document) } catch { /* Complete text fallback uses the same command document. */ }
        if (result) return send(result.images.map(image => ({ type: 'image', data: { file: 'base64://' + image.toString('base64') } })))
        return send(helpText(document))
      }
      if (['服务器', '服务器列表', 'servers'].includes(command)) {
        const result = await render('servers')
        if (result) return send(result.images.map(image => ({ type: 'image', data: { file: 'base64://' + image.toString('base64') } })))
        const rows = (await this.ctx.servers.list()).filter(row => row.enabled !== false)
        return send(rows.length ? rows.map((row, i) => `${i + 1}. ${row.name || '未命名服务器'}（${row.connected ? '已连接' : '未连接'}）`).join('\n') : '暂无启用的服务器。')
      }
      if (['在线', '在线玩家', 'online', 'players'].includes(command)) {
        const rendered = await render('players')
        if (rendered) return send(rendered.images.map(image => ({ type: 'image', data: { file: 'base64://' + image.toString('base64') } })))
        const data = await collect({ servers: this.ctx.servers, tshock: this.ctx.tshock })
        return send(onlinePages(data).flat().join('\n'))
      }
      if (['进度', 'bossinfo', 'progress'].includes(command)) {
        const servers = (await this.ctx.servers.list()).filter(row => row.enabled !== false)
        if (!servers.length) return send('暂无启用的服务器，无法查询世界进度。')
        const requested = args.join(' ').trim()
        let selected = servers[0]
        if (requested) {
          const matches = servers.filter((row, index) =>
            String(row.id) === requested ||
            String(row.name || '').toLocaleLowerCase() === requested.toLocaleLowerCase() ||
            String(index + 1) === requested,
          )
          if (matches.length > 1) return send('服务器名称重复，请用服务器序号或 ID：进度 服务器序号')
          if (!matches.length) return send('未找到该服务器，请发送“服务器”查看列表，或用“进度 服务器名”查询。')
          selected = matches[0]
        }
        const raw = this.ctx.servers.getRaw(selected.id)
        if (!raw || raw.enabled === false) return send('该服务器已移除或停用，请刷新服务器列表。')
        let result
        try { result = await this.ctx.tshock.fetchFor(raw, '/data/world-info/status', {}, { timeoutMs: 5000 }) }
        catch { return send('暂时无法连接游戏服，世界进度查询失败，请稍后重试。') }
        const data = result?.data?.progress
        if (!result?.ok || !data || data.error || Number(result.status) >= 400 || Number(data.status) >= 400)
          return send('游戏服未返回有效的世界进度，请稍后重试或联系管理员。')
        if (!Array.isArray(data.Bosses) || !Array.isArray(data.Events))
          return send('游戏服返回的世界进度格式无效，请联系管理员检查进度插件。')
        const bosses = data.Bosses.filter(row => row && typeof row.Name === 'string')
        const events = data.Events.filter(row => row && typeof row.Name === 'string')
        const defeated = bosses.filter(row => row.Downed === true).map(row => row.Name)
        const remaining = bosses.filter(row => row.Downed !== true).map(row => row.Name)
        const completed = events.filter(row => row.Downed === true).map(row => row.Name)
        const pending = events.filter(row => row.Downed !== true).map(row => row.Name)
        const count = (value, fallback) => Number.isFinite(value) && value >= 0 ? value : fallback
        const rendered = await render('progress', { progress: data, serverName: selected.name || '未命名服务器' })
        if (rendered) return send(rendered.images.map(image => ({ type: 'image', data: { file: 'base64://' + image.toString('base64') } })))
        const lines = [
          `━━━ 世界进度：${selected.name || '未命名服务器'} ━━━`,
          `Boss：${count(data.DownedBossCount, defeated.length)}/${count(data.TotalBossCount, bosses.length)}（${count(data.DownedBossPercent, 0)}%）`,
          `已击败：${defeated.join('、') || '暂无'}`,
          `未击败：${remaining.join('、') || '全部完成'}`,
          `事件：${count(data.DownedEventCount, completed.length)}/${count(data.TotalEventCount, events.length)}（${count(data.DownedEventPercent, 0)}%）`,
          `已完成：${completed.join('、') || '暂无'}`,
          `未完成：${pending.join('、') || '全部完成'}`,
        ]
        return send(lines.join('\n'))
      }
      if (['注册', 'register'].includes(command)) {
        if (!args.join(' ').trim()) return send('请输入要注册的角色名，例如：注册 星夜')
        const result = await bind.registerPlayer({ qq, player: args.join(' '), source: 'onebot' })
        await saveNickname()
        return send(`注册成功\n角色：${result.username}\n请私信机器人发送“改密码 新密码”设置登录密码。`, { title: '注册成功', name: result.username, tip: '私聊设置密码  ·  改密码 新密码' })
      }
      if (['绑定', 'bind'].includes(command)) {
        if (!args.join(' ').trim()) return send('请输入要绑定的角色名，例如：绑定 星夜')
        const result = await bind.bind({ qq, player: args.join(' '), source: 'onebot' })
        await saveNickname()
        return send(`绑定成功\n角色：${result.username}`, { title: '绑定成功', name: result.username })
      }
      if (['我的信息', 'me', '我的账号', '个人信息', 'account', '账号', '账号服务'].includes(command)) {
        if (dimension) {
          const profile = { adapter: 'onebot', qq, ...await dimensionProfile(bind, dimension, { provider: 'onebot', subject: qq }) }
          const image = await render('account', { profile })
          if (image) return send(image.images.map(buffer => ({ type: 'image', data: { file: 'base64://' + buffer.toString('base64') } })))
          if (profile.migrationRequired) return send(migrationHint(profile.username))
          if (!profile.bound) return send('你还没有绑定角色，请先在已启用的群内发送“注册 角色名”或“绑定 角色名”。')
          const game = profile.game
          return send([`角色：${profile.username}`, `QQ：${qq}`, `游戏用户组：${profile.group}`,
            ...(profile.boundAt ? [`绑定时间：${profile.boundAt}`] : []),
            ...(game ? [`服务器：${game.server}`, ...(game.found ? [Number.isFinite(game.deaths) ? `死亡次数：${game.deaths}` : '', Number.isFinite(game.fishingQuests) ? `钓鱼任务：${game.fishingQuests}` : ''] : ['该服尚无角色游戏资料，请先进入游戏。']), Number.isFinite(game.onlineMinutes) ? `累计游戏时长：${Math.floor(game.onlineMinutes)} 分钟` : '累计游戏时长：暂不可用'] : ['绑定记录正常，游戏服资料暂不可用。']),
            ...(profile.accounts.length > 1 ? ['全部绑定角色：' + profile.accounts.map(a => a.username).join('、')] : []),
            ...(profile.qqLogin && profile.pendingLogins > 0 ? [`待确认登录：${profile.pendingLogins} 次。发送“允许登录”查看。`] : [])].filter(Boolean).join('\n'))
        }
        const record = bind.ledger.getByQq(qq)
        if (!record) {
          const image = await render('account', { profile: { adapter: 'onebot', qq, bound: false } })
          if (image) return send(image.images.map(buffer => ({ type: 'image', data: { file: 'base64://' + buffer.toString('base64') } })))
          return send('你还没有绑定角色，请先注册或绑定。')
        }
        let result
        try { result = await bind.playerInfo(qq) } catch {}
        const image = await render('account', { profile: { adapter: 'onebot', qq, bound: true, username: record.username, boundAt: record.boundAt, game: result ? { found: result.game?.found === true, server: result.server, group: result.game?.group, deaths: result.game?.deaths, fishingQuests: result.game?.fishing_quests, onlineMinutes: result.onlineMinutes } : null } })
        if (image) return send(image.images.map(buffer => ({ type: 'image', data: { file: 'base64://' + buffer.toString('base64') } })))
        return send(`角色：${record.username}\nQQ：${record.qq}\n${result?.server ? '服务器：' + result.server : '绑定记录正常，游戏服资料暂不可用。'}`)
      }
      if (isPasswordCommand(command)) {
        if (event.message_type !== 'private') return send('请私信机器人发送“改密码 新密码”，不要在群里发送密码。')
        if (!bind.ledger.getByQq(qq)) return send('你尚未绑定角色，请先在已启用的群内发送“注册 角色名”或“绑定 角色名”，完成后再私信“改密码 新密码”。')
        if (args.length !== 1) return send('用法：改密码 新密码')
        const result = await bind.changePassword({ qq, password: args[0], source: 'onebot' })
        return send(`密码修改成功：${result.username}`, { title: '密码修改成功', name: result.username })
      }
      if (['绑定转移', 'transfer'].includes(command) && event.message_type === 'group') {
        const groupOpenid = this.groups()?.snapshot().mappings.find(row => row.confirmed && row.groupId === String(event.group_id))?.groupOpenid
        if (!groupOpenid) return send('该群尚未自动关联官方机器人。')
        return send('请打开官方机器人的“绑定转移”菜单，点击“一键转移”。')
      }
      return { ok: true, ignored: true }
    } catch (error) {
      // An uncertain transport result must never trigger another reply.
      if (sendAttempted) throw error
      let message = String(error.publicMessage || error.message || '操作失败。')
      if (error.status === 409 && ['注册', 'register', '绑定', 'bind'].includes(command)) {
        if (error.owner) message = `你已绑定角色${error.owner}`
        else if (error.boundQq) {
          const player = bind.ledger.getByUsername(args.join(' '))?.username || args.join(' ')
          message = `玩家名“${player}”已经绑定qq${error.boundQq}`
        }
      }
      for (const token of [this.config.accessToken, this.config.webhookToken]) if (token) message = message.split(token).join('[已隐藏]')
      return send(message)
    }
  }
}

export async function applyOnebot(ctx, deps = domainDeps(ctx)) {
  const service = new OneBotBridge(ctx, path.join(deps.dataDir, 'onebot-config.json'))
  ctx.effect(() => () => service.dispose(), 'onebot-bridge:dispose')
  ctx.onebotBridge = service
  await service.load()
  // 组合根保证 qqServe 已就位；直接注册适配器，不再靠 inject 等待跨插件服务。
  // 单域装配（测试/被单独挂载）没有 settings 属主时允许缺省：传输件仍可独立跑。
  if (deps.serve) ctx.effect(() => deps.serve.registerAdapter('onebot', service), 'onebot-bridge:mode')
  service.configure(service.config)
  const unregisterCapabilities = ctx.qqBind.registerAdapter({ name: 'onebot', description: 'OneBot 原生事件接入', capabilities: ['vote.list', 'vote.cast', 'vote.propose'] })
  ctx.effect(() => unregisterCapabilities, 'onebot-bridge:capabilities')
  const app = deps.app
  const webhook = ctx.webServer.app
  const route = handler => async (req, res) => { try { res.json(await handler(req)) } catch (error) { res.status(error.status || 500).json({ error: error.message }) } }
  app.get('/api/onebot-bridge/config', route(() => service.publicConfig()))
  app.post('/api/onebot-bridge/config', route(async req => {
    await req.operationAudit?.watch?.({ read: () => service.config, saved: () => service.config, select: (config, add) => {
      add('endpoint', '连接地址', config.endpoint, true)
      add('bot', '机器人账号', config.botQq, true)
      add.fields(config, { enabled: '启用', autoConnect: '自动连接' })
    } })
    const body = req.body || {}; service.config = normalize({ ...body, accessToken: body.accessToken === '***已设置***' ? service.config.accessToken : body.accessToken, webhookToken: body.webhookToken === '***已设置***' ? service.config.webhookToken : body.webhookToken }, service.config); await service.save(); service.configure(service.config); return service.publicConfig() }))
  app.post('/api/onebot-bridge/test', route(() => service.client().getLoginInfo()))
  const webhookHandler = Object.assign(async (req, res) => {
    if (!service.config.webhookToken) return res.status(403).json({ error: 'Webhook 未启用，请使用原生事件连接或配置 Webhook Token' })
    if (req.headers['x-onebot-token'] !== service.config.webhookToken) return res.status(401).json({ error: 'unauthorized' })
    res.json(await service.handleEvent(req.body).catch(() => ({ ok: false, error: '消息处理失败' })))
  }, { [Symbol.for('tsweb.access.machine')]: 'onebot-webhook' })
  webhook.post('/api/onebot-bridge/webhook', webhookHandler)
  // Cordis apply accepts a disposer or nothing; returning a service object
  // causes Invalid effect and removes the routes registered above.
}

/** 单域兼容别名：旧测试用 apply(ctx) 直接装配本域。 */
export const apply = applyOnebot
