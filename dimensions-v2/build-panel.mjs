import { buildPluginClient } from '../scripts/build-client.mjs'
import { fileURLToPath } from 'node:url'
await buildPluginClient('dimensions-v2', fileURLToPath(new URL('./panel', import.meta.url)))
