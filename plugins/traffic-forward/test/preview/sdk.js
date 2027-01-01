import { inject, onMounted, onUnmounted } from 'vue';
export const HostKey = Symbol.for('tsweb.vue.host');
export const useHost = () => inject(HostKey);
export function useDirtyGuard(dirty) {
  const guard = event => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } };
  onMounted(() => window.addEventListener('beforeunload', guard));
  onUnmounted(() => window.removeEventListener('beforeunload', guard));
}
