import { useHost } from '@tsweb/client'

export function useAntiCheatApi() {
  const host = useHost()
  return {
    async getAntiCheatConfig() {
      if (!host.registry.pages.some(page => page.owner === 'anti-cheat') || !host.canAction('anti-cheat.get.anticheat.config')) return null
      const data = await host.api('/api/anticheat/config')
      return data.config?.config || data.config
    },
  }
}
