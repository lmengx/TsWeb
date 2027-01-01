import ShopUI from './ShopUI.vue';
export default ctx => {
  ctx.page({ id: 'shopui', feature: 'shopui:manage', title: '虚拟商店', path: '/s/shopui', section: 'server', icon: 'box', sidebar: false, component: ShopUI });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'shopui', page: 'shopui', parent, icon: 'box', order: 60 });
};
