import { createApp, h } from 'vue'
import AccountsPanel from '../../ui/AccountsPanel.vue'
import { nameRejection, displayName } from '../../name-policy.js'
import '../../../../client/theme.css'
import '../../ui/theme.css'

const names = ['server', '*', '玩\n家', '玩\u200B家', '玩*家', '*玩家', '玩家*', '**', 'Ciallo～(∠*ω< )⌒☆']
const accounts = [
  ...Array.from({ length: 1714 }, (_, i) => ({ name: '普通玩家' + i, localId: i + 1, group: 'default', conflict: i === 4 })),
  ...Array.from({ length: 8 }, (_, i) => ({ name: '待核查玩家' + i, localId: i + 2000, group: 'default', warning: 'uuid-anomaly' })),
  ...names.map((name, i) => {
    const reason = nameRejection(name)
    return { name, displayName: displayName(name), localId: i + 3000, ...(reason ? { rejected: true, reason: '用户名被拒绝：' + reason } : {}) }
  }),
]
window.qa = { imports: [] }
createApp({
  render: () => h('div', [
    h('div', { id: 'tsweb-overlays', class: 'tsweb-ui' }),
    h('main', { class: 'dimensions' }, h(AccountsPanel, {
      targets: [{ id: 'kh', serverId: 'kh', name: '开荒服' }],
      request: async (route, options) => {
        if (route === 'accounts/preview') return { jobId: 'layout-preview', accounts }
        if (route === 'accounts/import') { window.qa.imports.push(options); return { results: [] } }
        return { accounts: [], mappings: [] }
      },
    })),
  ]),
}).provide(Symbol.for('tsweb.vue.host'), { leaveGuards: new Set(), state: { disposing: [] } }).mount('#app')
