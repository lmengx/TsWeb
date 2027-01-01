import Mode from './init/Mode.vue'
import Password from './init/Password.vue'
export default ctx => {
  ctx.initStep({ id: 'mode', title: '新玩家注册方式', order: 200,
    requires: ['registration.config.read', 'registration.config.save'], component: Mode,
    load: async ({ request }) => {
      const result = await request('/api/registration/config')
      if (!['default','auto','block'].includes(result.mode)) throw new Error('注册配置无效')
      return result
    }, initial: () => null, validate: draft => ['default','auto','block'].includes(draft),
    save: ({ request, draft }) => request('/api/registration/config', { mode: draft }),
  })
  ctx.initStep({ id: 'password', title: '已有账号密码验证', order: 210,
    requires: ['registration.password-message.read', 'registration.password-message.save'], component: Password,
    load: async ({ request }) => {
      const result = await request('/api/registration/password-message')
      if (typeof result.enabled !== 'boolean' || typeof result.kickPasswordMessage !== 'string') throw new Error('密码验证配置无效')
      return result
    }, initial: () => true, validate: draft => typeof draft === 'boolean',
    save: async ({ request, draft }) => {
      const current = await request('/api/registration/password-message')
      if (typeof current.kickPasswordMessage !== 'string') throw new Error('密码提示文本读取失败')
      return request('/api/registration/password-message', { enabled: draft, kickPasswordMessage: current.kickPasswordMessage })
    },
  })
}
