import { maintenanceActive } from '../maintenance.js'

export function targetStatus(target, { runtime, bridge, issue } = {}) {
  if (issue) return { tone: 'danger', label: issue.reason === 'missing' ? '管理绑定失效' : '管理服务器已停用', detail: issue.message, code: 'binding' }
  if (!target?.enabled) return { tone: 'muted', label: '路由已停用', detail: '维度不再向此子服分配连接；游戏服务器仍独立运行。', code: 'disabled' }
  if (maintenanceActive(target)) return { tone: 'warn', label: '维护中', detail: target.maintenance.mode === 'world' ? '新进入的玩家前往虚拟维护世界。' : '新进入请求收到维护提示，现有连接按保存时的选择处理。', code: 'maintenance' }
  if (!runtime) return { tone: 'muted', label: '状态待确认', detail: '尚未收到入口运行状态，请刷新核验。', code: 'unknown' }
  if (runtime.phase !== 'running') return { tone: 'warn', label: '入口未运行', detail: '维度入口尚未运行，玩家暂时不能通过中转进入此服。', code: 'proxy' }
  if (bridge?.degraded) return { tone: 'warn', label: bridge.ready ? '管理连接异常' : '对接异常', detail: bridge.ready ? '保留已有可信对接；管理接口当前不可达，实际游戏连接仍需通过握手。' : '可信对接尚未完成，请检查管理绑定与桥接插件。', code: 'degraded' }
  if (bridge?.ready) return { tone: 'ok', label: '可通过维度接入', detail: '入口运行中，子服可信对接已就绪。玩家进入时仍执行账号、人数和封禁检查。', code: 'ready' }
  return { tone: bridge?.error ? 'danger' : 'warn', label: bridge?.error ? '对接失败' : '等待可信对接', detail: bridge?.error || '尚未完成子服桥接验证；请检查游戏地址、管理绑定与插件加载状态。', code: 'bridge' }
}
