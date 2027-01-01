<script setup>
import { computed, onUnmounted, ref, watch } from "vue";
import { useHost, useDirtyGuard } from "@tsweb/client";
import JsonConfigurator from "../../file-manager/ui/JsonConfigurator.vue";
import TextEditor from "../../file-manager/ui/TextEditor.vue";
import { parseDocument } from "../../file-manager/ui/json-document.js";
import Icon from "./components/Icon.vue";
const props = defineProps({
  binding: { type: Object, required: true },
  embedded: Boolean,
});
const emit = defineEmits(["back"]);
const host = useHost(),
  content = ref(""),
  original = ref(""),
  version = ref(""),
  revision = ref(0),
  loadedBinding = ref(null),
  runtime = ref(null);
const target = computed(() => loadedBinding.value || props.binding);
const loading = ref(false),
  saving = ref(false),
  applying = ref(false),
  error = ref(""),
  message = ref(""),
  mode = ref("raw"),
  configIssue = ref("");
const available = computed(
  () =>
    host.state.serverId === props.binding.serverId &&
    host.canFeature(props.binding.feature),
);
const json = computed(() => /\.json$/i.test(target.value.path));
const dirty = computed(
  () =>
    !!version.value &&
    (content.value !== original.value || !!configIssue.value),
);
useDirtyGuard(() => dirty.value);
function canLeave() {
  return (
    !saving.value && !applying.value && (!dirty.value || confirm("当前修改尚未保存，确认放弃？"))
  );
}
function back() {
  if (canLeave()) emit("back");
}
defineExpose({ canLeave });
let generation = 0,
  controller;
async function load({ successMessage } = {}) {
  if (dirty.value && !confirm("当前修改尚未保存，确认重新读取？")) return;
  const expected = target.value;
  const current = ++generation;
  controller?.abort();
  controller = new AbortController();
  content.value = "";
  original.value = "";
  version.value = "";
  configIssue.value = "";
  runtime.value = null;
  error.value = "";
  message.value = "";
  loading.value = false;
  saving.value = false;
  applying.value = false;
  if (!available.value) return;
  loading.value = true;
  try {
    const value = await host.api(
      `/api/config-anything/configs/${props.binding.id}`,
      { signal: controller.signal },
    );
    if (current !== generation) return;
    const binding = value.binding;
    if (
      !binding ||
      binding.id !== props.binding.id ||
      binding.serverId !== props.binding.serverId ||
      binding.feature !== props.binding.feature
    )
      throw new Error("配置关联信息与当前页面不一致，请重新打开页面。");
    loadedBinding.value = { ...binding };
    content.value = original.value = value.content;
    version.value = value.version;
    revision.value = binding.revision;
    runtime.value = value.runtime || null;
    if (binding.path !== expected.path || binding.title !== expected.title)
      message.value = `配置关联已变更，当前文件：${binding.path}。请确认后编辑。`;
    else if (successMessage) message.value = successMessage;
    mode.value =
      json.value && !parseDocument(value.content).error ? "config" : "raw";
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) loading.value = false;
  }
}
function switchMode(next) {
  if (configIssue.value) {
    error.value = "请先修正配置视图中的输入。";
    return;
  }
  if (next === "config") {
    const parsed = parseDocument(content.value);
    if (parsed.error) {
      error.value = parsed.error;
      return;
    }
  }
  error.value = "";
  mode.value = next;
}
async function save() {
  if (
    !available.value ||
    !dirty.value ||
    loading.value ||
    saving.value ||
    applying.value ||
    configIssue.value
  )
    return;
  const current = generation,
    draft = content.value;
  saving.value = true;
  error.value = "";
  message.value = "";
  try {
    const value = await host.api(
      `/api/config-anything/configs/${props.binding.id}`,
      {
        method: "PUT",
        signal: controller.signal,
        json: {
          content: draft,
          version: version.value,
          revision: revision.value,
        },
      },
    );
    if (current !== generation) return;
    original.value = draft;
    version.value = value.version;
    message.value = "文件已保存，可使用下方 Reload 或热重载使配置生效。";
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) saving.value = false;
  }
}
async function apply(action) {
  if (!available.value || loading.value || saving.value || applying.value || dirty.value || !version.value) return;
  if (action === "hotReload" && !confirm("热重载会销毁并重新创建此插件实例，临时状态可能丢失。确认继续？")) return;
  const current = generation;
  applying.value = true;
  error.value = message.value = "";
  try {
    const value = await host.api(`/api/config-anything/configs/${props.binding.id}/${action === "reload" ? "reload" : "hot-reload"}`, {
      method: "POST", signal: controller.signal,
      json: { revision: revision.value, version: version.value },
    });
    if (current !== generation) return;
    if (!value.applied) throw new Error("服务器未确认配置生效操作，请刷新状态。");
    await load({ successMessage: action === "reload" ? "已执行目标插件的 Reload 回调，并重新读取配置。" : "目标插件已热重载，并重新读取配置。" });
  } catch (err) {
    if (current === generation && err.name !== "AbortError") error.value = err.message;
  } finally {
    if (current === generation) applying.value = false;
  }
}
watch(
  () => [host.state.serverId, host.state.token, available.value],
  () => {
    // The host asks its leave guards before server/auth transitions. Never retain another server's text.
    version.value = "";
    loadedBinding.value = null;
    load();
  },
  { immediate: true },
);
onUnmounted(() => {
  generation++;
  controller?.abort();
});
</script>

<template>
  <section :class="embedded ? 'cad-editor' : 'cad cad-a ca-standalone-editor'">
    <div class="cad-editor-heading">
      <button
        v-if="embedded"
        class="cad-icon-btn"
        aria-label="返回文件选择"
        :disabled="saving || applying"
        @click="back"
      >
        <Icon name="back" />
      </button>
      <div>
        <h2>{{ target.title }}</h2>
        <code>{{ target.path }}</code>
      </div>
      <span
        v-if="version"
        class="cad-badge"
        :class="dirty ? 'manual' : 'bound'"
        >{{ dirty ? "未保存" : "已保存" }}</span
      >
    </div>
    <p v-if="!available" role="alert" class="cad-notice">
      请选择此配置所属服务器，并确认已获得此配置的权限。
    </p>
    <p v-if="error" role="alert" class="cad-notice cad-danger">{{ error }}</p>
    <p v-if="message" role="status" class="cad-notice">
      <Icon name="check" />{{ message }}
    </p>
    <div class="cad-editor-toolbar">
      <div
        v-if="json && version"
        class="cad-segment"
        role="tablist"
        aria-label="编辑模式"
      >
        <button
          role="tab"
          :aria-selected="mode === 'config'"
          :class="{ active: mode === 'config' }"
          :disabled="saving || applying"
          @click="switchMode('config')"
        >
          配置视图
        </button>
        <button
          role="tab"
          :aria-selected="mode === 'raw'"
          :class="{ active: mode === 'raw' }"
          :disabled="saving || applying"
          @click="switchMode('raw')"
        >
          原始 JSON
        </button>
      </div>
      <button
        class="cad-text-btn"
        :disabled="loading || saving || applying || !available"
        @click="load"
      >
        <Icon name="refresh" />重新读取
      </button>
    </div>
    <div v-if="available && version && runtime" class="cad-apply-panel" aria-label="配置生效方式">
      <div>
        <p v-if="runtime.reloadSubscribed === true">检测到 {{ runtime.reloadHandlerCount }} 个 Reload 回调，建议使用 Reload。</p>
        <p v-else-if="runtime.reloadSubscribed === false">未检测到 Reload 订阅，建议热重载此插件。</p>
        <p v-else>{{ runtime.unavailableReason || "暂时无法确认此插件的 Reload 订阅状态。" }}</p>
        <small v-if="dirty">请先保存修改，再执行生效操作。</small>
        <small v-else-if="runtime.hotReloadReason">{{ runtime.hotReloadReason }}</small>
      </div>
      <div class="cad-apply-actions">
        <button class="cad-btn cad-small" :class="{ 'cad-primary': runtime.reloadSubscribed === true }"
          :disabled="loading || saving || applying || dirty || !runtime.reloadSubscribed" @click="apply('reload')">
          {{ applying ? "正在处理…" : runtime.reloadSubscribed ? "Reload（推荐）" : "Reload" }}
        </button>
        <button class="cad-btn cad-small" :class="{ 'cad-primary': runtime.reloadSubscribed === false }"
          :disabled="loading || saving || applying || dirty || !runtime.hotReloadAvailable" @click="apply('hotReload')">
          {{ applying ? "正在处理…" : runtime.reloadSubscribed === false ? "热重载插件（推荐）" : "热重载插件" }}
        </button>
      </div>
    </div>
    <p v-if="loading" role="status" class="cad-empty-inline">正在读取配置…</p>
    <div v-if="available && version" class="cad-editor-body">
      <JsonConfigurator
        v-if="mode === 'config'"
        v-model="content"
        :original="original"
        :disabled="saving || applying"
        @validity="configIssue = $event"
        @save="save"
      />
      <TextEditor
        v-else
        v-model="content"
        :name="target.path"
        :disabled="saving || applying"
        @save="save"
      />
    </div>
    <footer class="cad-footer">
      <span class="cad-save-note"
        ><Icon name="shield" />仅修改此文件，Reload 仅调用目标插件</span
      ><button
        class="cad-btn cad-primary"
        :disabled="loading || saving || applying || !available || !dirty || !!configIssue"
        @click="save"
      >
        {{ saving ? "正在保存…" : "保存修改" }}<Icon name="check" />
      </button>
    </footer>
  </section>
</template>
