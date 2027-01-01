import Guard from './Guard.vue'
export default ctx => {
  ctx.page({ id:'fake-death-guard', feature:'fake-death-guard:manage', title:'假死防护',
    path:'/s/fake-death-guard', section:'server', icon:'shield', sidebar:false, component:Guard })
  const parent = ctx.navigation.ensureGroup({ key:'shared:more-plugins', title:'更多插件' })
  ctx.navigation.link({ id:'fake-death-guard', page:'fake-death-guard', parent, icon:'shield', order:51 })
}
