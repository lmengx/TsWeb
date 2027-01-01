// Synthetic identities reserved for the local preview, never a production data source.
export function createPlayerFixtures() {
  const pending = [
    { index: 3, nickname: '星河旅人', ip: '203.0.113.21', uuid: '11111111-1111-4111-8111-111111111111', hasAccount: false, accountName: null, isLoggedIn: false, state: 10, stateText: '已进入世界', group: 'guest' },
    { index: 8, nickname: '月下矿工', ip: '198.51.100.42', uuid: '22222222-2222-4222-8222-222222222222', hasAccount: true, accountName: '月下矿工', isLoggedIn: false, state: 10, stateText: '已进入世界', group: 'guest' },
    { index: 12, nickname: '正在连接的冒险家', ip: '2001:db8::34', uuid: '33333333-3333-4333-8333-333333333333', hasAccount: false, accountName: null, isLoggedIn: false, state: 2, stateText: '正在接收角色信息', group: 'guest' },
  ]
  const accounts = [
    { ID: 1, Username: '向导', Usergroup: 'admin', IsOnline: true, HasCharacter: true, Registered: '2026-10-01', LastAccessed: '2026-11-29' },
    { ID: 2, Username: '森林守望者', Usergroup: 'default', IsOnline: true, HasCharacter: true, Registered: '2026-10-10', LastAccessed: '2026-11-29' },
    { ID: 3, Username: '月下矿工', Usergroup: 'default', IsOnline: false, HasCharacter: true, Registered: '2026-10-12', LastAccessed: '2026-11-28' },
    { ID: 4, Username: '远行的建筑师', Usergroup: 'vip', IsOnline: false, HasCharacter: false, Registered: '2026-11-01', LastAccessed: '2026-11-20' },
  ]
  let mode = 'mixed'
  let loggedIn = false
  return {
    get mode() { return mode },
    setMode(value) { mode = value; loggedIn = false },
    login() { loggedIn = true },
    document(name, serverId) {
      const row = serverId === 'preview-b' ? null : accounts.find(row => row.Username === name)
      return row && { exists: true, account: { id: row.ID, username: row.Username, group: row.Usergroup, registered: row.Registered,
        lastAccess: row.LastAccessed, uuid: '22222222-2222-4222-8222-222222222222', knownIPs: ['198.51.100.42'] },
        stats: { health: 100, maxHealth: 100, mana: 20, maxMana: 20 }, inventory: [] }
    },
    unverified(serverId) { return serverId === 'preview-b' || mode === 'empty' ? [] : pending.filter(player => !loggedIn || player.index !== 8) },
    list(params, serverId) {
      const all = serverId === 'preview-b' ? [] : accounts.map(row => ({ ...row, IsOnline: row.IsOnline || (loggedIn && row.ID === 3) }))
      const keyword = (params.get('keyword') || '').toLocaleLowerCase()
      const filtered = all.filter(row => (!keyword || row.Username.toLocaleLowerCase().includes(keyword)) &&
        (!params.has('onlineOnly') || row.IsOnline) && (!params.has('hasCharacter') || row.HasCharacter) && !params.has('qqOnly'))
      const page = Number(params.get('page')) || 1, size = Number(params.get('pageSize')) || 100
      filtered.sort((a, b) => Number(b.IsOnline) - Number(a.IsOnline) || a.ID - b.ID)
      return { users: filtered.slice((page - 1) * size, page * size), total: filtered.length, onlineCount: all.filter(row => row.IsOnline).length }
    },
  }
}
