// The HTTP policy checks the module. Recheck the full set of worlds because
// the proxy shares accounts and sessions, including disabled destinations.
export function authorize(auth, user, method, targets, extra = []) {
  const actor = { username: user?.username, usergroup: user?.usergroup }
  if (user?.usergroup === 'superadmin') return actor
  const forbidden = () => {
    throw Object.assign(Error('需要维度授权及全部相关子服的管理范围'), { status: 403 })
  }
  if (
    !user ||
    ['stage', 'reload', 'recover'].includes(method) ||
    !auth.access?.hasModule?.(user, auth.access.module('dimensions.manage')) ||
    !Array.isArray(targets)
  )
    forbidden()
  const serverIds = [...new Set([...targets.map((t) => t.serverId), ...extra])]
  if (!serverIds.every((id) => typeof id === 'string' && id && auth.canAccessServer(user, id))) forbidden()
  return { ...actor, dimensionGrant: true, serverIds }
}
