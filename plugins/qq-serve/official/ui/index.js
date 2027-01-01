import OfficialBot from './OfficialBot.vue'
export default ctx => {
  ctx.page({ id: 'official', feature: 'qq-official:manage', title: 'QQ 官方机器人',
    path: '/b/qq-official', section: 'backend', icon: 'users', component: OfficialBot })
}
