import { createApp, h } from 'vue'
import Manage from './Manage.vue'
import Voting from './Voting.vue'

export function mountVoting(target) { return createApp(Voting).mount(target) }
const Archive = { name: 'VoteArchive', render: () => h(Manage, { archive: true }) }
export default ctx => {
  ctx.page({ id: 'manage', feature: 'vote:manage', title: '投票管理', path: '/b/vote', section: 'backend', sidebar: { order: 450 }, ownHeader: true, icon: 'chart', component: Manage })
  ctx.page({ id: 'archive', feature: 'vote:manage', title: '投票归档', path: '/b/vote/archive', section: 'backend', hidden: true, navId: 'manage', ownHeader: true, icon: 'chart', component: Archive })
}
