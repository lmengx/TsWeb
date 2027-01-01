<script setup>
import { computed, onUnmounted, ref, watch, nextTick } from "vue";
import { useRoute, useRouter } from "vue-router";
import { UiModal, useHost } from "@tsweb/client";
import Candidates from "../../config-anything/ui/components/Candidates.vue";
import Icon from "../../config-anything/ui/components/Icon.vue";
import DocumentReader from "./DocumentReader.vue";
const props = defineProps({ refreshPages: { type: Function, required: true } });
const host = useHost(),
  route = useRoute(),
  router = useRouter();
const catalog = ref(null),
  pages = ref([]),
  query = ref(""),
  filter = ref("all"),
  loading = ref(false),
  busy = ref(false);
const error = ref(""),
  message = ref(""),
  instanceId = ref(""),
  configPath = ref(""),
  configTitle = ref("");
const tab = ref("docs"),
  listOpen = ref(false),
  full = ref(false),
  indexing = ref(false);
const list = ref(),
  guide = ref(false);
watch(
  () => [route.query.plugin, catalog.value, listOpen.value],
  async () => {
    await nextTick();
    const active = list.value?.querySelector(".apm-plugin.active");
    if (active && list.value.clientHeight) {
      const offset =
        active.getBoundingClientRect().top -
        list.value.getBoundingClientRect().top;
      if (offset < 0 || offset + active.offsetHeight > list.value.clientHeight)
        list.value.scrollTop += offset - 2 * active.offsetHeight - 4;
    }
  },
  { flush: "post" },
);
const documents = ref(new Map()),
  failures = ref(0);
const ordered = computed(() =>
  [...(catalog.value?.plugins || [])].sort((a, b) =>
    a.assemblyName.localeCompare(b.assemblyName, "en"),
  ),
);
const keyword = computed(() => query.value.trim().toLowerCase());
function remember(doc) {
  documents.value.set(doc.assemblyName, doc.markdown.toLowerCase());
}
function summary(row) {
  const text =
    full.value && keyword.value && documents.value.get(row.assemblyName);
  if (text) {
    const pos = text.indexOf(keyword.value);
    if (pos >= 0)
      return (
        "…" +
        text.slice(Math.max(0, pos - 5), pos + 36).replace(/\s+/g, " ") +
        "…"
      );
  }
  return row.name !== row.assemblyName
    ? row.name
    : row.description || row.author;
}
let scan;
async function indexDocs() {
  scan?.abort();
  indexing.value = false;
  if (!full.value || !catalog.value) return;
  const { signal } = (scan = new AbortController());
  indexing.value = true;
  failures.value = 0;
  const queue = ordered.value.filter(
    (p) => !documents.value.has(p.assemblyName),
  );
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length && !signal.aborted) {
        const name = queue.shift().assemblyName;
        try {
          const doc = await host.api(
            "/api/apm/docs/" + encodeURIComponent(name),
            { signal },
          );
          if (signal.aborted) return;
          if (doc.assemblyName === name && doc.markdown) remember(doc);
          else failures.value++;
        } catch {
          if (!signal.aborted) failures.value++;
        }
      }
    }),
  );
  if (!signal.aborted) indexing.value = false;
}
watch(full, indexDocs);
const statusText = {
  available: "未安装",
  current: "已是最新",
  update: "可更新",
  newer: "本地较新",
  unknown: "版本未知",
};
const selectedName = computed(() =>
  typeof route.query.plugin === "string" ? route.query.plugin : "",
);
const selected = computed(() =>
  catalog.value?.plugins.find((p) => p.assemblyName === selectedName.value),
);
const instance = computed(() =>
  selected.value?.instances.find((p) => p.id === instanceId.value),
);
const bound = computed(() =>
  pages.value.filter((p) =>
    selected.value?.instances.some((i) => i.id === p.pluginId),
  ),
);
const rows = computed(() =>
  ordered.value.filter((p) => {
    const text =
      `${p.name} ${p.assemblyName} ${p.author} ${p.description}`.toLowerCase();
    return (
      (text.includes(keyword.value) ||
        (full.value &&
          documents.value.get(p.assemblyName)?.includes(keyword.value))) &&
      (filter.value === "all" ||
        (filter.value === "installed" && p.instances.length) ||
        (filter.value === "updates" && p.status === "update"))
    );
  }),
);
const installedCount = computed(
  () => catalog.value?.plugins.filter((p) => p.instances.length).length || 0,
);
const updateCount = computed(
  () => catalog.value?.plugins.filter((p) => p.status === "update").length || 0,
);
const installable = computed(
  () =>
    selected.value &&
    (!selected.value.instances.length ||
      (selected.value.managed &&
        selected.value.hotReload &&
        selected.value.status === "update")) &&
    !catalog.value?.source.stale,
);
let generation = 0,
  controller;
async function load(force = false) {
  const current = ++generation;
  controller?.abort();
  controller = new AbortController();
  error.value = "";
  loading.value = true;
  if (!host.state.serverId || !host.state.token) {
    catalog.value = null;
    loading.value = false;
    return;
  }
  try {
    const [value, bindings] = await Promise.all([
      host.api(force ? "/api/apm/refresh" : "/api/apm/catalog", {
        method: force ? "POST" : "GET",
        signal: controller.signal,
      }),
      host.api("/api/apm/pages", { signal: controller.signal }),
    ]);
    if (current !== generation) return;
    catalog.value = value;
    pages.value = bindings.pages;
    if (force) documents.value.clear();
    indexDocs();
    if (!selectedName.value && rows.value.length) choose(rows.value[0], false);
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) loading.value = false;
  }
}
function choose(row, push = true) {
  if (busy.value) return;
  listOpen.value = false;
  tab.value = "docs";
  message.value = "";
  error.value = "";
  const target = { query: { ...route.query, plugin: row.assemblyName } };
  if (push) router.push(target);
  else router.replace(target);
}
function changeFilter(key) {
  if (busy.value) return;
  filter.value = key;
  if (rows.value.length && !rows.value.includes(selected.value))
    choose(rows.value[0], false);
  listOpen.value = true;
}
function dependency(name) {
  return ordered.value.find((row) => row.assemblyName === name);
}
watch(selected, (row, previous) => {
  const changed = row?.assemblyName !== previous?.assemblyName;
  if (changed) message.value = "";
  if (changed || (tab.value === "config" && !row?.instances.length))
    tab.value = "docs";
  if (changed || !row?.instances.some((p) => p.id === instanceId.value))
    instanceId.value = row?.instances[0]?.id || "";
});
watch(instance, (value) => {
  configPath.value = value?.suggestedPath || "";
  configTitle.value = value ? `${selected.value.name} 配置` : "";
});
async function install() {
  if (busy.value || !installable.value) return;
  const row = selected.value;
  if (
    !confirm(
      `确认${row.instances.length ? "更新" : "安装并加载"}「${row.name}」 v${row.version}？\n${row.assemblyName}.dll${row.dependencies.length ? "\n所需依赖：" + row.dependencies.join("、") : ""}`,
    )
  )
    return;
  const current = generation;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    await host.api("/api/apm/install", {
      method: "POST",
      signal: controller.signal,
      json: {
        assemblyName: row.assemblyName,
        assetId: catalog.value.source.assetId,
        sha256: catalog.value.source.sha256,
        replace: !!row.instances.length,
      },
    });
    if (current !== generation) return;
    const [value, bindings] = await Promise.all([
      host.api("/api/apm/catalog", { signal: controller.signal }),
      host.api("/api/apm/pages", { signal: controller.signal }),
    ]);
    if (current !== generation) return;
    catalog.value = value;
    pages.value = bindings.pages;
    instanceId.value = selected.value?.instances[0]?.id || "";
    if (
      selected.value?.assemblyName === row.assemblyName &&
      selected.value.instances.length
    ) {
      tab.value = "config";
      message.value = "插件已加载。请确认配置文件，再创建侧边栏配置页。";
    }
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function uninstall() {
  const row = selected.value;
  if (busy.value || !row?.uninstallable) return;
  const names = row.uninstallPluginNames?.join("、") || row.name;
  if (
    !confirm(
      `确认卸载「${row.name}」安装包？将停止并移除：${names}。配置文件保留，对应的 APM 配置页会移除。`,
    )
  )
    return;
  const current = generation;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    const result = await host.api("/api/apm/uninstall", {
      method: "POST",
      signal: controller.signal,
      json: { assemblyName: row.assemblyName },
    });
    if (current !== generation) return;
    const [value, bindings] = await Promise.all([
      host.api("/api/apm/catalog", { signal: controller.signal }),
      host.api("/api/apm/pages", { signal: controller.signal }),
    ]);
    if (current !== generation) return;
    catalog.value = value;
    pages.value = bindings.pages;
    instanceId.value = selected.value?.instances[0]?.id || "";
    message.value = "插件已卸载，配置文件已保留。";
    tab.value = "docs";
    if (result.cleanupErrors?.length)
      error.value = `部分配置页未移除：${result.cleanupErrors.join("；")}`;
    await props.refreshPages();
    if (current === generation && result.removedPages)
      await host.refreshAccess();
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function bind() {
  if (busy.value || !instance.value || !configPath.value.trim()) return;
  const current = generation;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    const result = await host.api("/api/apm/pages", {
      method: "POST",
      signal: controller.signal,
      json: {
        assemblyName: selected.value.assemblyName,
        pluginId: instance.value.id,
        path: configPath.value.trim(),
        title: configTitle.value.trim(),
      },
    });
    if (current !== generation) return;
    // The host may remount plugins when the new permission module becomes available.
    await host.refreshAccess();
    if (current !== generation) return;
    await props.refreshPages();
    const value = await host.api("/api/apm/pages", {
      signal: controller.signal,
    });
    if (current !== generation) return;
    pages.value = value.pages;
    message.value = `「${result.title}」已保存，可从 APM 侧边栏打开。`;
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function remove(row) {
  if (busy.value || !confirm(`移除「${row.title}」配置页？配置文件会保留。`))
    return;
  const current = generation;
  busy.value = true;
  error.value = "";
  try {
    await host.api(`/api/apm/pages/${row.id}`, {
      method: "DELETE",
      signal: controller.signal,
    });
    if (current !== generation) return;
    pages.value = pages.value.filter((p) => p.id !== row.id);
    await props.refreshPages();
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) busy.value = false;
  }
}
watch(
  () => [host.state.serverId, host.state.token],
  () => {
    catalog.value = null;
    pages.value = [];
    scan?.abort();
    indexing.value = false;
    documents.value.clear();
    failures.value = 0;
    busy.value = false;
    message.value = "";
    instanceId.value = "";
    load();
  },
  { immediate: true },
);
onUnmounted(() => {
  scan?.abort();
  generation++;
  controller?.abort();
});
</script>

<template>
  <section
    class="apm cad cad-a"
    :class="{ 'show-list': listOpen || !selected }"
  >
    <header class="apm-heading">
      <div class="apm-title">
        <Icon name="box" />
        <h1>插件浏览</h1>
      </div>
      <nav class="apm-filters" aria-label="插件筛选">
        <button
          v-for="[key, label, count] of [
            ['all', '全部', ordered.length],
            ['installed', '已安装', installedCount],
            ['updates', '可更新', updateCount],
          ]"
          :key="key"
          :disabled="busy"
          :aria-pressed="filter === key"
          @click="changeFilter(key)"
        >
          {{ label }} <span>{{ count }}</span>
        </button>
      </nav>
      <button class="cad-text-btn apm-guide-btn" @click="guide = true">
        入门指南
      </button>
      <button
        class="cad-btn cad-small apm-refresh"
        :disabled="loading || busy"
        @click="load(true)"
        aria-label="刷新 GitHub 列表"
      >
        <Icon name="refresh" /><span>{{
          loading ? "刷新中…" : "刷新列表"
        }}</span>
      </button>
    </header>
    <UiModal v-if="guide" title="APM 入门指南" @close="guide = false">
      <div class="apm-guide">
        <h3>查找插件</h3>
        <p>
          选择目标服务器后，按插件名、作者或简介搜索。勾选「全文搜索」会读取并缓存整个目录的说明文件，首次加载可能需要一些时间。
        </p>
        <h3>安装前核对版本和依赖</h3>
        <p>
          文档来自上游开发分支，可能与当前版本有差异。打开「依赖」可查看需要的组件，确认安装后
          APM 会自动补齐缺失的依赖。
        </p>
        <h3>管理配置</h3>
        <p>
          在「已安装」中选择插件，打开「配置管理」并确认配置文件。打开保存的配置页，点击「查看文档」即可对照说明修改。
        </p>
        <a
          href="https://docs.terraria.ink/zh/guide/get-start.html"
          target="_blank"
          rel="noreferrer"
          >打开 TShock 中文插件库入门指南 ↗</a
        >
      </div>
    </UiModal>
    <p v-if="error" role="alert" class="cad-notice cad-danger">{{ error }}</p>
    <p v-if="message" role="status" class="cad-notice">{{ message }}</p>
    <p v-if="catalog?.source.stale" class="cad-notice" role="alert">
      当前显示缓存，暂不可安装。{{ catalog.source.error }}
    </p>
    <div class="apm-layout">
      <div class="apm-catalog" role="region" aria-label="插件目录">
        <div class="apm-tools">
          <label class="cad-search"
            ><Icon name="search" /><input
              v-model="query"
              type="search"
              aria-label="搜索插件"
              :placeholder="
                full ? '搜索插件与文档全文' : '搜索插件、作者或说明'
              "
              @keydown.enter="rows.length && choose(rows[0])"
          /></label>
          <div class="apm-result">
            <span
              >{{ query ? "搜索结果" : "插件目录" }} · {{ rows.length }}</span
            >
            <label title="首次启用会按需下载全部插件的说明文件"
              ><input type="checkbox" v-model="full" />全文搜索</label
            >
          </div>
          <small v-if="full && indexing" role="status"
            >正在读取文档 {{ documents.size }} / {{ ordered.length }}</small
          >
          <small v-else-if="full && failures"
            >{{ failures }} 份文档不可用
            <button class="cad-text-btn" @click="indexDocs">重试</button></small
          >
        </div>
        <div class="apm-list" ref="list" aria-label="插件列表">
          <p v-if="loading && !catalog" class="apm-empty">正在获取插件列表…</p>
          <p v-else-if="!rows.length" class="apm-empty">
            {{ catalog ? "没有匹配的插件" : "请选择服务器并刷新列表" }}
          </p>
          <button
            v-for="row in rows"
            :key="row.assemblyName"
            :disabled="busy"
            class="apm-plugin"
            :class="{ active: selectedName === row.assemblyName }"
            :aria-pressed="selectedName === row.assemblyName"
            @click="choose(row)"
          >
            <div>
              <strong>{{ row.assemblyName }}</strong
              ><span
                v-if="row.instances.length"
                :class="['apm-status', row.status]"
                >{{
                  row.status === "current" ? "已安装" : statusText[row.status]
                }}</span
              >
            </div>
            <small>{{ summary(row) }}</small>
          </button>
        </div>
        <div class="apm-source" v-if="catalog">
          <Icon name="shield" /><span
            >{{ catalog.source.repository }}<br />{{
              catalog.source.digestVerified
                ? "GitHub SHA-256 已校验"
                : catalog.source.sha256
                  ? "已记录本地 SHA-256"
                  : "文档预览"
            }}
            ·
            {{ new Date(catalog.source.updatedAt).toLocaleDateString() }}</span
          >
        </div>
      </div>
      <div
        class="apm-detail"
        role="region"
        aria-label="插件详情"
        :aria-busy="busy"
      >
        <p v-if="!selected" class="apm-empty">
          {{
            loading
              ? "正在读取发布包…"
              : selectedName && catalog
                ? "当前发布包已无此插件，请重新选择。"
                : "选择插件查看文档"
          }}
        </p>
        <template v-else>
          <button class="apm-back cad-text-btn" @click="listOpen = true">
            <Icon name="back" />插件目录
          </button>
          <div class="apm-detail-heading">
            <div class="apm-id">
              <div>
                <h2>{{ selected.name }}</h2>
                <code>v{{ selected.version }}</code>
                <span :class="['apm-status', selected.status]">{{
                  statusText[selected.status]
                }}</span>
              </div>
              <p>
                <span v-if="selected.name !== selected.assemblyName"
                  >{{ selected.assemblyName }} · </span
                >{{ selected.author || "未知作者" }}
                <span v-if="selected.instances.length">
                  · 运行中 v{{ selected.installedVersion || "未知" }}</span
                >
                · {{ selected.hotReload ? "支持热更新" : "不支持热更新" }}
              </p>
            </div>
            <div class="apm-install">
              <button
                v-if="
                  !selected.instances.length || selected.status === 'update'
                "
                class="cad-btn cad-primary"
                :disabled="busy || loading || !installable"
                @click="install"
              >
                <svg
                  class="cad-icon"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  stroke-width="1.8"
                  fill="none"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />
                </svg>
                {{
                  busy
                    ? "正在处理…"
                    : selected.instances.length
                      ? "更新并加载"
                      : "安装并加载"
                }}
              </button>
              <button v-else class="cad-btn" @click="tab = 'config'">
                <Icon name="file" />管理配置
              </button>
            </div>
          </div>
          <nav class="apm-tabs" aria-label="插件详情选项">
            <button :aria-pressed="tab === 'docs'" @click="tab = 'docs'">
              <Icon name="file" />插件文档
            </button>
            <button
              v-if="selected.instances.length"
              :aria-pressed="tab === 'config'"
              @click="tab = 'config'"
            >
              配置管理
            </button>
            <button :aria-pressed="tab === 'deps'" @click="tab = 'deps'">
              依赖 <span>{{ selected.dependencies.length }}</span>
            </button>
            <button
              v-if="selected.instances.length"
              class="apm-uninstall"
              :disabled="busy || loading || !selected.uninstallable"
              :title="selected.uninstallReason || '保留配置文件'"
              @click="uninstall"
            >
              卸载插件
            </button>
          </nav>
          <DocumentReader
            v-if="tab === 'docs'"
            :src="'/api/apm/docs/' + encodeURIComponent(selected.assemblyName)"
            :name="selected.assemblyName"
            @read="remember"
          />
          <div v-if="tab === 'deps'" class="apm-panel">
            <h3>依赖信息</h3>
            <p class="apm-note">
              {{
                selected.dependencies.length
                  ? "安装时会同时加载缺失的依赖。"
                  : "此插件没有声明额外依赖。"
              }}
            </p>
            <button
              v-for="name in selected.dependencies"
              :key="name"
              class="apm-dep"
              :disabled="!dependency(name) || busy"
              @click="choose(dependency(name))"
            >
              <strong>{{ name }}</strong>
              <span>{{
                dependency(name)
                  ? statusText[dependency(name).status]
                  : "随包提供的依赖库"
              }}</span>
              <Icon v-if="dependency(name)" name="arrow" />
            </button>
          </div>
          <div
            v-if="selected.instances.length"
            v-show="tab === 'config'"
            class="apm-panel"
          >
            <p class="apm-note" v-if="!selected.managed">
              由其他加载器或插件包管理，仍可创建配置页。
            </p>
            <p class="apm-note" v-if="selected.uninstallReason">
              {{ selected.uninstallReason }}
            </p>
            <div class="apm-config">
              <div class="apm-config-heading">
                <h3>配置页面</h3>
                <span>复用 config-anything</span>
              </div>
              <div v-for="row in bound" :key="row.id" class="apm-bound">
                <RouterLink :to="`/s/apm/configs/${row.id}`">{{
                  row.title
                }}</RouterLink
                ><code>{{ row.path }}</code
                ><button
                  class="cad-text-btn"
                  :disabled="busy"
                  @click="remove(row)"
                >
                  移除页面
                </button>
              </div>
              <label v-if="selected.instances.length > 1" class="cad-field"
                >插件实例<select v-model="instanceId" :disabled="busy">
                  <option
                    v-for="p in selected.instances"
                    :key="p.id"
                    :value="p.id"
                  >
                    {{ p.name }} · {{ p.typeName }}
                  </option>
                </select></label
              >
              <fieldset :disabled="busy" class="apm-candidate-fields">
                <Candidates
                  v-if="instance"
                  :plugin="instance"
                  v-model="configPath"
                  v-model:title="configTitle"
                  :preview-enabled="false"
                  compact
                />
              </fieldset>
              <button
                class="cad-btn cad-primary"
                :disabled="
                  busy || !instance || !configPath.trim() || !configTitle.trim()
                "
                @click="bind"
              >
                确认文件并保存配置页<Icon name="check" />
              </button>
              <p class="apm-note">
                确认后页面将保存在 APM
                下，可单独授予管理员编辑权限。文件生效时间由目标插件决定。
              </p>
            </div>
          </div>
        </template>
      </div>
    </div>
  </section>
</template>
