import Challenger from './Challenger.vue';
export default ctx => {
  ctx.page({ id: 'challenger', feature: 'challenger:manage', title: '挑战者模式',
    path: '/s/challenger', section: 'server', icon: 'layers', sidebar: false, component: Challenger });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'challenger', page: 'challenger', parent, icon: 'layers', order: 41 });
};
