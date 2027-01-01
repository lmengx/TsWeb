import { createApp, reactive } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import Players from '../../ui/original/views/console/PlayersView.vue'
import '../../../../client/theme.css'

const state = reactive({ serverId: 'a', allowed: true })
const calls = []
const host = {
  state, canAction: () => state.allowed,
  canFeature: id => id === 'base:player-detail' || state.allowed,
  api: async (url, options = {}) => {
    calls.push(url)
    const response = await fetch(url, { method: options.method || 'GET', headers: { 'content-type': 'application/json', 'x-server-id': state.serverId },
      ...(options.json ? { body: JSON.stringify(options.json) } : {}), signal: options.signal })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error)
    return data
  },
}
const router = createRouter({ history: createMemoryHistory(), routes: [
  { path: '/', component: {} }, { path: '/s/players/:username', component: {} },
] })
const app = createApp(Players)
app.use(router)
app.provide(Symbol.for('tsweb.vue.host'), host)
app.mount('#app')
window.qa = { state, calls, unmount: () => app.unmount() }
