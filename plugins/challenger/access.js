const actions = [['read', 'GET'], ['save', 'POST']].map(([id, method]) => ({
  id: 'challenger.' + id, method, path: '/api/challenger/config', module: 'challenger.manage', scope: 'server'
}))
const requires = actions.map(a => a.id)
export default {
  owner: 'challenger', version: 2, actions,
  modules: [{ id: 'challenger.manage', permission: 'challenger.manage', title: '挑战者模式',
    roles: ['superadmin', 'admin'], scope: 'server', requires }],
  features: [{ id: 'challenger:manage', module: 'challenger.manage', requires }]
}

