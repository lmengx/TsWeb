import { useHost } from '@tsweb/client'
import { createPlayerApi } from './player-api.js'

export function usePlayerApi() {
  return createPlayerApi(useHost())
}
