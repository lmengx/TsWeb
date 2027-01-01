import RiskControl from './RiskControl.vue';
export default ctx => {
  ctx.page({ id: 'manage', feature: 'risk-control:manage', title: '实时风控',
    path: '/s/risk-control', section: 'server', icon: 'shield', sidebar: false,
    component: RiskControl });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'manage', page: 'manage', parent, icon: 'shield', order: 40 });
};
