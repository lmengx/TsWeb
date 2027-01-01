import { computed, ref } from "vue";

// These names are display labels. User presets are scoped to an account and a server.
const standard = {
  name: "标准重开", actions: ["base.characters", "house.clear", "anti-cheat.logs"], notice: 60,
};
const mapOnly = { name: "只换地图", actions: [], notice: 30 };
export const builtins = [standard, mapOnly];

export function useResetPresets(data, actions, request, act, error, info) {
  const selected = ref([]), seconds = ref(60), source = ref(null);
  const editor = ref(""), name = ref("");
  const saved = computed(() => data.value.presets || []);
  const customName = computed(() => source.value?.custom && saved.value.some(p => p.name === source.value.name)
    ? source.value.name : "");
  const existing = computed(() => saved.value.find(p => p.name === name.value));
  const reserved = computed(() => !existing.value && builtins.some(p => p.name === name.value));
  const missing = ids => ids.filter(id => !actions.value.some(a => a.id === id));
  const unavailable = computed(() => missing(selected.value));
  const matches = p => p.notice === seconds.value &&
    p.actions.length === selected.value.length && p.actions.every(id => selected.value.includes(id));
  const active = computed(() => {
    if (!source.value) return null;
    const p = source.value.custom ? saved.value.find(p => p.name === source.value.name) : source.value;
    return p && matches(p) ? source.value : null;
  });
  const label = computed(() => active.value
    ? (active.value.custom ? "自定义 · " : "") + active.value.name
    : source.value ? source.value.name + "（已调整）" : "本次自定义");
  function apply(p, custom = false) {
    if (missing(p.actions).length) return;
    source.value = { ...p, custom };
    selected.value = [...p.actions];
    seconds.value = p.notice;
    error.value = "";
  }
  function reset() {
    editor.value = "";
    name.value = "";
    apply(missing(standard.actions).length ? mapOnly : standard);
  }
  function edit(removeName, update = false) {
    name.value = removeName || (update ? customName.value : "");
    editor.value = removeName ? "delete" : "save";
    error.value = "";
  }
  function save() {
    const remove = editor.value === "delete";
    const input = { name: name.value, remove, actions: [...selected.value], notice: seconds.value };
    if (!input.name || (!remove && (reserved.value || unavailable.value.length))) return;
    return act(remove ? "删除中" : "保存中", async current => {
      const result = await request("preset", { method: "POST", json: input });
      if (!current()) return;
      data.value.presets = result.presets;
      editor.value = "";
      if (!remove) source.value = { name: input.name, custom: true };
      else if (source.value?.custom && source.value.name === input.name) source.value = null;
      info.value = remove ? "已删除方案，本次参数保留" : "已保存「" + input.name + "」，未提交任务";
    });
  }
  return { selected, seconds, saved, active, label, missing, unavailable, apply, reset, customName,
    editor, name, existing, reserved, edit, save };
}
