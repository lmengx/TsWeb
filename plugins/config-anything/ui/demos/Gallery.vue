<script setup>
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { useHost, useResource } from "@tsweb/client";
import Icon from "../components/Icon.vue";
import Candidates from "../components/Candidates.vue";
import Editor from "./Editor.vue";
import { samples, labels, stateOf, validatePath } from "./model.js";
import "../workspace.css";
const host = useHost();
const designs = [
  {
    id: "a",
    name: "左右工作台",
    description: "选择与配置同屏，适合频繁切换插件。",
  },
  {
    id: "b",
    name: "列表与侧栏",
    description: "先看清所有状态，再在侧栏中完成配置。",
  },
  {
    id: "c",
    name: "分步引导",
    description: "一次只处理一个选择，适合首次设置。",
  },
];
const variant = ref("a"),
  source = ref("sample"),
  filter = ref("all"),
  query = ref("");
const selectedId = ref("boss"),
  selectedPath = ref(""),
  pageTitle = ref(""),
  drawer = ref(false),
  editor = ref(false),
  preview = ref(false);
const step = ref(1),
  notice = ref(""),
  showLoad = ref(false),
  dllPath = ref(""),
  dependencies = ref(""),
  loadError = ref("");
const registered = ref({}),
  dialog = ref(null),
  added = ref([]);
const { data, loading, error, refresh } = useResource(
  (signal) => host.api("/api/config-anything/plugins", { signal }),
  { server: true },
);
const plugins = computed(() =>
  (source.value === "sample"
    ? [...samples, ...added.value]
    : data.value?.plugins || []
  ).map((plugin) => {
    const association = registered.value[`${source.value}:${plugin.id}`];
    return {
      ...plugin,
      configurations: association ? [association] : plugin.configurations || [],
    };
  }),
);
const counts = computed(() =>
  Object.fromEntries(
    Object.keys(labels).map((key) => [
      key,
      key === "all"
        ? plugins.value.length
        : plugins.value.filter((p) => stateOf(p) === key).length,
    ]),
  ),
);
const filtered = computed(() =>
  plugins.value.filter(
    (p) =>
      (filter.value === "all" || stateOf(p) === filter.value) &&
      `${p.name} ${p.fileName} ${p.author}`
        .toLowerCase()
        .includes(query.value.toLowerCase()),
  ),
);
const selected = computed(() =>
  plugins.value.find((p) => p.id === selectedId.value),
);
const canConfirm = computed(
  () =>
    selected.value &&
    !validatePath(selectedPath.value) &&
    !!pageTitle.value.trim(),
);
const bound = computed(() =>
  plugins.value.filter((p) => p.configurations.length),
);
const name = (plugin) =>
  ({ ready: "可关联", bound: "已关联", manual: "需指定路径" })[stateOf(plugin)];
const formatName = (file) =>
  file.replace(/\.dll$/i, "").replace(/([a-z])([A-Z])/g, "$1 $2");
function setSelection(plugin, open = true) {
  if (!plugin) {
    selectedId.value = "";
    return;
  }
  selectedId.value = plugin.id;
  selectedPath.value =
    plugin.configurations[0]?.path || plugin.suggestedPath || "";
  pageTitle.value = plugin.configurations[0]?.title || `${plugin.name}配置`;
  editor.value = false;
  notice.value = "";
  if (variant.value === "b") drawer.value = open;
}
watch(source, () => {
  registered.value = {};
  filter.value = "all";
  query.value = "";
  step.value = 1;
  drawer.value = false;
  editor.value = false;
  setSelection(plugins.value[0], false);
});
watch(
  () => host.state.serverId,
  () => {
    if (source.value === "live") {
      registered.value = {};
      selectedId.value = "";
      drawer.value = false;
      editor.value = false;
    }
  },
);
watch(data, () => {
  if (source.value === "live" && !selected.value)
    setSelection(plugins.value[0], false);
});
function design(id) {
  filter.value = "all";
  query.value = "";
  variant.value = id;
  drawer.value = false;
  editor.value = false;
  preview.value = false;
  step.value = 1;
  notice.value = "";
}
function confirmFile() {
  if (!canConfirm.value) return;
  const key = `${source.value}:${selected.value.id}`;
  registered.value = {
    ...registered.value,
    [key]: {
      id: `${selected.value.id}-preview`,
      path: selectedPath.value.trim(),
      title: pageTitle.value.trim(),
    },
  };
  editor.value = true;
  notice.value = "配置页已在预览中创建，可独立授权并调整侧边栏位置。";
}
function openConfiguration(plugin) {
  setSelection(plugin);
  editor.value = true;
  if (variant.value === "c") step.value = 3;
}
function reset() {
  added.value = [];
  registered.value = {};
  source.value = "sample";
  query.value = "";
  filter.value = "all";
  step.value = 1;
  drawer.value = false;
  editor.value = false;
  preview.value = false;
  setSelection(samples[0], false);
  notice.value = "已恢复初始演示数据";
}
function simulateLoad() {
  loadError.value = "";
  if (!dllPath.value.trim() || !/\.dll$/i.test(dllPath.value.trim())) {
    loadError.value = "请输入以 .dll 结尾的插件路径";
    return;
  }
  const base = dllPath.value.replaceAll("\\", "/").split("/").at(-1);
  if (
    plugins.value.some((p) => p.fileName.toLowerCase() === base.toLowerCase())
  ) {
    loadError.value = "这个插件已经在列表中，无需重复加载";
    return;
  }
  const name = base.replace(/\.dll$/i, "");
  if (source.value === "sample")
    added.value = [
      ...added.value,
      {
        id: `demo-${Date.now()}`,
        name,
        fileName: base,
        version: "1.0.0",
        author: "示例插件",
        state: "loaded",
        reads: [{ path: `${name}.json`, rank: 0, order: 1 }],
        suggestedPath: `${name}.json`,
        configurations: [],
      },
    ];
  showLoad.value = false;
  notice.value =
    source.value === "sample"
      ? `已模拟加载 ${base}，可以在列表中选择配置。`
      : `已模拟加载 ${base}；当前服务器列表保持真实数据。`;
}
let previousFocus;
watch(
  () =>
    showLoad.value
      ? "load"
      : preview.value
        ? "preview"
        : drawer.value
          ? "drawer"
          : "",
  async (open, old) => {
    if (open) {
      if (!old) previousFocus = document.activeElement;
      await nextTick();
      dialog.value?.focus();
    } else if (previousFocus?.isConnected) previousFocus.focus();
  },
);
function closeDialog() {
  drawer.value = false;
  showLoad.value = false;
  preview.value = false;
}
function dialogKey(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    closeDialog();
  }
  if (event.key !== "Tab") return;
  const nodes = [
    ...dialog.value.querySelectorAll("button,input,select,textarea,a[href]"),
  ].filter((el) => !el.disabled && el.getClientRects().length);
  const first = nodes[0],
    last = nodes.at(-1);
  if (
    event.shiftKey &&
    (document.activeElement === first ||
      document.activeElement === dialog.value)
  ) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
onUnmounted(() => (previousFocus = null));
setSelection(samples[0], false);
</script>

<template>
  <div class="cad" :class="`cad-${variant}`">
    <section class="cad-demo-bar" aria-label="选择界面方案">
      <div class="cad-demo-label">
        <span class="cad-live-dot" />界面预览<span>03 个方案</span>
      </div>
      <div class="cad-designs" role="tablist" aria-label="界面方案">
        <button
          v-for="item in designs"
          :id="`cad-tab-${item.id}`"
          :key="item.id"
          role="tab"
          :aria-selected="variant === item.id"
          aria-controls="cad-design-panel"
          :class="{ active: variant === item.id }"
          @click="design(item.id)"
        >
          <span>{{ item.id.toUpperCase() }}</span
          >{{ item.name }}
        </button>
      </div>
      <button class="cad-text-btn" @click="reset">
        <Icon name="refresh" />重置预览
      </button>
    </section>
    <div class="cad-preview-note">
      <span>{{ designs.find((d) => d.id === variant).description }}</span
      ><span><Icon name="shield" />预览操作不写入服务器</span>
    </div>
    <section
      id="cad-design-panel"
      role="tabpanel"
      :aria-labelledby="`cad-tab-${variant}`"
      class="cad-design-panel"
    >
      <header class="cad-heading">
        <div>
          <div class="cad-overline">CONFIG ANYTHING <span>/</span> PLUGINS</div>
          <h1>{{ variant === "c" ? "让插件配置，各就其位。" : "插件配置" }}</h1>
          <p>
            {{
              variant === "a"
                ? "找到配置，确认路径，即可开始编辑。"
                : variant === "b"
                  ? "服务器上的每一个插件，一目了然。"
                  : "选择插件、确认文件，生成一个属于它的配置页。"
            }}
          </p>
        </div>
        <div class="cad-heading-actions">
          <label class="cad-source"
            >数据来源<select v-model="source" aria-label="演示数据来源">
              <option value="sample">示例数据</option>
              <option value="live">当前服务器</option>
            </select></label
          ><button
            class="cad-btn"
            :disabled="loading"
            aria-label="刷新插件"
            @click="source === 'live' ? refresh() : (notice = '示例列表已刷新')"
          >
            <Icon name="refresh" /></button
          ><button
            class="cad-btn cad-primary"
            @click="
              showLoad = true;
              loadError = '';
            "
          >
            <Icon name="upload" />加载插件
          </button>
        </div>
      </header>
      <p
        v-if="error && source === 'live'"
        role="alert"
        class="cad-notice cad-danger"
      >
        {{ error }}<button class="cad-text-btn" @click="refresh">重试</button>
      </p>
      <p v-if="notice" class="cad-notice" role="status">
        <Icon name="check" />{{ notice
        }}<button
          class="cad-icon-btn"
          aria-label="关闭提示"
          @click="notice = ''"
        >
          <Icon name="close" />
        </button>
      </p>
      <div v-if="variant !== 'c'" class="cad-filters">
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

      <div
        v-if="variant === 'a'"
        class="cad-workspace"
        :class="{ 'has-selection': !!selected }"
      >
        <aside class="cad-plugin-rail" aria-label="插件列表">
          <div class="cad-rail-title">
            已加载的插件<span>{{ filtered.length }}</span>
          </div>
          <div class="cad-plugin-scroll">
            <button
              v-for="plugin in filtered"
              :key="plugin.id"
              class="cad-plugin-item"
              :class="{ active: selectedId === plugin.id }"
              @click="setSelection(plugin)"
            >
              <span class="cad-plugin-avatar"><Icon name="box" /></span
              ><span class="cad-plugin-copy"
                ><strong>{{ plugin.name }}</strong
                ><small>{{ plugin.fileName }}</small
                ><span class="cad-status-text" :class="stateOf(plugin)"
                  ><i />{{ name(plugin) }}</span
                ></span
              ><Icon name="chevron" />
            </button>
            <p v-if="!filtered.length" class="cad-empty-inline">
              没有匹配的插件。
            </p>
          </div>
          <div class="cad-rail-foot">
            <Icon name="shield" /><span>每个配置页均可独立授权</span>
          </div>
        </aside>
        <main class="cad-detail">
          <template v-if="selected"
            ><button
              class="cad-text-btn cad-mobile-back"
              @click="selectedId = ''"
            >
              <Icon name="back" />全部插件</button
            ><template v-if="!editor"
              ><div class="cad-plugin-heading">
                <span class="cad-plugin-avatar large"><Icon name="box" /></span>
                <div>
                  <h2>{{ selected.name }}</h2>
                  <p>
                    {{ selected.fileName }}<span>v{{ selected.version }}</span>
                  </p>
                </div>
                <span class="cad-badge" :class="stateOf(selected)">{{
                  name(selected)
                }}</span>
              </div>
              <Candidates
                :key="`${source}:${selected.id}`"
                v-model="selectedPath"
                v-model:title="pageTitle"
                :plugin="selected"
                @preview="preview = true" />
              <footer class="cad-footer">
                <span class="cad-save-note"
                  ><Icon name="shield" />只授权确认的文件</span
                ><button
                  class="cad-btn cad-primary"
                  :disabled="!canConfirm"
                  @click="confirmFile"
                >
                  {{
                    selected.configurations.length
                      ? "确认并打开配置"
                      : "创建配置页"
                  }}<Icon name="arrow" />
                </button></footer></template
            ><Editor
              v-else
              :key="`${selected.id}:${selectedPath}`"
              :title="pageTitle"
              :path="selectedPath"
              :real="source === 'live'"
              @back="editor = false"
          /></template>
          <div v-else class="cad-detail-empty">
            <Icon name="box" />
            <h3>选择一个插件</h3>
            <p>在左侧列表中选择需要管理的插件。</p>
          </div>
        </main>
      </div>

      <div v-else-if="variant === 'b'" class="cad-directory">
        <div class="cad-table-wrap">
          <table class="cad-table">
            <thead>
              <tr>
                <th>插件</th>
                <th>配置状态</th>
                <th>配置文件 / 候选</th>
                <th>版本</th>
                <th><span class="cad-sr">操作</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="plugin in filtered" :key="plugin.id">
                <td>
                  <div class="cad-table-plugin">
                    <span class="cad-plugin-avatar"><Icon name="box" /></span>
                    <div>
                      <strong>{{ plugin.name }}</strong
                      ><small>{{ plugin.fileName }}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="cad-badge" :class="stateOf(plugin)"
                    ><i />{{ name(plugin) }}</span
                  >
                </td>
                <td>
                  <code v-if="plugin.configurations.length">{{
                    plugin.configurations[0].path
                  }}</code
                  ><span
                    v-else-if="plugin.suggestedPath"
                    class="cad-table-candidate"
                    ><Icon name="file" />{{ plugin.suggestedPath
                    }}<small>{{ plugin.reads.length }} 条记录</small></span
                  ><span v-else class="cad-table-empty">没有加载期记录</span>
                </td>
                <td class="cad-version">{{ plugin.version }}</td>
                <td>
                  <button
                    class="cad-btn cad-small"
                    @click="
                      plugin.configurations.length
                        ? openConfiguration(plugin)
                        : setSelection(plugin)
                    "
                  >
                    {{ plugin.configurations.length ? "编辑配置" : "关联配置"
                    }}<Icon name="arrow" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if="!filtered.length" class="cad-empty-inline">
            没有匹配的插件。<button
              class="cad-text-btn"
              @click="
                query = '';
                filter = 'all';
              "
            >
              清除筛选
            </button>
          </div>
        </div>
        <div class="cad-table-footer">
          <span
            >共 {{ plugins.length }} 个插件，{{ counts.bound }} 个已关联</span
          ><span><Icon name="shield" />配置权限与通用文件权限相互独立</span>
        </div>
      </div>

      <div v-else class="cad-guide-layout">
        <aside class="cad-guide-aside">
          <div class="cad-step-list">
            <button
              v-for="(label, index) in [
                '选择目标插件',
                '确认配置文件',
                '创建并编辑',
              ]"
              :key="label"
              class="cad-step-item"
              :class="{ active: step === index + 1, done: step > index + 1 }"
              :disabled="index + 1 > step"
              @click="
                step = index + 1;
                editor = false;
              "
            >
              <span class="cad-step-number"
                ><Icon v-if="step > index + 1" name="check" /><template
                  v-else
                  >{{ String(index + 1).padStart(2, "0") }}</template
                ></span
              ><span
                ><strong>{{ label }}</strong
                ><small>{{
                  [
                    "找到需要管理的插件",
                    "选择候选或输入路径",
                    "独立子页，随时可访问",
                  ][index]
                }}</small></span
              >
            </button>
          </div>
          <div class="cad-guide-help">
            <Icon name="shield" /><strong>恰到好处的权限</strong>
            <p>管理员只需获得该配置页权限，无需完整文件管理或远程命令权限。</p>
          </div>
        </aside>
        <main class="cad-guide-content">
          <template v-if="step === 1"
            ><div class="cad-section-title">
              <div>
                <span class="cad-overline">STEP 01</span>
                <h2>你要配置哪个插件？</h2>
                <p>选择后，我们会帮你整理它的配置候选。</p>
              </div>
              <span class="cad-count">{{ plugins.length }} 个插件</span>
            </div>
            <label class="cad-search"
              ><Icon name="search" /><input
                v-model="query"
                aria-label="搜索插件"
                placeholder="输入插件名称或 DLL 名称"
            /></label>
            <div class="cad-plugin-grid">
              <button
                v-for="plugin in filtered"
                :key="plugin.id"
                class="cad-choice"
                :class="{ selected: selectedId === plugin.id }"
                @click="setSelection(plugin, false)"
              >
                <div class="cad-choice-top">
                  <span class="cad-plugin-avatar"><Icon name="box" /></span
                  ><span class="cad-choice-radio"
                    ><Icon v-if="selectedId === plugin.id" name="check"
                  /></span>
                </div>
                <strong>{{ plugin.name }}</strong
                ><small>{{
                  plugin.description || formatName(plugin.fileName)
                }}</small
                ><span class="cad-status-text" :class="stateOf(plugin)"
                  ><i />{{ name(plugin) }}</span
                >
              </button>
            </div>
            <p v-if="!filtered.length" class="cad-empty-inline">
              没有匹配的插件。
            </p>
            <footer class="cad-footer">
              <span>{{
                selected ? `已选择 ${selected.name}` : "请选择一个插件"
              }}</span
              ><button
                class="cad-btn cad-primary"
                :disabled="!selected"
                @click="step = 2"
              >
                下一步：选择文件<Icon name="arrow" />
              </button></footer></template
          ><template v-else-if="step === 2 && selected"
            ><div class="cad-guide-selected">
              <span class="cad-plugin-avatar"><Icon name="box" /></span
              ><span
                ><small>正在配置</small
                ><strong>{{ selected.name }}</strong></span
              ><button class="cad-text-btn" @click="step = 1">更换插件</button>
            </div>
            <Candidates
              :key="`${source}:${selected.id}`"
              v-model="selectedPath"
              v-model:title="pageTitle"
              :plugin="selected"
              @preview="preview = true" />
            <footer class="cad-footer">
              <button class="cad-text-btn" @click="step = 1">
                <Icon name="back" />上一步</button
              ><button
                class="cad-btn cad-primary"
                :disabled="!canConfirm"
                @click="step = 3"
              >
                下一步：确认关联<Icon name="arrow" />
              </button></footer></template
          ><template v-else-if="selected"
            ><Editor
              v-if="editor"
              :key="`${selected.id}:${selectedPath}`"
              :title="pageTitle"
              :path="selectedPath"
              :real="source === 'live'"
              @back="editor = false"
            />
            <div v-else class="cad-review">
              <span class="cad-review-icon"><Icon name="check" /></span
              ><span class="cad-overline">READY TO CONFIGURE</span>
              <h2>一切就绪，开始配置。</h2>
              <p>确认文件后，独立配置页将加入可挂载的页面列表。</p>
              <dl>
                <div>
                  <dt>目标插件</dt>
                  <dd>
                    {{ selected.name }}<small>v{{ selected.version }}</small>
                  </dd>
                </div>
                <div>
                  <dt>配置文件</dt>
                  <dd>
                    <Icon name="file" /><code>{{ selectedPath }}</code>
                  </dd>
                </div>
                <div>
                  <dt>页面名称</dt>
                  <dd>{{ pageTitle }}</dd>
                </div>
                <div>
                  <dt>权限范围</dt>
                  <dd><Icon name="shield" />仅此配置文件</dd>
                </div>
              </dl>
              <button
                class="cad-btn cad-primary"
                :disabled="!canConfirm"
                @click="confirmFile"
              >
                创建并打开配置页<Icon name="arrow" /></button
              ><button class="cad-text-btn" @click="step = 2">
                返回修改文件
              </button>
            </div></template
          >
        </main>
      </div>
      <section v-if="bound.length" class="cad-pages">
        <div>
          <Icon name="folder" /><strong>配置子页</strong
          ><span>确认后可挂载到侧边栏</span>
        </div>
        <div class="cad-page-links">
          <button
            v-for="plugin in bound"
            :key="plugin.id"
            class="cad-page-link"
            @click="openConfiguration(plugin)"
          >
            <Icon name="file" />{{ plugin.configurations[0].title
            }}<Icon name="chevron" />
          </button>
        </div>
      </section>
    </section>

    <Teleport to="#tsweb-overlays"
      ><div
        v-if="(drawer && selected) || showLoad || preview"
        class="cad cad-overlay"
        :class="[
          `cad-${variant}`,
          { 'is-drawer': drawer && !preview && !showLoad },
        ]"
        @click.self="closeDialog"
      >
        <section
          ref="dialog"
          class="cad-dialog"
          role="dialog"
          aria-modal="true"
          :aria-label="
            showLoad ? '加载插件预览' : preview ? '文件内容预览' : '配置插件'
          "
          tabindex="-1"
          @keydown="dialogKey"
        >
          <header class="cad-dialog-header">
            <div>
              <span class="cad-overline">{{
                showLoad
                  ? "PLUGIN LOADER"
                  : preview
                    ? "FILE PREVIEW"
                    : "PLUGIN CONFIGURATION"
              }}</span>
              <h2>
                {{
                  showLoad
                    ? "加载本地插件"
                    : preview
                      ? "文件内容预览"
                      : selected?.name
                }}
              </h2>
            </div>
            <button
              class="cad-icon-btn"
              aria-label="关闭侧栏"
              @click="closeDialog"
            >
              <Icon name="close" />
            </button>
          </header>
          <form
            v-if="showLoad"
            class="cad-load-form"
            @submit.prevent="simulateLoad"
          >
            <p class="cad-notice">此处仅演示交互，预览不会加载真实 DLL。</p>
            <div class="cad-drop-illustration">
              <Icon name="upload" /><strong>从 ServerPlugins 加载</strong>
              <p>填写游戏服中的 DLL 路径</p>
            </div>
            <label class="cad-field"
              >插件 DLL<input
                v-model="dllPath"
                aria-label="插件 DLL"
                placeholder="Example.dll"
                required
            /></label>
            <details>
              <summary>附加依赖（可选）</summary>
              <label class="cad-field"
                >每行一个 DLL 路径<textarea
                  v-model="dependencies"
                  aria-label="依赖 DLL"
                  placeholder="Helper.dll"
                  rows="3"
                />
              </label>
            </details>
            <p v-if="loadError" class="cad-inline-error" role="alert">
              {{ loadError }}
            </p>
            <footer class="cad-footer">
              <button type="button" class="cad-text-btn" @click="closeDialog">
                取消</button
              ><button class="cad-btn cad-primary" type="submit">
                模拟加载<Icon name="arrow" />
              </button>
            </footer>
          </form>
          <div v-else-if="preview" class="cad-preview-content">
            <p class="cad-notice">
              {{
                source === "live"
                  ? "这里是内容样例；未读取当前服务器文件。"
                  : "示例内容，仅供比较编辑体验。"
              }}
            </p>
            <code>{{ selectedPath }}</code>
            <pre>{{
              /\.json$/i.test(selectedPath)
                ? '{\n  "启用": true,\n  "最大同时挑战数": 3,\n  "召唤冷却秒数": 60\n}'
                : "欢迎来到服务器！\n请遵守服务器规则。"
            }}</pre>
            <button class="cad-btn" @click="preview = false">
              返回文件选择
            </button>
          </div>
          <template v-else-if="selected"
            ><div v-if="!editor" class="cad-drawer-info">
              <span class="cad-badge" :class="stateOf(selected)">{{
                name(selected)
              }}</span
              ><code>{{ selected.fileName }}</code
              ><span>v{{ selected.version }}</span>
            </div>
            <Editor
              v-if="editor"
              :key="`${selected.id}:${selectedPath}`"
              :title="pageTitle"
              :path="selectedPath"
              :real="source === 'live'"
              @back="editor = false" /><template v-else
              ><Candidates
                :key="`${source}:${selected.id}`"
                v-model="selectedPath"
                v-model:title="pageTitle"
                :plugin="selected"
                @preview="preview = true" />
              <footer class="cad-footer">
                <span class="cad-save-note"
                  ><Icon name="shield" />独立配置权限</span
                ><button
                  class="cad-btn cad-primary"
                  :disabled="!canConfirm"
                  @click="confirmFile"
                >
                  创建并打开配置页<Icon name="arrow" />
                </button></footer></template
          ></template>
        </section></div
    ></Teleport>
  </div>
</template>
