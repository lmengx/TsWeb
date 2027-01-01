import { after } from 'node:test'
import { JSDOM } from 'jsdom'
import path from 'node:path'
import { rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'localStorage', 'location', 'history']) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
const outDir = path.resolve(`tmp/anti-cheat-vue-tests-${process.pid}`)
const { build } = await import('vite')
const { default: vue } = await import('@vitejs/plugin-vue')
await build({ configFile: false, logLevel: 'error', plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } }, build: { outDir, emptyOutDir: true, lib: { entry: path.resolve('plugins/anti-cheat/test/vue-entry.js'), formats: ['es'], fileName: () => 'views.mjs' }, rollupOptions: { external: ['vue', 'vue-router'] } } })
export const views = await import(pathToFileURL(path.join(outDir, 'views.mjs')))
export const { flushPromises } = await import('@vue/test-utils')
const { mount, DOMWrapper } = await import('@vue/test-utils')
const { reactive } = await import('vue')
const { createRouter, createMemoryHistory } = await import('vue-router')
after(() => rm(outDir, { recursive: true, force: true, maxRetries: 3 }))

export function fixture(t, component, request, props = {}, { presetApi, seedApi } = {}) {
  const previousFetch = globalThis.fetch
  globalThis.fetch = async url => ({ ok: true, json: async () => url.includes('catalog.json')
    ? { schema: 1, gameVersion: 'test', version: '1.1.0', count: 2, sha256: 'fixture' }
    : url.includes('ProjectileSources')
    ? { schema: 1, gameVersion: 'test', version: '1.1.0', itemsSha256: 'fixture', projectilesSha256: 'fixture', byProjectile: { 1: [1] }, compatible: {}, origins: {} }
    : url.includes('ProjectileData') ? {
    list: [{ id: 1, chinese: '木箭', english: 'Wooden Arrow', internal: 'WoodenArrowFriendly' }, { id: 2, chinese: '火箭', english: 'Fire Arrow' }],
    dict: { 1: { chinese: '木箭', english: 'Wooden Arrow', internal: 'WoodenArrowFriendly' }, 2: { chinese: '火箭' } },
  } : {
    list: [{ id: 1, chinese: '铜短剑', english: 'Copper Shortsword' }, { id: 2, chinese: '铜阔剑', english: 'Copper Broadsword' }],
    dict: { 1: { chinese: '铜短剑', english: 'Copper Shortsword', internal: 'CopperShortsword' }, 2: { chinese: '铜阔剑' } },
  } })
  views.clearItemDataCache()
  views.clearProjectileDataCache()
  const api = (url, options = {}) => url.endsWith('?seedRules=1')
    ? seedApi ? seedApi(url, options) : Promise.resolve({ status: '200', report: null })
    : url.startsWith('/api/anticheat/presets')
    ? presetApi ? presetApi(url, options) : Promise.resolve({ status: '200', library: { presets: [], selectedId: '' } })
    : request(url, options)
  views.configure(api)
  const host = { state: reactive({ serverId: 'game', token: 'test', notice: '' }), api, leaveGuards: new Set(), canAction: () => true }
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
  const wrapper = mount(component, { props, global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => { wrapper.unmount(); views.configure(null); globalThis.fetch = previousFetch })
  return { wrapper, host, view: component === views.ItemSearch ? new DOMWrapper(document.body) : wrapper }
}
