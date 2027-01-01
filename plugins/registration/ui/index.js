import Settings from './Settings.vue'
import registerInitSteps from './init-steps.js'
export default ctx => {
  registerInitSteps(ctx)
  ctx.page({ feature: 'registration:settings', id: 'settings', title: '注册登录', icon: 'shield',
    section: 'server', path: '/s/registration', component: Settings, sidebar: false })
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' })
  ctx.navigation.link({ id: 'settings', page: 'settings', parent, icon: 'shield', order: 30 })
}
