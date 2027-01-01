<script setup>
import UiModal from "./UiModal.vue";
import NavIcon from "./NavIcon.vue";
defineProps({
  title: String,
  danger: Boolean,
  cancelLabel: { type: String, default: "取消" },
  busyLabel: { type: String, default: "保存中…" },
  closeOnBackdrop: { type: Boolean, default: true },
  subtitle: String,
  icon: String,
  busy: Boolean,
  disabled: Boolean,
  submitLabel: String,
});
defineEmits(["close", "submit"]);
</script>

<template>
  <UiModal :title="title" :close-on-backdrop="!busy && closeOnBackdrop" @close="!busy && $emit('close')">
    <template #title>
      <div class="account-dialog-heading" :class="{ 'password-heading': icon === 'lock' }">
        <span class="dialog-tile" :class="{ warning: danger }">
          <svg
            v-if="icon === 'trash'"
            width="25"
            height="25"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.65"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
          </svg>
          <NavIcon v-else-if="icon !== 'lock'" :name="icon" />
          <svg
            v-else
            width="25"
            height="25"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.65"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <rect x="4.5" y="10" width="15" height="11" rx="3" />
            <path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14v3" />
          </svg>
        </span>
        <div>
          <h2>{{ title }}</h2>
          <span class="dialog-subtitle">{{ subtitle }}</span>
        </div>
      </div>
    </template>
    <form
      class="account-dialog"
      :class="{ 'password-form': icon === 'lock' }"
      :aria-busy="busy"
      @submit.prevent="!busy && !disabled && $emit('submit')"
    >
      <slot />
      <footer>
        <slot name="secondary">
          <button type="button" :disabled="busy" @click="$emit('close')">{{ cancelLabel }}</button>
        </slot>
        <button type="submit" class="primary" :class="{ destructive: danger }" :disabled="busy || disabled">
          {{ busy ? busyLabel : submitLabel }}
        </button>
      </footer>
    </form>
  </UiModal>
</template>

<style scoped>
:global(.tsweb-ui .ui-modal:has(> .account-dialog)) {
  width: min(434px, 100%);
  padding: clamp(18px, 4vw, 28px);
  border-radius: 21px;
  background:
    radial-gradient(
      ellipse 110% 68% at 0 0,
      color-mix(in srgb, var(--primary) 16%, transparent),
      transparent 86%
    ),
    var(--surface-solid);
  border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border));
  box-shadow:
    inset 0 1px #ffffff12,
    0 22px 90px #04041f55;
}
:global(.tsweb-ui .ui-modal:has(> .account-dialog) > header) {
  border: 0;
  margin: 0 0 24px;
  padding: 0;
}
.account-dialog-heading {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}
.account-dialog-heading h2 {
  margin: 0;
  font-size: 19px;
  line-height: 1.45;
}
.dialog-subtitle {
  display: block;
  color: var(--muted);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.dialog-tile {
  display: grid;
  place-items: center;
  flex: none;
  width: 48px;
  height: 48px;
  color: #fff;
  border-radius: 15px;
  background: linear-gradient(145deg, #959aff, #6054d2 65%, #523ab1);
  box-shadow:
    inset 0 1px 2px #ffffff7a,
    0 5px 18px #5047c23b;
}

.dialog-tile.warning {
  background: linear-gradient(145deg, #fb919d, #d23f61 68%, #ad2853);
  box-shadow:
    inset 0 1px 2px #ffffff70,
    0 5px 18px #d23f6130;
}
.account-dialog button.primary.destructive {
  background: linear-gradient(115deg, #ce3551, #bd3157);
  border-color: transparent;
  color: white;
}
.account-dialog button.primary.destructive:hover:not(:disabled) {
  background: linear-gradient(115deg, #db405d, #cb3961);
}
.dialog-tile :deep(.nav-icon) {
  width: 25px;
  height: 25px;
}
.account-dialog footer {
  display: grid;
  grid-template-columns: 1fr 1.65fr;
  gap: 12px;
}
.account-dialog footer button {
  min-height: 43px;
  border-radius: 11px;
  font-size: 14px;
}
.account-dialog footer button[type="button"] {
  background-color: transparent;
  color: var(--muted);
}
</style>
