import { createApp, h, provide, reactive } from 'vue';
import TrafficForward from '../../ui/TrafficForward.vue';
import { HostKey } from './sdk.js';
import './style.css';
const app = {
  setup() {
    provide(HostKey, {
      state: reactive({ serverId: 'local-protocol-preview' }),
      async api(path, options = {}) {
        const response = await fetch(path, { method: options.method || 'GET', signal: options.signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: options.json ? JSON.stringify(options.json) : undefined });
        const data = await response.json(); if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`); return data;
      },
    });
    return () => h('div', { class: 'preview-shell' }, [
      h('aside', { class: 'preview-sidebar' }, [h('div', { class: 'brand' }, [h('span', { class: 'brand-mark' }, 'T'), h('strong', 'TSWeb'), h('small', 'CONSOLE')]), h('div', { class: 'server' }, [h('i'), h('div', [h('strong', '本地协议验证'), h('small', '127.0.0.1 : 17777')])]), h('div', { class: 'side-caption' }, '服务器管理'), ...['总览', '控制台', '玩家管理', '用户组'].map(text => h('div', { class: 'side-item muted' }, [h('span', { class: 'side-marker' }), text])), h('div', { class: 'side-caption' }, '更多插件'), h('div', { class: 'side-item selected' }, [h('span', { class: 'side-marker' }), '流量转发']), h('div', { class: 'side-bottom' }, '本地开发预览 · Windows / Linux')]),
      h('main', { class: 'preview-main' }, [h('header', { class: 'preview-topbar' }, [h('span', ['更多插件', h('b', '/'), h('strong', '流量转发')]), h('a', { href: 'http://127.0.0.1:17777', target: '_blank', rel: 'noopener noreferrer' }, '打开 HTTP 转发验证')]), h('div', { class: 'preview-banner' }, '本地预览：使用真实转发核心与本地协议测试入口；不是实际 Terraria 服。SSH 测试目标为回声桩。进程终端默认关闭，启用后以本地预览进程权限执行。'), h(TrafficForward)]),
    ]);
  },
};
createApp(app).mount('#app');
