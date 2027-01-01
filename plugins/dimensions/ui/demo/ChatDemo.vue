<script setup>
import { ref, watch } from 'vue'
import IdentityEditor from '../IdentityEditor.vue'

const key = 'dimensions-chat-editor-demo-v1'
const light = ref(false),
  notice = ref(''),
  epoch = ref(0)
function fresh() {
  const value = structuredClone(__CHAT_DEMO_CONFIG__)
  value.targets = [
    {
      id: 'hall',
      name: '大厅',
      command: 'hall',
      serverId: 'hall',
      host: '127.0.0.1',
      port: 7777,
      enabled: true,
      entry: true,
      hidden: false,
    },
  ]
  value.identity.channels = [
    {
      id: 'public',
      name: '公共频道',
      members: [
        { targetId: 'hall', prefix: '[i:29]泰拉世界 ', suffix: ' 欢迎' },
      ],
    },
  ]
  return value
}
let initial
try {
  initial = JSON.parse(localStorage.getItem(key))
} catch {
  /* use a fresh example */
}
const config = ref(initial || fresh())
watch(
  light,
  (value) => {
    document.documentElement.style.colorScheme = value ? 'light' : 'dark'
    document.documentElement.dataset.theme = value ? 'light' : 'dark'
  },
  { immediate: true },
)
async function request(name) {
  if (name === 'qq-groups') return { groups: [] }
  if (name.endsWith('worlds')) return { assets: [] }
  throw new Error('此试用页仅提供聊天编辑。')
}
function save() {
  try {
    localStorage.setItem(key, JSON.stringify(config.value))
    notice.value = '已保存试用配置，刷新页面后仍可继续编辑。'
  } catch {
    notice.value = '浏览器无法保存，请保留页面中的文本。'
  }
}
function reset() {
  config.value = fresh()
  localStorage.removeItem(key)
  epoch.value++
  notice.value = '已恢复示例，可重新选择「泰拉世界」试用。'
}
</script>

<template>
  <main class="dimensions chat-demo">
    <header class="demo-heading">
      <div>
        <span class="demo-kicker">维度插件 · 本地试用</span>
        <h1>聊天频道富文本编辑器</h1>
        <p>
          左侧直接编辑彩字和物品图标，右侧代码双向同步；选中文字即可应用颜色或彩虹预设。
        </p>
      </div>
      <button type="button" @click="light = !light">
        {{ light ? '深色主题' : '浅色主题' }}
      </button>
    </header>
    <div class="demo-note">保存仅保存在此浏览器中，此处使用独立示例配置。</div>
    <form class="demo-workspace" @submit.prevent="save">
      <IdentityEditor
        :key="epoch"
        :config="config"
        :request="request"
        initial-section="channels"
      />
      <footer class="demo-footer">
        <span role="status">{{
          notice ||
          '在可视区输入、选字或点选图标。每项最多 100 字符（含标签）。'
        }}</span>
        <button type="button" @click="reset">恢复示例</button>
        <button type="submit" class="demo-save">保存试用配置</button>
      </footer>
    </form>
  </main>
</template>

<style scoped>
.chat-demo {
  box-sizing: border-box;
  max-width: 1240px;
  margin: 0 auto;
  padding: 32px 24px;
  color: var(--text);
  font-family: 'Microsoft YaHei', system-ui, sans-serif;
}
.demo-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin-bottom: 18px;
}
.demo-kicker {
  color: var(--accent);
  font-size: 12px;
  letter-spacing: 2px;
}
h1 {
  margin: 10px 0;
  font-size: 25px;
  font-weight: 650;
}
.demo-heading p {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.8;
}
.demo-note {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-raised);
  padding: 12px 16px;
  color: var(--muted);
  font-size: 12px;
  margin-bottom: 18px;
}
.demo-workspace {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  overflow: hidden;
}
.demo-workspace :deep(.identity-editor) {
  min-height: 540px;
}
.demo-footer {
  display: flex;
  align-items: center;
  gap: 9px;
  border-top: 1px solid var(--border);
  padding: 16px 20px;
}
.demo-footer > span {
  margin-right: auto;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.7;
}
button {
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 9px 13px;
  background: var(--surface-solid);
  color: var(--text);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
}
button:hover {
  border-color: var(--accent);
}
.demo-save {
  background: var(--primary);
  color: white;
}
@media (max-width: 740px) {
  .chat-demo {
    padding: 20px 12px;
  }
  .demo-heading {
    align-items: start;
  }
  h1 {
    font-size: 20px;
  }
  .demo-footer {
    flex-wrap: wrap;
    padding: 14px;
  }
  .demo-footer > span {
    width: 100%;
  }
}
</style>
