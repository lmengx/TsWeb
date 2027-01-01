<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { useHost, useDirtyGuard } from '@tsweb/client';
const props = defineProps({ roundId: String });
const host = useHost(), state = ref(null), draft = ref(null), baseline = ref(''), loading = ref(true), busy = ref(false), previewing = ref(false), error = ref(''), previewError = ref(''), message = ref(''), images = ref([]), scenario = ref('sample');
const lifetime = new AbortController();
let alive = true, generation = 0;
const dirty = computed(() => !!draft.value && JSON.stringify(draft.value) !== baseline.value);
useDirtyGuard(() => dirty.value);
defineExpose({ dirty, busy });
function accept(value) { state.value = value; draft.value = { ...value.config }; baseline.value = JSON.stringify(draft.value); }
async function load() {
  loading.value = true; error.value = '';
  try { const value = await host.api('/api/vote/admin/rendering', { signal: lifetime.signal }); if (alive) accept(value); }
  catch (err) { if (alive) error.value = err.message; }
  finally { if (alive) loading.value = false; }
}
async function save() {
  if (busy.value || !dirty.value) return;
  busy.value = true; error.value = ''; message.value = '';
  try {
    const value = await host.api('/api/vote/admin/rendering', { method: 'POST', json: { config: { ...draft.value }, revision: state.value.revision }, signal: lifetime.signal });
    if (alive) { accept(value); message.value = '图片样式已保存，下一条投票消息即时生效。'; }
  } catch (err) { if (alive) error.value = err.message; }
  finally { if (alive) busy.value = false; }
}
async function preview() {
  const request = ++generation;
  previewing.value = true; previewError.value = ''; images.value = [];
  try {
    const value = await host.api('/api/vote/admin/rendering/preview', { method: 'POST', json: { config: { ...draft.value }, scenario: scenario.value, roundId: props.roundId }, signal: lifetime.signal });
    if (alive && request === generation) images.value = value.images;
  } catch (err) { if (alive && request === generation) previewError.value = err.message; }
  finally { if (alive && request === generation) previewing.value = false; }
}
onMounted(load);
onBeforeUnmount(() => { alive = false; generation++; lifetime.abort(); });
</script>
<template>
  <section class="vote-dialog vote-render-settings">
    <p>投票插件独立管理图片样式；保存于 data/vote/rendering.json。预览只在此页面显示。</p>
    <p v-if="loading" role="status">正在读取图片样式…</p>
    <p v-if="error" class="failure" role="alert">{{ error }} <button v-if="!draft" @click="load">重试</button></p>
    <template v-if="draft">
      <p v-if="!state.engine.loaded" class="engine-note">未安装或未启用图片渲染引擎。可先保存样式；到插件市场启用「QQ 图片渲染」后可预览和发送图片。</p>
      <p v-else-if="!state.engine.enabled" class="engine-note">图片渲染引擎已关闭，投票当前发送文字；此处仍可预览。</p>
      <form @submit.prevent="save">
        <fieldset :disabled="busy">
          <label class="check"><input v-model="draft.enabled" type="checkbox" /> 使用图片回复投票</label>
          <label>主题<select v-model="draft.theme"><option value="mist">A · 白纸公报</option><option value="space">B · 午夜信号</option><option value="pixel">C · 苔原手札</option><option value="cream">D · 海盐票根</option></select></label>
          <label>主题色（留空使用默认，操作状态使用独立配色）<span class="color-row"><input v-model="draft.accent" placeholder="例如 #5a765f" maxlength="7" aria-label="自定义强调色" /><button type="button" @click="draft.accent = ''">恢复默认</button></span></label>
          <label>每张图片最多显示的选项数<input v-model.number="draft.optionsPerPage" type="number" min="6" max="30" step="1" /></label>
          <small>默认 20 项。按完整选项分组，每页重复轮次标题与状态；多张图片合并为一条 QQ 回复。</small>
          <label class="check"><input v-model="draft.showDescription" type="checkbox" /> 显示投票说明（过长时自动分页）</label>
        </fieldset>
        <div class="actions"><span>{{ dirty ? '有未保存修改' : '当前样式已保存' }}</span><button class="save" type="submit" :disabled="busy || !dirty">{{ busy ? '保存中…' : '保存图片样式' }}</button></div>
      </form>
      <p v-if="message" role="status">{{ message }}</p>
      <div class="preview-actions"><label>预览内容<select v-model="scenario"><option value="sample">常规示例</option><option value="voted">投票成功示例</option><option value="proposed">提案成功示例</option><option value="long">45 选项分页示例</option><option v-if="roundId" value="current">当前轮次真实结果</option></select></label><button :disabled="previewing || !state.engine.loaded" @click="preview">{{ previewing ? '生成中…' : '预览当前草稿' }}</button></div>
      <p v-if="previewError" class="failure" role="alert">{{ previewError }}</p>
      <p v-if="images.length">共 {{ images.length }} 张图片，按以下顺序显示。</p>
      <figure v-for="(src, i) in images" :key="i"><figcaption>第 {{ i + 1 }} / {{ images.length }} 页</figcaption><img :src="src" :alt="`投票图片预览第 ${i + 1} 页`" /></figure>
    </template>
  </section>
</template>
<style scoped>
.vote-render-settings.vote-render-settings { padding: 24px; color: var(--text); font-size: 13px; line-height: 1.7; }
.vote-render-settings.vote-render-settings p { margin: 0 0 16px; color: var(--muted); overflow-wrap: anywhere; }
.vote-render-settings.vote-render-settings fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 18px; min-width: 0; }
.vote-render-settings.vote-render-settings label { display: grid; gap: 6px; font-weight: 500; }
.vote-render-settings.vote-render-settings .check { display: flex; align-items: center; gap: 8px; }
.vote-render-settings.vote-render-settings input:not([type=checkbox]), .vote-render-settings.vote-render-settings select { min-width: 0; width: 100%; box-sizing: border-box; padding: 10px 12px; color: var(--text); background: var(--surface); border: 1px solid var(--line); border-radius: 8px; font: inherit; }
.vote-render-settings.vote-render-settings input[type=checkbox] { accent-color: var(--accent); }
.color-row, .actions, .preview-actions { display: flex; align-items: center; gap: 12px; }
.color-row input { flex: 1; }
.actions { justify-content: space-between; margin: 24px 0; }
.preview-actions { border-top: 1px solid var(--line); padding-top: 24px; align-items: flex-end; }
.preview-actions label { flex: 1; }
.vote-render-settings.vote-render-settings button { padding: 9px 12px; background: var(--raised); color: var(--text); border: 1px solid var(--line); border-radius: 8px; font: inherit; cursor: pointer; flex-shrink: 0; }
.vote-render-settings.vote-render-settings button.save { color: var(--vote-primary-ink, white); background: var(--accent); }
.vote-render-settings.vote-render-settings button:hover:not(:disabled) { background: var(--raised); border-color: var(--accent); }
.vote-render-settings.vote-render-settings button.save:hover:not(:disabled) { background: var(--accent-strong); }
.vote-render-settings.vote-render-settings button:disabled { opacity: .5; cursor: not-allowed; }
small, .actions span { color: var(--muted); }
.vote-render-settings.vote-render-settings .engine-note { background: var(--raised); padding: 12px; border-radius: 8px; }
.vote-render-settings.vote-render-settings .failure { color: #d46b75; }
figure { margin: 20px 0 0; }
figcaption { margin-bottom: 8px; color: var(--muted); }
img { display: block; width: 100%; height: auto; border-radius: 8px; }
</style>
