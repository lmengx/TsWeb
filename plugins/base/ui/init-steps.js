import Ssc from './init/Ssc.vue'
import Groups from './init/Groups.vue'
import Audience from './init/Audience.vue'
async function readSsc(request) {
  const data = await request('/api/base/ssc')
  if (typeof data.enabled !== 'boolean' || typeof data.runtimeEnabled !== 'boolean' || !data.version)
    throw new Error('SSC 接口返回无效配置，请更新 Base')
  return data
}
export default ctx => {
  ctx.initStep({ id: 'audience', title: '服务器面向哪类玩家？', order: 50,
    requires: ['base.get.base.groups.list', 'base.post.base.groups.permission.add'], component: Audience,
    initial: () => null, validate: draft => ['friends', 'public'].includes(draft),
  })
  ctx.initStep({ id: 'ssc', title: '要让大家从头开荒吗？', order: 100,
    requires: ['base.ssc.read', 'base.ssc.save'], component: Ssc,
    load: ({ request }) => readSsc(request),
    initial: () => null, validate: draft => typeof draft === 'boolean',
    save: async ({ request, draft, data, signal }) => {
      try {
        const saved = await request('/api/base/ssc', { enabled: draft, version: data.version })
        if (!saved.needsRestart && (saved.applied === false || saved.syncError ||
            (typeof saved.runtimeEnabled === 'boolean' && saved.runtimeEnabled !== draft)))
          throw new Error(saved.syncError || '配置未生效，请重新读取后再试')
        return saved
      }
      catch (error) {
        if (signal?.aborted || error.name === 'AbortError' || (error.status && error.status < 500 && error.status !== 409)) throw error
        // A lost response may follow a committed write. Verify the owned flag without overwriting a newer configuration.
        let current
        try { current = await readSsc(request) }
        catch (readError) { if (signal?.aborted || readError.name === 'AbortError') throw readError; throw error }
        if (current.enabled === draft && current.runtimeEnabled === draft && !current.needsRestart && !current.syncError && current.applied !== false) return current
        throw error
      }
    },
  })
  ctx.initStep({ id: 'groups', title: '快速为玩家组添加常用权限', order: 900,
    requires: ['base.get.base.groups.list', 'base.post.base.groups.permission.add'], component: Groups,
    load: async ({ request }) => {
      const result = await request('/api/base/groups/list')
      if (!Array.isArray(result.groups)) throw new Error('玩家组列表无效')
      return result
    },
  })
}
