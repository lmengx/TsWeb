import { createApp, h } from 'vue'
import register from '#dimensions-client'
import '#dimensions-style'
import '../../../../client/theme.css'

let component
register({ page: page => { component = page.component } })
const host = { state: { disposing: [] }, leaveGuards: new Set(), api: async (url, options = {}) => {
  const response = await fetch(url, { method: options.method || 'GET', headers: { 'content-type': 'application/json' }, ...(options.json ? { body: JSON.stringify(options.json) } : {}) })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return response.json()
} }
createApp({ render: () => h('div', [h('div', { id: 'tsweb-overlays', class: 'tsweb-ui' }), h(component)]) })
  .provide(Symbol.for('tsweb.vue.host'), host).mount('#app')
