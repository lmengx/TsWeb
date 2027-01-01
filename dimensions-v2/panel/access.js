import legacy from './legacy-access.js'
const actions = [
  'status',
  'workspace',
  'bridges',
  'options',
  'configure',
  'recover',
  'reload',
  'switch',
  'kick',
  'directory',
  'saveAccount',
  'stage',
  'archives.info',
  'archives.import',
  'installation',
].map((op) => ({
  id: 'dimensions.' + op,
  method: ['status', 'workspace', 'bridges', 'options', 'archives.info', 'installation'].includes(op)
    ? 'GET'
    : 'POST',
  path: '/api/dimensions/' + op.replace('.', '/'),
  module: 'dimensions.manage',
  scope: 'global',
}))
for (const action of legacy.actions) {
  if (!actions.some((a) => a.method === action.method && a.path === action.path)) actions.push(action)
}
export default {
  owner: 'dimensions-v2',
  version: 2,
  actions,
  modules: [
    {
      id: 'dimensions.manage',
      permission: 'dimensions.manage',
      title: '维度独立服务',
      roles: ['superadmin'],
      scope: 'global',
      grantable: true,
      requires: actions.map((a) => a.id),
    },
  ],
  features: [{ id: 'dimensions:manage', module: 'dimensions.manage', requires: actions.map((a) => a.id) }],
}
