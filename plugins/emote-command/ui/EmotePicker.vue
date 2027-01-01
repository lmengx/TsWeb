<script setup>
import { ref, computed, nextTick, watch, onMounted, onUnmounted } from 'vue';
import { emoteName } from './search.js';
import { gameEmote, groupGameEmotes, searchGameEmotes } from './game-emotes.js';
import EmoteSprite from './EmoteSprite.vue';
const props = defineProps({ modelValue: Number, disabled: Boolean });
const emit = defineEmits(['update:modelValue']);
const opened = ref(false), keyword = ref(''), custom = ref(''), error = ref('');
const trigger = ref(null), panel = ref(null), search = ref(null);
const picked = ref(0), category = ref('');
const composing = ref(false);
const groups = computed(() => groupGameEmotes(searchGameEmotes(keyword.value)).filter(group => !category.value || group.key === category.value));
const selected = computed(() => gameEmote(picked.value));
const visibleIds = computed(() => groups.value.flatMap(group => group.items.map(item => item.id)));
const tabStopId = computed(() => visibleIds.value.includes(picked.value) ? picked.value : visibleIds.value[0]);
async function open() {
  if (props.disabled) return;
  if (opened.value) return close();
  keyword.value = ''; custom.value = ''; error.value = ''; category.value = ''; composing.value = false; picked.value = props.modelValue;
  opened.value = true;
  await nextTick();
  if (opened.value) search.value?.focus();
}
function close(restore = true) {
  if (!opened.value) return;
  opened.value = false;
  if (restore) nextTick(() => trigger.value?.focus());
}
function preview(id) { picked.value = id; }
function focusEmote(id) {
  if (id === undefined) return;
  preview(id);
  panel.value.querySelector(`[data-emote-id="${id}"]`)?.focus();
}
function isComposing(event) { return composing.value || event.isComposing || event.keyCode === 229; }
function apply(id = picked.value) {
  if (!opened.value || props.disabled || !Number.isInteger(id) || id < 0 || id > 255) return;
  emit('update:modelValue', id); close();
}
function confirmCustom() {
  const id = Number(custom.value);
  if (custom.value === '' || !Number.isInteger(id) || id < 0 || id > 255) { error.value = '请输入 0–255 的整数 ID'; return; }
  apply(id);
}
function reset() { category.value = ''; keyword.value = ''; }
function outside(event) {
  if (opened.value && !panel.value?.contains(event.target) && !trigger.value?.contains(event.target)) close();
}
function focusable() {
  return [...panel.value.querySelectorAll('button,input,summary,[tabindex="0"]')].filter(el => !el.disabled && el.tabIndex >= 0 && (!el.closest('details') || el.closest('details').open || el.tagName === 'SUMMARY'));
}
function keydown(event) {
  if (!opened.value || isComposing(event)) return;
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
  if (event.key === 'Tab') {
    const items = focusable(), index = items.indexOf(document.activeElement);
    if (index < 0 || (!event.shiftKey && index === items.length - 1) || (event.shiftKey && index === 0)) {
      event.preventDefault(); (event.shiftKey ? items.at(-1) : items[0])?.focus();
    }
  }
}
function searchKey(event) {
  if (isComposing(event)) return;
  if (event.key === 'ArrowDown') { event.preventDefault(); focusEmote(tabStopId.value); }
  if (event.key === 'Enter' && visibleIds.value.length) { event.preventDefault(); apply(visibleIds.value.includes(picked.value) ? picked.value : visibleIds.value[0]); }
}
function gridKey(event, id) {
  if (isComposing(event)) return;
  const index = visibleIds.value.indexOf(id);
  const grid = event.currentTarget.parentElement;
  const columns = Math.max(1, window.getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
  const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
  let target;
  if (event.key in move) target = Math.max(0, Math.min(visibleIds.value.length - 1, index + move[event.key]));
  else if (event.key === 'Home') target = 0;
  else if (event.key === 'End') target = visibleIds.value.length - 1;
  if (target !== undefined) { event.preventDefault(); focusEmote(visibleIds.value[target]); }
}
watch(() => props.modelValue, () => close());
watch(() => props.disabled, value => { if (value) close(false); });
onMounted(() => { document.addEventListener('pointerdown', outside); document.addEventListener('keydown', keydown); });
onUnmounted(() => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', keydown); });
</script>
<template>
  <div class="emote-picker">
    <button ref="trigger" type="button" class="picker-trigger" :disabled="disabled" :aria-expanded="opened" aria-haspopup="dialog" aria-label="选择触发表情" @click="open">
      <span><EmoteSprite :id="modelValue" /><b>{{ modelValue }}</b><span>{{ emoteName(modelValue) }}</span></span><span aria-hidden="true">⌄</span>
    </button>
    <Teleport to="#tsweb-overlays">
      <div v-if="opened" class="picker-backdrop" @click.self="close()">
        <section ref="panel" class="picker-panel" role="dialog" aria-modal="true" aria-label="原版表情图鉴" @compositionstart.capture="composing = true" @compositionend.capture="composing = false">
          <header class="picker-heading"><div><h2>表情图鉴</h2><span>151 个原版表情 · 7 个分类</span></div><button class="picker-text" type="button" aria-label="关闭表情选择器" @click="close()">✕</button></header>
          <div class="picker-tools"><input ref="search" v-model="keyword" type="search" aria-label="搜索表情" placeholder="搜索中文、英文或 ID" @keydown="searchKey" /><button class="picker-text" type="button" @click="reset">全部展开</button></div>
          <div class="picker-results" aria-label="表情预设">
            <section v-for="group in groups" :key="group.key" class="picker-group">
              <button class="picker-category" type="button" :aria-pressed="category === group.key" :title="`筛选${group.name}`" @click="category = category === group.key ? '' : group.key">{{ group.name }}<small>{{ group.items.length }}</small></button>
              <div class="picker-grid"><button v-for="item in group.items" :key="item.id" type="button" class="picker-tile" :class="{ selected: picked === item.id }" :data-emote-id="item.id" :tabindex="item.id === tabStopId ? 0 : -1" :aria-label="`${item.name}，ID ${item.id}`" :title="`${item.name} · ${item.englishName} · #${item.id}`" :aria-pressed="picked === item.id" @click="preview(item.id)" @keydown="gridKey($event, item.id)"><EmoteSprite :id="item.id" /></button></div>
            </section>
            <p v-if="!groups.length" class="picker-muted">没有匹配的表情，可填写自定义 ID。</p>
          </div>
          <div class="picker-selection">
            <div class="picker-preview"><EmoteSprite :id="picked" large /></div>
            <div class="picker-description"><strong>{{ emoteName(picked) }} <small>#{{ picked }}</small></strong><span v-if="selected">{{ selected.englishName }}</span><span v-else>无原始图像预览</span></div>
            <button type="button" class="picker-apply" @click="apply()">使用此表情</button>
          </div>
          <details class="picker-advanced"><summary>自定义表情 ID（0–255）</summary><form class="picker-custom" @submit.prevent="confirmCustom"><input v-model="custom" type="number" min="0" max="255" step="1" aria-label="自定义表情 ID" placeholder="输入 ID" /><button type="submit" class="picker-text">使用 ID</button></form><p class="picker-muted">151–255 没有原始图像，实际显示取决于游戏客户端。</p><p v-if="error" class="picker-error" role="alert">{{ error }}</p></details>
        </section>
      </div>
    </Teleport>
  </div>
</template>
<style scoped>
.emote-picker{min-width:0}.picker-trigger{display:flex;align-items:center;justify-content:space-between;width:100%;min-height:42px;padding:6px 12px;background:var(--input);border:1px solid var(--border);border-radius:9px;color:var(--text);font:inherit;text-align:left;cursor:pointer}.picker-trigger>span:first-child{display:flex;gap:10px;align-items:center}.picker-trigger b{color:var(--accent);font:13px var(--mono)}
.picker-backdrop{position:fixed;inset:0;z-index:10002;display:grid;place-items:center;padding:12px;background:#0008}.picker-panel{box-sizing:border-box;width:min(820px,100%);max-height:calc(100dvh - 24px);overflow:auto;padding:14px;background:var(--surface-solid);color:var(--text);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow-sm);font-family:var(--font,sans-serif);font-size:13px;line-height:1.45}.picker-panel *{box-sizing:border-box}.picker-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}.picker-heading>div{display:flex;align-items:baseline;gap:12px}.picker-heading h2{margin:0;font-size:17px;font-weight:600}.picker-heading span{font-size:11px;color:var(--muted)}.picker-tools{display:flex;gap:10px;align-items:center;margin-bottom:12px}.picker-panel input{min-width:0;width:100%;padding:8px 10px;background:var(--input);border:1px solid var(--border);border-radius:7px;color:var(--text);font:inherit}.picker-text{flex:none;padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text);font-family:inherit;font-size:11px;line-height:1.45;cursor:pointer}.picker-results{display:flex;flex-direction:column;gap:12px;margin:0 0 12px}.picker-group{display:grid;grid-template-columns:76px minmax(0,1fr);gap:10px;align-items:start}.picker-category{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:30px;padding:3px 0;border:0;background:transparent;color:var(--muted);font:inherit;font-size:11px;text-align:left;cursor:pointer}.picker-category small{opacity:.65;font-size:10px}.picker-category[aria-pressed=true]{color:var(--accent)}.picker-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(36px,1fr));gap:2px}.picker-tile{display:flex;justify-content:center;align-items:center;height:30px;min-width:0;padding:0;border:0;border-radius:5px;background:transparent;cursor:pointer}.picker-tile:hover,.picker-tile.selected{background:color-mix(in srgb,var(--primary) 16%,transparent)}.picker-tile.selected{box-shadow:inset 0 0 0 1px var(--accent)}.picker-panel button:focus-visible,.picker-panel summary:focus-visible{outline:2px solid var(--accent);outline-offset:1px}.picker-selection{display:flex;align-items:center;gap:12px;padding:6px 10px;border:1px solid var(--border);border-radius:9px;background:var(--input)}.picker-preview{display:flex;align-items:center;justify-content:center;width:68px;height:56px;flex:none}.picker-description{display:flex;flex-direction:column;min-width:0;flex:1}.picker-description strong{font-size:13px}.picker-description small{color:var(--muted);font-family:var(--mono);font-weight:400}.picker-description>span{color:var(--muted);font-size:11px;overflow-wrap:anywhere}.picker-apply{flex:none;padding:9px 14px;background:var(--primary);color:#fff;border:0;border-radius:7px;font:inherit;cursor:pointer}.picker-advanced{margin-top:10px;font-size:11px;color:var(--muted)}.picker-advanced summary{cursor:pointer}.picker-custom{display:flex;gap:8px;margin-top:8px}.picker-custom input{flex:1}.picker-muted{color:var(--muted);font-size:11px;margin:8px 0 0}.picker-error{color:var(--danger);margin:8px 0 0}.picker-panel button:disabled,.picker-trigger:disabled{opacity:.5;cursor:default}
@media(max-width:560px){.picker-heading>div{display:block}.picker-group{grid-template-columns:minmax(0,1fr);gap:4px}.picker-category{flex-direction:row;align-items:center;gap:6px;min-height:18px;padding:0}.picker-panel input{font-size:16px}.picker-selection{display:grid;grid-template-columns:68px minmax(0,1fr)}.picker-apply{grid-column:1/-1}.picker-heading span{font-size:10px}}
@media(pointer:coarse){.picker-grid{grid-template-columns:repeat(auto-fill,minmax(44px,1fr))}.picker-tile{height:44px}}
</style>
