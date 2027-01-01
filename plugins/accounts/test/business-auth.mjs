import { AccessControl } from '../access-control.js'

// Business-handler fixtures retain their existing auth stubs, but register real contracts.
// HTTP authorization itself is exercised with real accounts/JWTs in permissions.test.mjs.
export function businessAuth(auth = {}) {
  auth.authenticateToken ||= async () => ({ username: 'admin', usergroup: 'superadmin' })
  auth.canAccessServer ||= () => true
  auth.requireAdmin ||= () => (_req, _res, next) => next()
  auth.access ||= new AccessControl(auth)
  return auth
}
