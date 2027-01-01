<script setup>
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { useHost, useResource } from "@tsweb/client";
import { useRoute, useRouter } from "vue-router";
import Candidates from "./components/Candidates.vue";
import Icon from "./components/Icon.vue";
import Configuration from "./Configuration.vue";
import {
  rankedPlugins,
  labels,
  stateOf,
  validatePath,
} from "./presentation.js";
const props = defineProps({ refreshPages: Function });
const host = useHost();
const route = useRoute(),
  router = useRouter();
let restorePending = true;
const { data, loading, error, refresh } = useResource(
  (signal) => host.api("/api/config-anything/plugins", { signal }),
  { server: true },
);
const query = ref(""),
  filter = ref("all"),
  selectedId = ref(""),
  path = ref(""),
  title = ref("");
const busy = ref(false),
  message = ref(""),
  issue = ref(""),
  editorBinding = ref(null),
  editorRef = ref(null);
const showLoad = ref(false),
  dll = ref(""),
  dependencies = ref(""),
  dialog = ref(null);
const plugins = computed(() => rankedPlugins(data.value?.plugins || []));
const filtered = computed(() =>
  plugins.value.filter(
    (plugin) =>
      (filter.value === "all" || stateOf(plugin) === filter.value) &&
      `${plugin.name} ${plugin.fileName} ${plugin.author || ""}`
        .toLowerCase()
        .includes(query.value.toLowerCase().trim()),
  ),
);
const selected = computed(() =>
  plugins.value.find((plugin) => plugin.id === selectedId.value),
);
const mainBinding = computed(() =>
  selected.value?.configurations.find(
    (row) => row.slot === "main" || !row.slot,
  ),
);
const counts = computed(() =>
  Object.fromEntries(
    Object.keys(labels).map((key) => [
      key,
      key === "all"
        ? plugins.value.length
        : plugins.value.filter((plugin) => stateOf(plugin) === key).length,
    ]),
  ),
);
const canConfirm = computed(
  () =>
    selected.value &&
    !busy.value &&
    !validatePath(path.value) &&
    !!title.value.trim(),
);
const stateName = (plugin) =>
  ({ ready: "可关联", bound: "已关联", manual: "需指定路径" })[stateOf(plugin)];
let generation = 0,
  controller;
function cancelAction() {
  generation++;
  controller?.abort();
  busy.value = false;
}
onUnmounted(cancelAction);
watch(
  () => [host.state.serverId, host.state.token],
  () => {
    cancelAction();
    restorePending = false;
    selectedId.value = "";
    editorBinding.value = null;
    message.value = "";
    issue.value = "";
    showLoad.value = false;
    dll.value = "";
    dependencies.value = "";
    query.value = "";
    filter.value = "all";
  },
);
watch(plugins, () => {
  // Only restore IDs after the current server's inventory has been fetched.
  // Repeated inventory refreshes must not overwrite in-progress form edits.
  if (restorePending && data.value) {
    restorePending = false;
    if (route.query.configServer === host.state.serverId) {
      const plugin = plugins.value.find((row) => row.id === route.query.plugin);
      if (plugin) {
        selectedId.value = plugin.id;
        const binding = plugin.configurations.find(
          (row) => row.id === route.query.config,
        );
        editorBinding.value = binding || null;
        const initial =
          binding ||
          plugin.configurations.find((row) => row.slot === "main" || !row.slot);
        path.value = initial?.path || plugin.suggestedPath || "";
        title.value = initial?.title || `${plugin.name} 配置`;
      }
    }
  }
  if (selectedId.value && !selected.value) {
    selectedId.value = "";
    editorBinding.value = null;
  }
});
function rememberView(pluginId, bindingId) {
  const query = { ...route.query };
  delete query.plugin;
  delete query.config;
  delete query.configServer;
  if (pluginId) {
    query.plugin = pluginId;
    query.configServer = host.state.serverId;
    if (bindingId) query.config = bindingId;
  }
  return router.replace({ query });
}
function backToFiles() {
  editorBinding.value = null;
  rememberView(selectedId.value).catch((err) => {
    issue.value = err.message;
  });
}
function canLeave() {
  return !busy.value && (!editorRef.value || editorRef.value.canLeave());
}
function choose(plugin) {
  if (!canLeave()) return;
  selectedId.value = plugin?.id || "";
  editorBinding.value = null;
  const binding = plugin?.configurations.find(
    (row) => row.slot === "main" || !row.slot,
  );
  path.value = binding?.path || plugin?.suggestedPath || "";
  title.value = binding?.title || (plugin ? `${plugin.name} 配置` : "");
  issue.value = "";
  message.value = "";
  rememberView(selectedId.value).catch((err) => {
    issue.value = err.message;
  });
}
function openEditor(row, plugin = selected.value) {
  if (!canLeave()) return;
  selectedId.value = plugin.id;
  editorBinding.value = row;
  issue.value = "";
  rememberView(plugin.id, row.id).catch((err) => {
    issue.value = err.message;
  });
}
async function run(action, success, access = true) {
  if (busy.value) return;
  const current = ++generation;
  controller = new AbortController();
  const signal = controller.signal,
    serverId = host.state.serverId,
    token = host.state.token;
  const active = () =>
    current === generation &&
    !signal.aborted &&
    host.state.serverId === serverId &&
    host.state.token === token;
  busy.value = true;
  issue.value = "";
  message.value = "";
  try {
    const result = await action(signal);
    if (!active()) return;
    await success(result, active);
    if (!active()) return;
    if (access) {
      await host.refreshAccess();
      if (!active()) return;
      await props.refreshPages?.();
    }
    if (active()) await refresh();
  } catch (err) {
    if (active() && err.name !== "AbortError") issue.value = err.message;
  } finally {
    if (active()) busy.value = false;
  }
}
function confirmPath() {
  if (!canConfirm.value) return;
  const payload = {
    pluginId: selected.value.id,
    path: path.value.trim(),
    title: title.value.trim(),
  };
  return run(
    (signal) =>
      host.api("/api/config-anything/bindings", {
        method: "POST",
        signal,
        json: payload,
      }),
    async (row, active) => {
      // The shell remounts server views when the access revision changes.
      // Commit the resume location before refreshing access so that the new
      // instance can restore the confirmed binding from its fresh inventory.
      await rememberView(payload.pluginId, row.id);
      if (!active()) return;
      editorBinding.value = row;
      message.value = "已注册配置子页，可在侧边栏编辑器中调整位置。";
      host.state.notice = message.value;
    },
  );
}
function remove(row) {
  if (
    !canLeave() ||
    !confirm(`移除「${row.title}」的页面关联？配置文件会保留。`)
  )
    return;
  return run(
    (signal) =>
      host.api(`/api/config-anything/bindings/${row.id}`, {
        method: "DELETE",
        signal,
      }),
    async () => {
      editorBinding.value = null;
      await rememberView(selectedId.value);
      message.value = "已移除页面关联，配置文件已保留。";
    },
  );
}
function load() {
  if (!/\.dll$/i.test(dll.value.trim())) {
    issue.value = "请输入以 .dll 结尾的插件路径";
    return;
  }
  const payload = {
    path: dll.value.trim(),
    dependencies: dependencies.value
      .split(/\r?\n/)
      .map((v) => v.trim())
      .filter(Boolean),
  };
  return run(
    (signal) =>
      host.api("/api/config-anything/load", {
        method: "POST",
        signal,
        json: payload,
      }),
    () => {
      showLoad.value = false;
      message.value = "插件加载请求完成，已刷新读取记录。";
    },
    false,
  );
}
let previousFocus;
watch(showLoad, async (open) => {
  if (open) {
    previousFocus = document.activeElement;
    await nextTick();
    dialog.value?.querySelector("input")?.focus();
  } else if (previousFocus?.isConnected) previousFocus.focus();
});
function dialogKey(event) {
  if (event.key === "Escape" && !busy.value) {
    event.preventDefault();
    showLoad.value = false;
  }
  if (event.key !== "Tab") return;
  const nodes = [
    ...dialog.value.querySelectorAll("button,input,textarea"),
  ].filter((el) => !el.disabled && el.getClientRects().length);
  if (!nodes.length) {
    event.preventDefault();
    return;
  }
  if (
    event.shiftKey &&
    (document.activeElement === nodes[0] ||
      document.activeElement === dialog.value)
  ) {
    event.preventDefault();
    nodes[nodes.length - 1].focus();
  } else if (!event.shiftKey && document.activeElement === nodes[nodes.length - 1]) {
    event.preventDefault();
    nodes[0].focus();
  }
}
</script>

<template>
  <section class="cad cad-a ca-workbench">
    <header class="cad-heading">
      <div>
        <div class="cad-overline">CONFIG ANYTHING <span>/</span> PLUGINS</div>
        <h1>插件配置</h1>
        <p>选择插件，确认配置路径，生成独立授权的配置页。</p>
      </div>
      <div class="cad-heading-actions">
        <button class="cad-btn" :disabled="loading || busy" @click="refresh">
          <Icon name="refresh" />刷新列表</button
        ><button
          class="cad-btn cad-primary"
          :disabled="busy"
          @click="
            showLoad = true;
            issue = '';
          "
        >
          <Icon name="upload" />加载本地 DLL
        </button>
      </div>
    </header>
    <p v-if="error || issue" role="alert" class="cad-notice cad-danger">
      {{ issue || error }}
    </p>
    <p v-if="message" role="status" class="cad-notice">
      <Icon name="check" />{{ message }}
    </p>
    <div class="cad-filters">
      <div class="cad-filter-tabs" aria-label="插件状态">
        <button
          v-for="(label, key) in labels"
          :key="key"
          :class="{ active: filter === key }"
          :aria-pressed="filter === key"
          @click="filter = key"
        >
          {{ label }}<span>{{ counts[key] }}</span>
        </button>
      </div>
      <label class="cad-search"
        ><Icon name="search" /><input
          v-model="query"
          aria-label="搜索插件"
          placeholder="搜索插件、DLL 或作者"
      /></label>
    </div>
    <div class="cad-workspace" :class="{ 'has-selection': !!selected }">
      <aside class="cad-plugin-rail" aria-label="插件列表">
        <div class="cad-rail-title">
          插件 · 高匹配优先<span>{{ filtered.length }}</span>
        </div>
        <div class="cad-plugin-scroll" :aria-busy="loading">
          <p v-if="loading && !plugins.length" class="cad-empty-inline">
            正在读取插件列表…
          </p>
          <button
            v-for="plugin in filtered"
            :key="plugin.id"
            class="cad-plugin-item"
            :class="{ active: selectedId === plugin.id }"
            :aria-pressed="selectedId === plugin.id"
            :disabled="busy"
            @click="choose(plugin)"
          >
            <span class="cad-plugin-avatar"><Icon name="box" /></span
            ><span class="cad-plugin-copy"
              ><strong>{{ plugin.name }}</strong
              ><small>{{ plugin.fileName }}</small
              ><span class="cad-status-text" :class="stateOf(plugin)"
                ><i />{{ stateName(plugin) }}</span
              ></span
            ><Icon name="chevron" />
          </button>
          <p v-if="!loading && !filtered.length" class="cad-empty-inline">
            {{
              plugins.length
                ? "没有匹配的插件。"
                : "当前服务器没有可显示的插件。"
            }}<button
              v-if="plugins.length"
              class="cad-text-btn"
              @click="
                query = '';
                filter = 'all';
              "
            >
              清除筛选
            </button>
          </p>
        </div>
        <div class="cad-rail-foot">
          <Icon name="shield" /><span>每个配置页均可独立授权</span>
        </div>
      </aside>
      <main class="cad-detail">
        <template v-if="selected">
          <button
            class="cad-text-btn cad-mobile-back"
            :disabled="busy"
            @click="choose(null)"
          >
            <Icon name="back" />全部插件
          </button>
          <Configuration
            v-if="editorBinding"
            :key="`${editorBinding.id}:${editorBinding.revision}`"
            ref="editorRef"
            :binding="editorBinding"
            embedded
            @back="backToFiles"
          />
          <template v-else>
            <div class="cad-plugin-heading">
              <span class="cad-plugin-avatar large"><Icon name="box" /></span>
              <div>
                <h2>{{ selected.name }}</h2>
                <p>
                  {{ selected.fileName }}<span>v{{ selected.version }}</span>
                </p>
              </div>
              <span class="cad-badge" :class="stateOf(selected)">{{
                stateName(selected)
              }}</span>
            </div>
            <section
              v-if="selected.configurations.length"
              class="ca-associated"
              aria-label="已关联的配置"
            >
              <div
                v-for="row in selected.configurations"
                :key="row.id"
                class="ca-associated-row"
              >
                <div>
                  <strong>{{ row.title }}</strong
                  ><code>{{ row.path }}</code>
                </div>
                <button
                  class="cad-btn cad-small"
                  :disabled="busy"
                  @click="openEditor(row)"
                >
                  编辑配置</button
                ><button
                  class="cad-icon-btn"
                  :disabled="busy"
                  :aria-label="`移除关联：${row.title}`"
                  @click="remove(row)"
                >
                  <Icon name="close" />
                </button>
              </div>
            </section>
            <form class="ca-binding-form" @submit.prevent="confirmPath">
              <fieldset class="ca-fields" :disabled="busy">
                <Candidates
                  :key="selected.id"
                  v-model="path"
                  v-model:title="title"
                  :plugin="selected"
                  :preview-enabled="false"
                />
              </fieldset>
              <footer class="cad-footer">
                <span class="cad-save-note"
                  ><Icon name="shield" />只授权确认的文件</span
                ><button class="cad-btn cad-primary" :disabled="!canConfirm">
                  {{
                    busy
                      ? "正在处理…"
                      : mainBinding
                        ? "确认并打开配置"
                        : "创建配置页"
                  }}<Icon name="arrow" />
                </button>
              </footer>
            </form>
          </template>
        </template>
        <div v-else class="cad-detail-empty">
          <Icon name="box" />
          <h3>选择一个插件</h3>
          <p>在列表中选择需要管理的插件。匹配度高的排在前面。</p>
        </div>
      </main>
    </div>
    <Teleport v-if="showLoad" to="#tsweb-overlays">
      <div
        class="cad cad-a cad-overlay"
        @click.self="!busy && (showLoad = false)"
      >
        <section
          ref="dialog"
          class="cad-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="加载本地插件"
          tabindex="-1"
          @keydown="dialogKey"
        >
          <header class="cad-dialog-header">
            <div>
              <span class="cad-overline">PLUGIN LOADER</span>
              <h2>加载本地插件</h2>
            </div>
            <button
              class="cad-icon-btn"
              :disabled="busy"
              aria-label="关闭加载窗口"
              @click="showLoad = false"
            >
              <Icon name="close" />
            </button>
          </header>
          <form class="cad-load-form" @submit.prevent="load">
            <p class="cad-notice">
              加载游戏服 ServerPlugins 中的 DLL，并记录加载期读取的配置候选。
            </p>
            <label class="cad-field"
              >插件 DLL<input
                v-model="dll"
                aria-label="插件 DLL"
                :disabled="busy"
                required
                placeholder="Example.dll"
            /></label>
            <details>
              <summary>附加依赖（可选）</summary>
              <label class="cad-field"
                >依赖 DLL，每行一个<textarea
                  v-model="dependencies"
                  aria-label="依赖 DLL"
                  :disabled="busy"
                  rows="3"
                  placeholder="Helper.dll"
                />
              </label>
            </details>
            <p v-if="issue" role="alert" class="cad-inline-error">
              {{ issue }}
            </p>
            <footer class="cad-footer">
              <button
                type="button"
                class="cad-text-btn"
                :disabled="busy"
                @click="showLoad = false"
              >
                取消</button
              ><button class="cad-btn cad-primary" :disabled="busy">
                {{ busy ? "正在加载…" : "加载插件" }}<Icon name="arrow" />
              </button>
            </footer>
          </form>
        </section>
      </div>
    </Teleport>
  </section>
</template>
