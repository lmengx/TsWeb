const actions = [
  ['status', 'GET'], ['probe', 'POST'], ['config', 'POST'], ['credential', 'POST'], ['disconnect', 'POST'],
].map(([name, method]) => ({ id: `traffic-forward.${name}`, method, path: `/api/traffic-forward/${name}`, module: 'traffic-forward.manage', scope: 'server' }));
export default {
  owner: 'traffic-forward', version: 2,
  modules: [{ id: 'traffic-forward.manage', permission: 'traffic-forward.manage', title: '流量转发运维', roles: ['superadmin'], scope: 'server', requires: actions.map(a => a.id) }],
  actions,
  features: [{ id: 'traffic-forward:manage', module: 'traffic-forward.manage', requires: actions.map(a => a.id) }],
};
