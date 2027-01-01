/** QQ 服务唯一控制台：绑定列表、渠道配置、身份协同、消息渲染、运行日志；保留旧直达路由。 */
import Console from './Console.vue'
import Bindings from '../bind/ui/Bindings.vue'
import PlayerBinding from '../bind/ui/PlayerBinding.vue'
import QqColumn from '../bind/ui/QqColumn.vue'
import OfficialBot from '../official/ui/OfficialBot.vue'
import { SYSTEM_NAV_ORDER } from '@tsweb/client'

export default ctx => {
  // 侧栏唯一入口：绑定列表 / 渠道配置 / 身份协同 / 消息渲染 / 运行日志
  ctx.page({ id: 'console', feature: 'qq-serve:settings', title: 'QQ 控制台',
    section: 'backend', path: '/b/qq-serve', icon: 'message', order: SYSTEM_NAV_ORDER.QQ_BIND, component: Console })
  // 绑定台账直达页（控制台「绑定列表」页签同源）
  ctx.page({ id: 'qq-bind', feature: 'qq-bind:qq-bind', title: 'QQ 绑定',
    section: 'backend', path: '/b/qq-bind', icon: 'message', component: Bindings, sidebar: false })
  // 官方机器人直达页（控制台「官方机器人」页签同源）
  ctx.page({ id: 'official', feature: 'qq-official:manage', title: 'QQ 官方机器人',
    section: 'backend', path: '/b/qq-official', icon: 'users', component: OfficialBot, sidebar: false })
  // 玩家列表集成
  ctx.playerSection({ feature: 'qq-bind:binding', id: 'binding', title: 'QQ 绑定', order: 10, component: PlayerBinding })
  ctx.playerColumn({ feature: 'qq-bind:qq', id: 'qq', title: 'QQ', order: 10, component: QqColumn })
}
