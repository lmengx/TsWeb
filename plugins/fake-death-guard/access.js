const actions = [
  { id: 'fake-death-guard.read', method: 'GET', path: '/api/fake-death-guard/config' },
  { id: 'fake-death-guard.write', method: 'POST', path: '/api/fake-death-guard/config' },
].map(a => ({ ...a, module: 'fake-death-guard.manage', scope: 'server' }))
export default {
  owner: 'fake-death-guard', version: 2, actions,
  modules: [{ id: 'fake-death-guard.manage', permission: 'fake-death-guard.manage',
    title: '假死防护', roles: ['superadmin', 'admin'], scope: 'server', requires: actions.map(a => a.id) }],
  features: [{ id: 'fake-death-guard:manage', module: 'fake-death-guard.manage', requires: actions.map(a => a.id) }],
}
