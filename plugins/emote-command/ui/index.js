import EmoteCommands from './EmoteCommands.vue';
export default ctx => {
  ctx.page({ id: 'emote-command', feature: 'emote-command:manage', title: '表情指令',
    path: '/s/emote-command', section: 'server', icon: 'message', sidebar: false, component: EmoteCommands });
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'emote-command', page: 'emote-command', parent, icon: 'message', order: 50 });
};
