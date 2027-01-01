// 反作弊 DLL 没有声明 TsWeb.BeforeWorld=1：下发后文件先暂存，要等世界启动后的首次游戏
// 线程才初始化并注册 /data/anticheat* 与 /data/bugfix*。在那之前游戏服对它们一律回
// TShock 的通用 404（Specified API endpoint doesn't exist...）。
//
// 本模块把那段时间当作一个明确状态处理：界面显示「等待世界启动」，并且同一次会话里
// 不再往这台服发同类请求——免得每个反作弊页面进去都放一串必然失败的请求，再把英文 404
// 当成错误堆在界面上。
import { computed, reactive } from 'vue'
// 状态码与文案跟后端共用同一份：两边各写一份，改了其中一处前端就认不出后端的失败。
import {
  ACTIVATION_MESSAGE,
  ACTIVATION_STATUS,
} from '../../activation-contract.js'

export { ACTIVATION_MESSAGE, ACTIVATION_STATUS }

/** 哪台服务器还在等激活。模块级共享：反作弊的四个页面共用同一次判定。 */
const gate = reactive({ serverId: '' })

export function activationError() {
  const error = new Error(ACTIVATION_MESSAGE)
  error.status = ACTIVATION_STATUS
  return error
}

export function isActivationError(error) {
  return (
    !!error &&
    (Number(error.status) === ACTIVATION_STATUS ||
      String(error.message || '') === ACTIVATION_MESSAGE)
  )
}

/** 发请求前拦一道：已知这台服在等激活就直接抛，不再打网络。 */
export function assertActivationReady(serverId) {
  if (serverId && gate.serverId && gate.serverId === String(serverId))
    throw activationError()
}

/**
 * 记录一次请求结果：命中「等待激活」就锁住这台服；成功则解锁（世界起来后自动恢复）。
 * 返回 true 表示这次失败属于「等待激活」，调用方不要再当普通错误显示。
 */
export function noteActivationResult(serverId, error) {
  const id = String(serverId || '')
  if (error) {
    if (isActivationError(error)) {
      gate.serverId = id
      return true
    }
    return false
  }
  if (gate.serverId === id) gate.serverId = ''
  return false
}

/** 视图侧入口：pending 只对「当前这台服务器」为真。 */
export function useActivation(host) {
  const current = () => String(host?.state?.serverId || '')
  return {
    message: ACTIVATION_MESSAGE,
    pending: computed(() => !!gate.serverId && gate.serverId === current()),
    /** 传入本次失败：属于等待激活返回 true，否则返回 false */
    note: (error) => noteActivationResult(current(), error),
    ready: () => !(gate.serverId && gate.serverId === current()),
    reset: () => {
      gate.serverId = ''
    },
  }
}

/**
 * 给直接拿宿主 api 的组件用（不经 utils/api.js 的那份封装）：
 * 统一走闸门，等待激活期间不发请求，失败结果交给闸门记录。
 *
 * 第一个参数是宿主本身（`useHost()` 的返回值），**不是** `host.api` 这个函数值：
 * 把 `host.api` 作为参数传来传去时，静态契约闸门（task-scheduler/test/api-contract.test.mjs）
 * 看不到真实的调用点。这里改成内部直接 `host.api(...)`，调用点的 option 就仍然是可读的写法。
 * serverId 也在这里从 host.state 现取：原来由每个调用点各自捕获再传进来，取值时机相同。
 */
export async function gatedCall(host, path, options) {
  const id = String(host?.state?.serverId || '')
  assertActivationReady(id)
  try {
    const result = await host.api(path, options)
    noteActivationResult(id, null)
    return result
  } catch (error) {
    noteActivationResult(id, error)
    throw error
  }
}
