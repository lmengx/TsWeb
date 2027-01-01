const actions = [['read', 'GET', 'status'], ['save', 'POST', 'config'], ...['download', 'enable', 'disable', 'delete'].map(action => [action, 'POST', `packages/:id/${action}`])]
  .map(([id, method, suffix]) => ({ id: `cross-version.${id}`, method, path: `/api/cross-version/${suffix}`, module: 'cross-version.manage', scope: 'server' }));
export default {
  owner: 'cross-version', version: 2,
  modules: [{ id: 'cross-version.manage', permission: 'cross-version.manage', title: '跨版本联机', roles: ['superadmin', 'admin'], scope: 'server', requires: actions.map(a => a.id) }],
  actions, features: [{ id: 'cross-version:manage', module: 'cross-version.manage', requires: actions.map(a => a.id) }],
};
