import Protection from './init/Protection.vue'
function config(data) {
  for (let i = 0; i < 5; i++) {
    if (!data || data.error || Number(data.status) >= 400 || data.ok === false || data.success === false) throw new Error(data?.error || '反作弊配置读取失败')
    if (!data.config) return data
    data = data.config
  }
  throw new Error('反作弊配置响应格式无效')
}
export default ctx => {
  for (const kind of ['item','proj']) ctx.initStep({ id: kind, title: kind === 'item' ? '物品反作弊' : '弹幕反作弊', order: kind === 'item' ? 300 : 310,
    requires: [`anti-cheat.get.anticheat.${kind}.config`, 'anti-cheat.post.anticheat.enable'], component: Protection,
    load: async ({ request }) => ({ ...config(await request(`/api/anticheat/${kind}-config`)), initKind: kind }),
    initial: () => null, validate: draft => typeof draft === 'boolean',
    save: async ({ request, draft }) => {
      const result = await request('/api/anticheat/enable', { [`${kind}Enabled`]: draft })
      if (!['ok','skipped'].includes(result.results?.[kind]?.status)) throw new Error(result.results?.[kind]?.error || '反作弊开关未保存')
      return result
    },
  })
  ctx.initStep({ id: 'bugfix', title: '恶性 Bug 修复', order: 400,
    requires: ['anti-cheat.get.anticheat.bugfix','anti-cheat.post.anticheat.bugfix.set'], component: Protection,
    load: async ({ request }) => ({ ...config(await request('/api/anticheat/bugfix')), initKind: 'bugfix' }),
    initial: () => null, validate: draft => typeof draft === 'boolean',
    save: ({ request, draft }) => request('/api/anticheat/bugfix/set', { enabled: draft,
      chestFix: true, minionLimit: true, mapRevealDetection: true, autoBuildDetection: true, particleBlacklistKick: true, particleWhitelistReview: true }),
  })
}
