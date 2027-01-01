import Curfew from './Curfew.vue';
export default ctx => {
  ctx.page({ id: 'curfew', feature: 'curfew:manage', title: '宵禁管理',
    path: '/s/curfew', section: 'server', icon: 'clock', sidebar: false, component: Curfew });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'curfew', page: 'curfew', parent, icon: 'clock', order: 50 });
};
