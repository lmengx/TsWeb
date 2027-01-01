import Files from './Files.vue'
import { NAV_ORDER } from '@tsweb/client'

export default ctx => {
  ctx.page({ id: 'files', feature: 'file-manager:files', title: '文件管理',
    path: '/s/files', section: 'server', ownHeader: true,
    sidebar: { order: NAV_ORDER.GROUPS + 25 }, icon: 'file', component: Files })
}
