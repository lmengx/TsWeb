import CrossVersion from './CrossVersion.vue';
export default ctx => {
  ctx.page({ id: 'settings', feature: 'cross-version:manage', title: '跨版本联机', path: '/s/cross-version', section: 'server', icon: 'layers', sidebar: false, component: CrossVersion });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'settings', page: 'settings', parent, icon: 'layers', order: 45 });
};
