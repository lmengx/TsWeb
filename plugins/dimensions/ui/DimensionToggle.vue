<script setup>
defineOptions({ inheritAttrs: false })
const props = defineProps({ modelValue: Boolean, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'change'])
function change(event) {
  emit('update:modelValue', event.target.checked)
  emit('change', event)
}
</script>

<template>
  <span class="dimension-toggle">
    <input v-bind="$attrs" type="checkbox" role="switch" :checked="!!props.modelValue" :aria-checked="!!props.modelValue" :disabled="disabled" @change="change" />
    <span class="dimension-toggle-track" aria-hidden="true" />
  </span>
</template>

<style scoped>
/* The track is a separate element: host checkbox dimensions cannot resize it. */
.dimension-toggle{position:relative;display:inline-flex;vertical-align:middle;flex:0 0 42px;width:42px;height:24px;min-width:42px;isolation:isolate;line-height:1;align-self:center}
.dimension-toggle>input[type=checkbox]{position:absolute;inset:0;z-index:1;width:100%;height:100%;min-width:0;min-height:0;padding:0;margin:0;opacity:0;cursor:pointer;appearance:none;border:0;border-radius:999px}
.dimension-toggle>input[type=checkbox]::before,.dimension-toggle>input[type=checkbox]::after{content:none;display:none}
.dimension-toggle-track{display:block;box-sizing:border-box;width:42px;height:24px;flex-shrink:0;border:1px solid light-dark(#bbcbd4,#3a5060);border-radius:999px;background:light-dark(#d9e3e9,#293e4d);box-shadow:inset 0 1px 2px #0000000c;pointer-events:none;transition:background .18s,border-color .18s,box-shadow .18s}
.dimension-toggle-track::after{content:'';position:absolute;left:3px;top:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px #0000002b;transition:transform .18s cubic-bezier(.2,.7,.3,1)}
.dimension-toggle>input:checked+.dimension-toggle-track{background:var(--primary);border-color:var(--primary)}
.dimension-toggle>input:checked+.dimension-toggle-track::after{transform:translateX(18px)}
.dimension-toggle>input:hover:not(:disabled)+.dimension-toggle-track{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 10%,transparent)}
.dimension-toggle>input:focus-visible+.dimension-toggle-track{outline:2px solid var(--accent);outline-offset:3px}
.dimension-toggle>input:disabled{cursor:not-allowed}.dimension-toggle>input:disabled+.dimension-toggle-track{opacity:.45}
@media(prefers-reduced-motion:reduce){.dimension-toggle-track,.dimension-toggle-track::after{transition:none}}
</style>
