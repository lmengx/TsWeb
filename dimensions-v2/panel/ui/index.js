import Dimensions from '../../../plugins/dimensions/ui/Standalone.vue'
import '../../../plugins/dimensions/ui/theme.css'
export default (ctx) =>
  ctx.page({
    id: 'dimensions',
    feature: 'dimensions:manage',
    title: '维度多服中转',
    path: '/b/dimensions',
    section: 'server',
    icon: 'layers',
    component: Dimensions,
    sidebar: { order: -100 },
  })
