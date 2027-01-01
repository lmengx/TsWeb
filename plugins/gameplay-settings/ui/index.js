import GameplaySettings from './GameplaySettings.vue';
export default ctx => {
  ctx.page({ id: 'gameplay-settings', feature: 'gameplay-settings:manage', title: '玩法设置',
    path: '/s/gameplay-settings', section: 'server', icon: 'layers', sidebar: false, component: GameplaySettings });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'gameplay-settings', page: 'gameplay-settings', parent, icon: 'layers', order: 40 });
};
