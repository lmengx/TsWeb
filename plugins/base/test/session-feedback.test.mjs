import test from 'node:test'
import assert from 'node:assert/strict'
import { sessionFeedback } from '../session-feedback.js'
const row = (owner, auth = {}, extra = {}) => ({ state: 10, hasAccount: true, authentication: { owner, ...auth }, ...extra })
test('native visitors, SSC locks and required login have different meanings', () => {
  assert.equal(sessionFeedback(row('native', { ssc: false })).status, '正常访客')
  assert.equal(sessionFeedback(row('native', { ssc: true })).status, '正常访客')
  assert.equal(sessionFeedback(row('native', { ssc: true }, { sscRestricted: true })).status, '等待账号登录')
  assert.equal(sessionFeedback(row('native', { requireLogin: true }, { hasAccount: false })).status, '需先注册再登录')
})
test('registration modes, handshakes and password challenges are not a single unverified state', () => {
  assert.equal(sessionFeedback(row('registration', { mode: 'auto' }, { hasAccount: false })).status, '自动注册处理中')
  assert.equal(sessionFeedback(row('registration', { mode: 'block' }, { hasAccount: false })).tone, 'danger')
  assert.equal(sessionFeedback(row('registration', {}, { requiresPassword: true })).status, '进服密码待验证')
  assert.equal(sessionFeedback(row('registration', {}, { hasAccount: false })).status, '等待注册账号')
})
test('dimension city, pre-entry password and disconnected QQ requests retain their actual locations', () => {
  assert.equal(sessionFeedback(row('dimensions', { location: 'mainCity', method: 'password', hasAccount: true })).status, '主城待密码验证')
  assert.equal(sessionFeedback(row('dimensions', { location: 'mainCity', method: 'qq', hasAccount: false })).status, '主城访客待注册')
  assert.match(sessionFeedback(row('dimensions', { location: 'before', method: 'password' })).meaning, /聊天消息.*不可见/)
  assert.equal(sessionFeedback(row('dimensions', { location: 'before', method: 'qq', stage: 'disconnected' })).status, '待 QQ 确认（已断开）')
  assert.equal(sessionFeedback(row('dimensions', { location: 'target' })).status, '中心托管访客')
})
test('admin allowance is explicitly pending the next client password and is not a success claim', () => {
  const feedback = sessionFeedback(row('dimensions', { adminAllowed: true }))
  assert.equal(feedback.status, '已放行，等待任意密码')
  assert.match(feedback.meaning, /尚未完成登录/)
})
test('account authentication does not imply captcha/admission completion; unavailable providers are separate', () => {
  assert.equal(sessionFeedback(row('dimensions', { stage: 'authenticated' }, { verifying: true })).status, '账号已验证，等待准入检查')
  assert.equal(sessionFeedback(row('qq-bind', { available: false })).status, 'QQ 验证不可用')
  assert.equal(sessionFeedback({}).status, '身份状态待确认')
})
