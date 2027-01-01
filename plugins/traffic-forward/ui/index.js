import TrafficForward from './TrafficForward.vue';
export default ctx => {
  ctx.page({ id: 'manage', feature: 'traffic-forward:manage', title: '流量转发', path: '/s/traffic-forward', section: 'server', component: TrafficForward, sidebar: false, icon: 'arrow' });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'manage', page: 'manage', parent, icon: 'arrow', order: 30 });
};
