<script setup>
import { ref, shallowRef } from "vue";
import { previewReport } from "../seedDemo.js";
import Plans from "../../components/plans/ProjectilePlans.vue";
import { defaults, servers } from "./defaults.js";

import { readDamage, damageConfig } from "./damage.js";

defineProps({source:Object});
const editor = ref(null);
const drafts = new Map();
const selected = ref(servers[0]);
const key = (server) =>
  "tsweb.anticheat.projectile-plans.preview.v2." + server.key;
function load(server) {
  if (drafts.has(server.key)) return drafts.get(server.key);
  try {
    const cached = JSON.parse(localStorage.getItem(key(server)));
    if (cached?.plans?.length && cached?.settings && cached?.groups)
      return {
        ...cached,
        settings: {
          enabled: cached.settings.enabled,
          ...readDamage(cached.settings),
        },
      };
  } catch {}
  return defaults(server);
}
function unsaved({ savedContent, ...workspace }) {
  return savedContent !== JSON.stringify(workspace);
}
const initial = shallowRef(load(selected.value));
function choose(server) {
  if (selected.value.key === server.key || editor.value.saving) return;
  drafts.set(selected.value.key, editor.value.snapshot());
  selected.value = server;
  initial.value = load(server);
}
function save(workspace) {
  const { settings } = workspace;
  localStorage.setItem(
    key(selected.value),
    JSON.stringify({
      ...workspace,
      settings: { enabled: settings.enabled, ...damageConfig(settings) },
    }),
  );
}
</script>
<template>
  <Plans
    ref="editor"
    :source="source"
    :key="selected.key"
    local
    :initial="initial"
    :preview-report="previewReport"
    :persist="save"
    :local-name="selected.name"
  >
    <template #servers>
        <div class="server-tabs" role="group" aria-label="预览服务器">
          <button
            type="button"
            v-for="s in servers"
            :key="s.key"
            :aria-pressed="s.key === selected.key"
            @click="choose(s)"
          >
            {{ s.name
            }}<i
              v-if="
                drafts.get(s.key)?.savedContent &&
                s.key !== selected.key &&
                unsaved(drafts.get(s.key))
              "
              title="有未保存的修改"
            />
          </button>
        </div>
    </template>
  </Plans>
</template>
