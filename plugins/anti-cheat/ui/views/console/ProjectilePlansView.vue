<script setup>
import { ref, watch, onUnmounted, shallowRef } from "vue";
import { useHost, useDirtyGuard } from "@tsweb/client";
import { useSeedRules } from "../../utils/useSeedRules.js";
import Plans from "../../components/plans/ProjectilePlans.vue";
import { createCatalog } from "../../components/plans/rules.js";
import { loadProjectileCatalog } from "../../api/projectileDataApi.js";
import { projectileProfile } from "../../../projectile-plan-data.js";
import { gatedRequest } from "../../utils/api.js";
import { useActivation } from "../../utils/activation.js";
import ActivationNotice from "../../components/ActivationNotice.vue";
import Loading from "../../components/Loading.vue";

const source = shallowRef(null);
const host = useHost(),
  activation = useActivation(host);
const page = ref(null),
  initial = shallowRef(null),
  error = ref("");
const { report, refresh } = useSeedRules(host, "proj", () => !!initial.value);
const endpoint = "/api/anticheat/proj-config?plans=1";
let revision,
  sequence = 0;
useDirtyGuard(() => !!(page.value?.dirty || page.value?.saving));
function checkResponse(result) {
  if (!result?.revision || !result.workspace?.plans?.length)
    throw new Error(result?.error || "未收到多方案配置，请检查面板插件版本");
}
async function load() {
  const current = ++sequence;
  initial.value = null;
  error.value = "";
  try {
    const [result, data] = await Promise.all([
      gatedRequest(endpoint, {}, host),
      loadProjectileCatalog(),
    ]);
    if (current !== sequence) return;
    checkResponse(result);
    if (!data.list?.length || !data.dict)
      throw new Error("弹幕库加载失败，请检查弹幕数据插件后重试");
    source.value = createCatalog(data, null, {
      ...projectileProfile,
      version: data.version,
    });
    revision = result.revision;
    initial.value = result.workspace;
  } catch (e) {
    if (current === sequence) error.value = e.message;
  }
}
async function persist(workspace) {
  const current = sequence;
  const result = await gatedRequest(
    endpoint,
    {
      method: "POST",
      json: { revision, workspace },
    },
    host,
  );
  checkResponse(result);
  if (current === sequence) {
    revision = result.revision;
    refresh();
  }
}
async function retry() {
  activation.reset();
  if (!initial.value) return load();
  try {
    await gatedRequest(endpoint, {}, host);
  } catch (e) {
    error.value = e.message;
  }
}
watch(() => host.state.serverId, load, { immediate: true, flush: "sync" });
onUnmounted(() => sequence++);
</script>
<template>
  <ActivationNotice
    v-if="activation.pending.value"
    :message="activation.message"
    @retry="retry"
  />
  <div v-else-if="error" role="alert">
    {{ error }} <button @click="retry">重试</button>
  </div>
  <Loading v-else-if="!initial" text="加载弹幕方案…" />
  <Plans
    v-if="initial"
    :key="host.state.serverId"
    ref="page"
    :source="source"
    :initial="initial"
    :persist="persist"
    :seed-report="report"
    :local-name="
      host.state.servers?.find((s) => s.id === host.state.serverId)?.name ||
      '当前服务器'
    "
  />
</template>
