import { computed, reactive, ref } from "vue";

const clone = (value) => JSON.parse(JSON.stringify(value));
const differs = (entry) =>
  JSON.stringify(entry.edit) !== JSON.stringify(entry.saved);

// 每个页面保有自己的编辑会话；切换预设只换编辑目标，不自动下发。
export function useRulePresets(
  host,
  kind,
  edit,
  saved,
  fromBackend,
  toBackend,
) {
  const list = ref([]),
    selectedId = ref(""),
    appliedId = ref("");
  const busy = ref(false),
    ready = ref(false),
    error = ref("");
  const drafts = reactive(new Map());
  let generation = 0;
  const selectionPending = computed(() => selectedId.value !== appliedId.value);
  const dirty = computed(
    () => selectionPending.value || [...drafts.values()].some(differs),
  );
  const changedIds = computed(() =>
    [...drafts].filter(([, entry]) => differs(entry)).map(([id]) => id),
  );
  const otherDraftCount = computed(
    () => changedIds.value.filter((id) => id !== selectedId.value).length,
  );
  const currentName = computed(
    () =>
      list.value.find((p) => p.id === selectedId.value)?.name ||
      (appliedId.value ? "进入页面时的配置" : "服务器当前配置"),
  );
  const activeName = computed(
    () =>
      list.value.find((p) => p.id === appliedId.value)?.name ||
      "服务器当前配置",
  );

  async function request(path, options = {}) {
    const data = await host.api(path, {
      method: options.method || "GET",
      json: options.json,
      headers: { "x-server-id": host.state.serverId },
    });
    if (data?.error || data?.success === false || Number(data?.status) >= 400)
      throw Object.assign(new Error(data.error || "预设操作失败"), {
        status: Number(data.status),
      });
    if (
      !Array.isArray(data?.library?.presets) ||
      typeof data.library.selectedId !== "string"
    )
      throw new Error("预设库响应格式无效");
    return data.library;
  }
  function stash() {
    if (edit.value && saved.value)
      drafts.set(selectedId.value, { edit: edit.value, saved: saved.value });
  }
  async function load() {
    const version = generation,
      serverId = host.state.serverId;
    busy.value = true;
    error.value = "";
    try {
      const state = await request(`/api/anticheat/presets?kind=${kind}`);
      if (version !== generation || serverId !== host.state.serverId) return;
      list.value = state.presets;
      appliedId.value = state.selectedId;
      if (!ready.value) {
        selectedId.value = state.selectedId;
        stash(); // 初次展示游戏服真实配置，避免外部修改被预设库旧快照覆盖。
      }
      ready.value = true;
    } catch (err) {
      if (version === generation && serverId === host.state.serverId)
        error.value = err.message;
    } finally {
      if (version === generation) busy.value = false;
    }
  }
  function reset() {
    generation++;
    list.value = [];
    selectedId.value = appliedId.value = "";
    drafts.clear();
    ready.value = false;
    busy.value = false;
    error.value = "";
  }
  function select(id) {
    if (busy.value || !ready.value || id === selectedId.value) return;
    if (id && !list.value.some((p) => p.id === id)) return;
    stash();
    let entry = drafts.get(id);
    if (!entry) {
      const preset = list.value.find((p) => p.id === id);
      if (!preset) return;
      const baseline = fromBackend(preset.config);
      entry = { saved: baseline, edit: clone(baseline) };
      drafts.set(id, entry);
    }
    selectedId.value = id;
    saved.value = entry.saved;
    edit.value = entry.edit;
  }
  async function create({ source, name, sourceId = selectedId.value }) {
    if (busy.value || !ready.value) return false;
    const version = generation,
      serverId = host.state.serverId;
    busy.value = true;
    error.value = "";
    try {
      const draft =
        sourceId === selectedId.value ? edit.value : drafts.get(sourceId)?.edit;
      const state = await request("/api/anticheat/presets/create", {
        method: "POST",
        json: {
          kind,
          name,
          source,
          sourceId,
          ...(source === "copy" && draft
            ? { config: toBackend(clone(draft)) }
            : {}),
        },
      });
      if (version !== generation || serverId !== host.state.serverId)
        return false;
      list.value = state.presets;
      busy.value = false;
      select(state.createdId);
      return true;
    } catch (err) {
      if (version === generation && serverId === host.state.serverId)
        error.value = err.message;
      return false;
    } finally {
      if (version === generation) busy.value = false;
    }
  }
  async function save(snapshot, legacySave) {
    if (!ready.value || busy.value)
      throw new Error("请等待预设库加载完成后保存");
    const version = generation,
      serverId = host.state.serverId,
      id = selectedId.value;
    const preset = list.value.find((p) => p.id === id);
    busy.value = true;
    error.value = "";
    try {
      // 无预设时保持原接口兼容；切回服务器快照则通过新接口清除应用标记。
      if (!id && !appliedId.value) {
        const result = await legacySave(toBackend(snapshot));
        if (!result.success) throw new Error(result.error || "保存失败");
      } else {
        const state = await request("/api/anticheat/presets/apply", {
          method: "POST",
          json: {
            kind,
            id,
            revision: preset?.revision,
            config: toBackend(snapshot),
          },
        });
        if (version !== generation || serverId !== host.state.serverId)
          return false;
        list.value = state.presets;
        appliedId.value = state.selectedId;
      }
      if (version !== generation || serverId !== host.state.serverId)
        return false;
      saved.value = snapshot;
      stash();
      return true;
    } catch (err) {
      if (version !== generation || serverId !== host.state.serverId)
        return false;
      // 游戏服失败时，服务端已保留预设；读回自己的新版本，以便直接重试应用。
      if (err.message.startsWith("预设已保存，但应用到游戏服失败：")) {
        try {
          const state = await request(`/api/anticheat/presets?kind=${kind}`);
          const ownSave = state.presets.find((p) => p.id === id);
          if (
            version === generation &&
            serverId === host.state.serverId &&
            ownSave?.revision === preset.revision + 1 &&
            JSON.stringify(toBackend(fromBackend(ownSave.config))) ===
              JSON.stringify(toBackend(snapshot))
          ) {
            list.value = list.value.map((p) => (p.id === id ? ownSave : p));
          }
        } catch {
          /* 保留原错误，用户可刷新后重试。 */
        }
      }
      throw err;
    } finally {
      if (version === generation) busy.value = false;
    }
  }
  return reactive({
    list,
    selectedId,
    appliedId,
    busy,
    ready,
    error,
    dirty,
    changedIds,
    otherDraftCount,
    currentName,
    activeName,
    selectionPending,
    drafts,
    load,
    reset,
    select,
    create,
    save,
  });
}
