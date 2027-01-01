<script setup>
import { nextTick, onMounted, onUnmounted, ref } from 'vue';

defineOptions({ inheritAttrs: false });
const props = defineProps({ modal: Boolean, running: Boolean, context: String });
const emit = defineEmits(['close']);
const dialog = ref(null);
// 独立预览页没有宿主浮层时，原生 dialog 仍可就地进入浏览器顶层。
const hasOverlay = typeof document !== 'undefined' && !!document.getElementById('tsweb-overlays');
let previousOverflow, previousFocus;
function close() { if (!props.running) emit('close'); }
function backdrop(event) {
  if (!props.modal || event.target !== dialog.value) return;
  const rect = dialog.value.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
}
onMounted(async () => {
  if (!props.modal) return;
  previousFocus = document.activeElement;
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  await nextTick();
  if (!dialog.value) return;
  if (typeof dialog.value.showModal === 'function') dialog.value.showModal();
  else dialog.value.setAttribute('open', '');
  dialog.value.querySelector('[data-preview-close]')?.focus();
});
onUnmounted(() => {
  if (!props.modal) return;
  document.body.style.overflow = previousOverflow ?? '';
  if (previousFocus?.isConnected) previousFocus.focus();
});
</script>

<template>
  <Teleport to="#tsweb-overlays" :disabled="!modal || !hasOverlay">
    <component
      :is="modal ? 'dialog' : 'section'"
      ref="dialog"
      v-bind="$attrs"
      class="history-page hc-production ha-production tsweb-ui rollback-preview-root"
      :class="{ 'rollback-modal': modal, 'rollback-inline': !modal }"
      aria-labelledby="rollback-preview-title"
      :aria-modal="modal ? true : undefined"
      @cancel.prevent="close"
      @click="backdrop"
    >
      <section class="panel preview rollback-shell">
        <header class="rollback-header">
          <h3 id="rollback-preview-title">
            <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 4v6h6M3.4 10a9 9 0 1 1 1.3 7M12 7v5l3.5 2"/>
            </svg>
            {{ modal ? "回档预览" : "回退预览" }}
          </h3>
          <span v-if="context" class="preview-context">{{ context }}</span>
          <button v-if="modal" data-preview-close type="button" aria-label="关闭回退预览" :disabled="running" @click="close"><span aria-hidden="true">×</span></button>
        </header>
        <div class="rollback-body"><slot /></div>
        <footer class="rollback-footer"><slot name="actions" /></footer>
      </section>
    </component>
  </Teleport>
</template>

<style scoped>
.rollback-preview-root { box-sizing: border-box; color: var(--text); font-family: inherit; }
.rollback-modal { width: min(1120px, calc(100vw - 48px)); max-width: none; max-height: calc(100dvh - 48px); height: min(800px, calc(100dvh - 48px)); padding: 0; margin: auto; border: 1px solid var(--border); border-radius: 16px; background: var(--surface-solid, #11182a); box-shadow: var(--shadow-lg); overflow: hidden; }
.rollback-modal:not([open]) { display: none; }
.rollback-modal[open] { display: flex; }
.rollback-modal::backdrop { background: #030812b8; backdrop-filter: blur(4px); }
.rollback-inline { margin-top: 16px; }
.rollback-inline .rollback-body :deep(.conflict-layout) { max-height: 520px; }
.rollback-preview-root .rollback-shell { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; min-width: 0; margin: 0; padding: 0; border: 0; border-radius: inherit; background: var(--surface-solid, #11182a); }
.rollback-header { display: flex; justify-content: space-between; align-items: center; flex: none; gap: 16px; padding: 14px 22px; border-bottom: 1px solid var(--border); }
.rollback-header h3 { display:flex; align-items:center; gap:10px; margin:0; font-size:18px; }
.preview-context { flex:1; font-size:13px; color:var(--muted); overflow-wrap:anywhere; }
.rollback-header h3 { flex:none; }
@media(max-width:540px) {
  .rollback-header { flex-wrap:wrap; gap:6px 12px; }
  .preview-context { order:1; flex-basis:100%; font-size:12px; }
}
.rollback-header svg { color:var(--accent); }
.rollback-header button[data-preview-close] { display:grid; place-items:center; flex:none; width:34px; height:34px; border:0; border-radius:8px; padding:0; background:var(--input); color:var(--muted); }
.rollback-header button[data-preview-close]:hover { background:var(--surface-raised); color:var(--text); }
.rollback-header button span { font-size: 21px; line-height: 1; }
.rollback-body { display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 16px 22px; gap: 12px; }
.rollback-footer { flex: none; padding: 14px 22px; border-top: 1px solid var(--border); background: var(--surface-solid, #11182a); box-shadow: 0 -6px 16px #00000008; }
.rollback-body :deep(.rollback-overview) { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border: 1px solid var(--border); border-radius: 10px; background: var(--input); flex: none; }
.rollback-body :deep(.rollback-overview > div) { padding: 12px 16px; display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.rollback-body :deep(.rollback-overview > div + div) { border-left: 1px solid var(--border); }
.rollback-body :deep(.rollback-overview strong) { font-size: 24px; line-height: 1.2; font-variant-numeric: tabular-nums; }
.rollback-body :deep(.rollback-overview span) { font-size: 12px; color: var(--muted); }
.rollback-body :deep(.rollback-overview .has-conflicts) { color: var(--warn); }
.rollback-body :deep(.rollback-overview .has-forces) { color: var(--danger); }
.rollback-body :deep(.rollback-explanation) { margin: 0; font-size: 12px; line-height: 1.65; color: var(--muted); flex: none; }
.rollback-body :deep(.rollback-conflict-toolbar) { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; flex: none; }
.rollback-body :deep(.rollback-conflict-toolbar > strong) { font-size: 13px; }
.rollback-body :deep(.check) { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); }
.rollback-body :deep(input[type="checkbox"]) { width: 15px; height: 15px; flex: none; margin: 0; accent-color: var(--accent); }
.rollback-body :deep(.conflict-layout) { display: grid; grid-template-columns: minmax(240px, 30%) minmax(0, 1fr); gap: 18px; margin: 0; min-height: 200px; flex: 1; }
.rollback-body :deep(.conflicts) { max-height: none; min-height: 0; overflow: auto; overscroll-behavior: contain; margin: 0; padding: 0 4px 0 0; list-style: none; }
.rollback-body :deep(.conflicts li) { margin: 0 0 8px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-solid); }
.rollback-body :deep(.conflicts li.active) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 7%, var(--surface-solid)); }
.rollback-body :deep(.conflict-link) { display: block; width: 100%; min-width: 0; margin: 0 0 10px; padding: 0; border: 0; background: transparent; text-align: left; color: var(--text); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.rollback-body :deep(.conflict-link small) { display: block; color: var(--muted); font-size: 11px; line-height: 1.6; margin-top: 6px; }
.rollback-body :deep(.conflict-detail) { min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; border: 1px solid var(--border); border-radius: 10px; padding: 16px; background: var(--input); }
.rollback-body :deep(.conflict-detail h4) { margin: 0 0 8px; font-size: 14px; }
.rollback-body :deep(.conflict-detail > p) { margin: 0 0 12px; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.rollback-body :deep(.cell-table) { max-height: none; overflow: visible; margin: 12px 0; }
.rollback-body :deep(.cell-table table) { width: 100%; border-collapse: collapse; font-size: 12px; table-layout: fixed; }
.rollback-body :deep(.cell-table th) { position: sticky; top: -16px; background: var(--surface-solid); z-index: 1; text-align: left; }
.rollback-body :deep(.cell-table td), .rollback-body :deep(.cell-table th) { padding: 10px 8px; border-bottom: 1px solid var(--border); vertical-align: top; overflow-wrap: anywhere; }
.rollback-body :deep(.cell-table th:first-child) { width: 120px; }
.rollback-body :deep(.cell-table td:first-child) { white-space: normal; font-variant-numeric: tabular-nums; }
.rollback-body :deep(.hd-item-label) { white-space: normal; align-items: center; overflow-wrap: anywhere; gap: 6px; font-size: 12px; }
.rollback-body :deep(.hd-item-image) { width: 24px; height: 24px; flex: 0 0 24px; }
.rollback-body :deep(.rollback-no-conflicts) { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; flex: 1; min-height: 180px; border: 1px dashed var(--border); border-radius: 10px; background: color-mix(in srgb, var(--ok) 5%, var(--surface-solid)); text-align: center; padding: 24px; }
.rollback-body :deep(.rollback-no-conflicts > span) { font-size: 26px; color: var(--ok); }
.rollback-body :deep(.rollback-no-conflicts p) { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.rollback-footer :deep(.execute) { display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; align-items: center; padding: 0; border: 0; font-size: 12px; }
.rollback-footer :deep(.execute .danger:disabled) { background:var(--input); border:1px solid var(--border); opacity:1; color:var(--muted); }
.rollback-footer :deep(.execute strong) { flex: 1 1 240px; font-weight: 500; line-height: 1.7; }
.rollback-footer :deep(.execute .danger) { flex: 0 0 auto; min-height: 40px; padding: 9px 20px; background: var(--danger); color: var(--bg); }
@media (min-width: 721px) { .rollback-modal .rollback-body { overflow: hidden; } }
@media (min-width: 721px) and (max-height: 600px) {
  .rollback-modal .rollback-body { overflow: auto; }
  .rollback-modal .rollback-body :deep(.conflict-layout) { flex: none; height: 300px; }
}
@media (max-width: 720px) {
  .rollback-modal { width: calc(100vw - 24px); height: calc(100dvh - 24px); max-height: calc(100dvh - 24px); border-radius: 12px; }
  .rollback-header { padding: 10px 16px; }
  .rollback-body { padding: 12px 16px; gap: 8px; }
  .rollback-footer { padding: 12px 16px; }
  .rollback-body :deep(.rollback-overview > div) { display: grid; gap: 5px; padding: 10px; }
  .rollback-body :deep(.rollback-overview strong) { font-size: 22px; }
  .rollback-body :deep(.rollback-overview span) { font-size: 11px; }
  .rollback-body :deep(.conflict-layout) { display: block; flex: none; }
  .rollback-body :deep(.conflicts) { display: flex; gap: 8px; max-height: 180px; overflow: auto; margin-bottom: 14px; padding-bottom: 6px; scroll-snap-type: x proximity; }
  .rollback-body :deep(.conflicts li) { flex: 0 0 220px; margin: 0; scroll-snap-align: start; }
  .rollback-body :deep(.conflict-detail) { overflow: visible; padding: 12px; }
  .rollback-body :deep(.cell-table th:first-child) { width: 88px; }
  .rollback-body :deep(.cell-table td), .rollback-body :deep(.cell-table th) { padding: 8px 4px; font-size: 11px; }
  .rollback-body :deep(.cell-table th) { position: static; }
  .rollback-body :deep(.cell-table .hd-item-image) { display: none; }
  .rollback-footer :deep(.execute) { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .rollback-footer :deep(.execute .danger) { width: 100%; }
}
.rollback-modal.history-simple-plan { width:min(1170px, calc(100vw - 32px)); height:fit-content; }
.history-simple-plan .rollback-shell { height:fit-content; max-height:calc(100dvh - 48px); }
.history-simple-plan .rollback-body { flex:1 1 auto; overflow:auto; }
.history-simple-plan .rollback-body :deep(.history-plan-context) { margin:0; }
@media(max-height:620px), (max-width:720px) {
  .history-simple-plan .rollback-body :deep(.history-changes) { flex:none; }
}
.rollback-modal.history-visual-plan .rollback-body { overflow:auto; }
.history-visual-plan .rollback-body :deep(.conflict-layout) { flex:none; height:clamp(260px,35dvh,430px); }
.history-visual-plan .rollback-body :deep(.rollback-conflict-toolbar) { padding-top:12px; border-top:1px solid var(--border); }
.history-visual-plan .rollback-body :deep(.rollback-conflict-toolbar strong) { color:var(--warn); }
.rollback-body :deep(.cell-table summary) { cursor:pointer; font-size:12px; color:var(--accent); margin-bottom:8px; }
@media(max-width:720px) {
  .history-visual-plan .rollback-body :deep(.conflict-layout) { height:auto; }
}
</style>
