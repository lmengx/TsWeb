// Only plugin-selected scalars enter a receipt. Hidden text is compared in memory
// and reduced to a change indicator, even when both strings have the same length.
function project(value, select) {
  const rows = new Map()
  function add(field, label, item, hidden = false) {
    if (item === undefined || (item !== null && !['string', 'number', 'boolean'].includes(typeof item))) return
    rows.set(field, { label, item, hidden })
  }
  add.fields = (data, names, prefix = '', title = '') => {
    for (const [key, name] of Object.entries(names))
      if (data && Object.hasOwn(data, key)) add(prefix + key, title + name, data[key])
  }
  add.list = (items, path, title, key, names, order = false) => {
    if (!Array.isArray(items)) return
    const ids = []
    for (const item of items) {
      const id = item?.[key]
      if (typeof id !== 'string' && !Number.isSafeInteger(id)) continue
      ids.push(id)
      add.fields(item, names, path + '.' + id + '.', title + ' ' + id + ' · ')
    }
    if (order) add(path + '.order', title + '顺序', ids.join('、'))
  }
  if (value != null) select(value, add)
  return rows
}

function compare(before, after) {
  const changes = []
  for (const field of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(field), b = after.get(field)
    if (Object.is(a?.item, b?.item)) continue
    const hidden = a?.hidden || b?.hidden
    changes.push({ field, label: (b || a).label, kind: !a ? 'add' : !b ? 'remove' : 'set',
      before: !a ? undefined : hidden ? '已隐藏' : a.item,
      after: !b ? undefined : hidden ? '已更新（内容隐藏）' : b.item })
  }
  return changes
}

export function projectionTools(audit, req) {
  return {
    // Use at the commit point when both snapshots are available inside the plugin.
    diff(before, after, select, options = {}) {
      try {
        audit.record({ state: 'confirmed', changes: compare(project(before, select), project(after, select)), ...options })
      } catch { console.warn('[base.audit] 无法提取变更字段') }
    },
    // Register before a mutation, after authorization. Returning undefined from
    // read/saved means unavailable. null explicitly denotes creation or deletion.
    async watch({ read, permission, saved = data => data, select, describe, state = 'observed', serverId }) {
      const id = serverId || (audit.global ? undefined : req.headers?.['x-server-id'])
      let before
      try {
        if (!permission || audit.canRead?.(permission, id)) {
          const value = await read()
          if (value !== undefined) before = project(value, select)
        }
      } catch { /* audit failure cannot prevent the original write */ }
      audit.onResult((data, failed) => {
        if (failed) return
        const options = describe?.(data) || {}
        const after = saved(data)
        if (after === undefined || !before)
          return audit.record({ ...options, serverId: options.serverId || id, state: 'event',
            note: [options.note, '缺少可核实的前后值'].filter(Boolean).join(' · ') })
        audit.record({ serverId: id, state, ...options, changes: compare(before, project(after, select)) })
      })
    },
  }
}
