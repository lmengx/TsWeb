// 「插件下发但还没被游戏线程激活」这条路径的回归：游戏服对未注册路由回 TShock 的
// 通用 404，面板不该把这句英文原样丢到界面上，也不该在等激活期间继续放请求。
import test from 'node:test'
import assert from 'node:assert/strict'
import { ACTIVATION_CODE, ACTIVATION_MESSAGE, ACTIVATION_STATUS, normalizeLogResponse, pendingActivation } from '../index.js'
import { activationError, assertActivationReady, isActivationError, noteActivationResult } from '../ui/utils/activation.js'
import * as frontend from '../ui/utils/activation.js'

const notFound = {
  ok: false,
  status: 404,
  data: { status: '404', error: "Specified API endpoint doesn't exist. Refer to the documentation for a list of valid endpoints." },
}
const success = { ok: true, status: 200, data: { status: 200, rows: [], total: 0 } }

test('上游 404 才被判定为「插件还没激活」，其它失败不冒充', () => {
  assert.equal(pendingActivation(notFound), true)
  assert.equal(pendingActivation(success), false)
  assert.equal(pendingActivation({ ok: false, status: 500, data: { status: '500', error: '游戏服内部错误' } }), false)
  assert.equal(pendingActivation(null), false)
})

test('日志接口把 404 翻成 424 + 中文指引，不再透出 TShock 原文', () => {
  const data = normalizeLogResponse(notFound)
  assert.equal(data.status, String(ACTIVATION_STATUS))
  assert.equal(data.code, ACTIVATION_CODE)
  assert.equal(data.error, ACTIVATION_MESSAGE)
  assert.doesNotMatch(data.error, /Specified API endpoint/)
  assert.equal(normalizeLogResponse(success).status, '200')
})

test('界面闸门：等激活期间不再向该服务器发请求，成功后恢复', () => {
  const serverA = 'server-a', serverB = 'server-b'
  assertActivationReady(serverA)
  assert.equal(noteActivationResult(serverA, activationError()), true)
  assert.throws(() => assertActivationReady(serverA), /还没有可用接口/)
  assertActivationReady(serverB) // 别的服务器不受影响
  assert.equal(noteActivationResult(serverA, new Error('其它失败')), false)
  assert.throws(() => assertActivationReady(serverA), /还没有可用接口/)
  noteActivationResult(serverA, null)
  assertActivationReady(serverA)
})

test('前端与后端共用同一份状态码与文案，改一处不会让两边对不上', () => {
  assert.equal(frontend.ACTIVATION_STATUS, ACTIVATION_STATUS)
  assert.equal(frontend.ACTIVATION_MESSAGE, ACTIVATION_MESSAGE)
})

test('isActivationError 只认 424 状态与固定文案', () => {
  assert.equal(isActivationError(activationError()), true)
  assert.equal(isActivationError(new Error(ACTIVATION_MESSAGE)), true)
  assert.equal(isActivationError(new Error('别的错误')), false)
  assert.equal(isActivationError(null), false)
})
