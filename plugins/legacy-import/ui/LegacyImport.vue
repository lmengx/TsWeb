<script setup>
import { computed, ref, watch, onUnmounted } from "vue";
import { useHost, useResource, UiCard, UiResource } from "@tsweb/client";
const host = useHost(),
  moduleId = ref(""),
  targetServerId = ref(""),
  text = ref(""),
  result = ref(null),
  busy = ref(false),
  reading = ref(false),
  message = ref(""),
  previewed = ref("");
const { data, loading, error, refresh } = useResource((signal) =>
  host.api("/api/legacy-import/modules", { signal }),
);
const selectedModule = computed(() => data.value?.modules?.find(item => item.id === moduleId.value));
const fingerprint = computed(() => JSON.stringify([
  moduleId.value, text.value, selectedModule.value?.requiresServer ? targetServerId.value : "",
]));
const needsServer = computed(() => selectedModule.value?.requiresServer === true);
const targetServers = computed(() => {
  const ids = new Set(selectedModule.value?.serverIds || []);
  return (data.value?.servers || []).filter(server => ids.has(server.id));
});
const targetServer = computed(() => targetServers.value.find(item => item.id === targetServerId.value));
const canRun = computed(() => !reading.value && !!selectedModule.value?.available && !!text.value && (!needsServer.value || !!targetServer.value));
let alive = true;
let fileGeneration = 0;
watch(moduleId, () => { targetServerId.value = ""; }, { flush: "sync" });
watch(targetServers, () => { if (!targetServer.value) targetServerId.value = ""; });
watch(fingerprint, () => { previewed.value = ""; result.value = null; message.value = ""; }, { flush: "sync" });
onUnmounted(() => { alive = false; fileGeneration++; });
async function file(event) {
  const generation = ++fileGeneration;
  reading.value = false;
  previewed.value = "";
  message.value = "";
  const selected = event.target.files[0];
  if (selected) {
    text.value = "";
    if (selected.size > 8 * 1024 * 1024) { message.value = "文件不能超过 8 MiB"; return; }
    reading.value = true;
    try {
      const content = await selected.text();
      if (!alive || generation !== fileGeneration) return;
      text.value = content;
    } catch (err) { if (alive && generation === fileGeneration) message.value = "读取文件失败：" + err.message; }
    finally { if (generation === fileGeneration) reading.value = false; }
    previewed.value = "";
  }
}
async function run(dryRun) {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    if (!canRun.value) throw new Error(needsServer.value && !targetServer.value ? "请选择导入的目标服务器" : "请选择导入类型并填写数据");
    if (dryRun) { previewed.value = ""; result.value = null; }
    const signature = fingerprint.value;
    if (!dryRun && previewed.value !== signature)
      throw new Error("请先预览当前文件");
    if (!dryRun && !confirm(needsServer.value ? `确认替换「${targetServer.value.name}」的状态面板配置？原配置会先备份。` : "确认导入这些数据？")) return;
    const response = await host.api("/api/legacy-import/run", {
      method: "POST",
      json: { module: moduleId.value, data: JSON.parse(text.value.replace(/^\uFEFF/, "")), dryRun,
        ...(needsServer.value ? { serverId: targetServerId.value } : {}) },
    });
    if (!alive || fingerprint.value !== signature) return;
    if (response.ok === false) throw new Error(response.error || "导入失败");
    result.value = response;
    if (dryRun) previewed.value = result.value.conflicts?.length ? "" : signature;
    else {
      previewed.value = "";
      host.state.notice = "导入已完成";
    }
  } catch (err) {
    message.value = err.message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <UiCard title="导入旧版数据"
    ><UiResource :loading="loading" :error="error" @retry="refresh"
      ><label
        >导入类型<select v-model="moduleId" :disabled="busy" aria-label="导入类型">
          <option value="">请选择</option>
          <option
            v-for="module in data?.modules || []"
            :key="module.id"
            :value="module.id"
            :disabled="!module.available"
          >
            {{ module.title }}{{ module.available ? "" : "（暂不可用）" }}
          </option>
        </select></label
      >
      <p v-if="selectedModule">{{ selectedModule.description }}</p>
      <p v-if="selectedModule" class="source-hint"><strong>旧文件获取位置：</strong>{{ selectedModule.sourceHint }}</p>
      <label v-if="needsServer">目标服务器
        <select v-model="targetServerId" :disabled="busy" aria-label="目标服务器">
          <option value="">请选择目标服务器</option>
          <option v-for="server in targetServers" :key="server.id" :value="server.id">{{ server.name }}{{ server.enabled ? "" : "（已停用）" }}</option>
        </select>
      </label>
      <p v-if="needsServer && !targetServers.length" class="error" role="alert">没有可导入的服务器，请先添加服务器或联系管理员授权相应模块。</p>
      <p v-if="needsServer && targetServer" class="target-hint">导入将替换「{{ targetServer.name }}」的现有状态面板；预览不会修改配置，确认导入前会备份原配置。</p>
      <label
        >选择文件<input
          type="file"
          :disabled="busy"
          accept=".json,application/json"
          @change="file" /></label
      ><label
        >数据内容<textarea v-model="text" :disabled="busy || reading" rows="12" spellcheck="false" />
      </label>
      <p v-if="message" class="error" role="alert">{{ message }}</p>
      <div class="actions">
        <button :disabled="busy || !canRun" @click="run(true)">
          预览导入结果</button
        ><button
          class="primary"
          :disabled="busy || !canRun || previewed !== fingerprint"
          @click="run(false)"
        >
          确认导入
        </button>
      </div>
      <section v-if="result" aria-live="polite">
        <p v-if="result.note">{{ result.note }}</p>
        <p v-if="result.serverName">目标服务器：{{ result.serverName }}</p>
        <p v-if="result.backupId">原配置备份：{{ result.backupId }}</p>
        <pre>{{ result }}</pre>
      </section>
    </UiResource></UiCard
  >
</template>
<style scoped>
textarea {
  font-family: var(--mono);
  width: 100%;
}
.source-hint, .target-hint { overflow-wrap: anywhere; line-height: 1.6; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; }
pre { max-width: 100%; max-height: 460px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
