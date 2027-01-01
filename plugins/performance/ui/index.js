import Performance from './Performance.vue';
import { watch } from 'vue';
export default ctx => {
  let registered;
  const register = () => {
    const feature = ctx.canFeature('performance:read') ? 'performance:read' : 'performance:capture';
    if (feature === registered) return;
    if (registered) ctx.removePage('performance');
    ctx.page({ id: 'performance', feature, title: '性能诊断',
      path: '/s/performance', section: 'server', icon: 'clock', sidebar: false, ownHeader: true, component: Performance });
    registered = feature;
  };
  ctx.onDispose(watch(() => [ctx.canFeature('performance:read'), ctx.canFeature('performance:capture')], register, {immediate:true}));
  const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
  ctx.navigation.link({ id: 'performance', page: 'performance', parent, icon: 'clock', order: 45 });
};
