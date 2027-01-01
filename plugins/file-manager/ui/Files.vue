<script setup>
import {
  computed,
  inject,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from "vue";
import { routerKey } from "vue-router";
import { useHost, useResource, useDirtyGuard, UiModal } from "@tsweb/client";
import Breadcrumbs from "./Breadcrumbs.vue";
import TextEditor from "./TextEditor.vue";
import ExplorerIcon from "./ExplorerIcon.vue";
import ContextMenu from "./ContextMenu.vue";
import JsonConfigurator from "./JsonConfigurator.vue";
import { parseDocument } from "./json-document.js";

const host = useHost(),
  router = inject(routerKey, null);
const directory = ref(""),
  tab = ref("server"),
  query = ref(""),
  rows = ref([]),
  loading = ref(false),
  listError = ref(""),
  valid = ref(false);
const busy = ref(false),
  progress = ref(""),
  message = ref(""),
  error = ref(""),
  drag = ref(false),
  uploadInput = ref(null);
const pathMode = ref(false),
  pathText = ref(""),
  pathInput = ref(null),
  selected = ref(new Set()),
  sort = ref("name"),
  descending = ref(false),
  page = ref(1);
const editor = ref(null),
  content = ref(""),
  original = ref(""),
  editorError = ref(""),
  remote = ref(null),
  form = ref(null),
  formError = ref("");
const editorMode = ref("raw"),
  configurator = ref(null),
  configIssue = ref(""),
  configNotice = ref("");
const jsonFile = computed(
  () => !!editor.value && /\.json$/i.test(editor.value.name),
);
const dirty = computed(
  () =>
    !!editor.value && (content.value !== original.value || !!configIssue.value),
);
function switchEditor(mode) {
  if (mode === editorMode.value) return;
  let notice = "";
  if (mode === "raw" && configIssue.value) {
    try {
      content.value = configurator.value.rawDocument();
      configIssue.value = "";
      notice = "数字输入已原样保留在原始 JSON 中，请检查后保存。";
    } catch (error) {
      configNotice.value = error.message;
      return;
    }
  }
  if (mode === "config") {
    const result = parseDocument(content.value);
    if (result.error) {
      configNotice.value = result.error;
      return;
    }
  }
  configNotice.value = notice;
  editorMode.value = mode;
}
function chooseEditor() {
  configIssue.value = "";
  configNotice.value = "";
  editorMode.value = "raw";
  if (jsonFile.value) {
    const result = parseDocument(content.value);
    if (result.error) configNotice.value = result.error;
    else editorMode.value = "config";
  }
}
const draftStored = ref(true);
useDirtyGuard(() => dirty.value);
const saved = useResource(
  (signal) => host.api("/api/file-manager/saved", { signal }),
  { server: true },
);
let operation,
  generation = 0,
  listingController,
  listingGeneration = 0,
  mounted = false;
const knownBinary =
  /\.(exe|dll|pdb|zip|gz|tgz|7z|rar|dat|bin|db|sqlite|sqlite3|wld|bak|png|jpe?g|gif|webp|ico|mp[34]|ogg|wav|pdf|woff2?)$/i;
const displayName = (row) => row.originalName || row.name;
const key = (row) => row.path || row.name;
const sourceRows = computed(() =>
  tab.value === "server" ? rows.value : saved.data.value?.entries || [],
);
const filtered = computed(() =>
  sourceRows.value
    .filter((row) =>
      (displayName(row) + " " + (row.sourcePath || ""))
        .toLowerCase()
        .includes(query.value.toLowerCase()),
    )
    .sort((a, b) => {
      if (!!a.directory !== !!b.directory) return a.directory ? -1 : 1;
      const value =
        sort.value === "name"
          ? displayName(a).localeCompare(displayName(b), "zh-CN", {
              numeric: true,
            })
          : sort.value === "size"
            ? a.size - b.size
            : new Date(a.modified) - new Date(b.modified);
      return descending.value ? -value : value;
    }),
);
const pages = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / 100)),
);
const visible = computed(() =>
  filtered.value.slice((page.value - 1) * 100, page.value * 100),
);
const selectedRows = computed(() =>
  sourceRows.value.filter((row) => selected.value.has(key(row))),
);
const activeRow = computed(() =>
  selectedRows.value.length === 1 ? selectedRows.value[0] : null,
);
const detailsVisible = ref(true),
  layout = ref("details"),
  clipboard = ref(null),
  menu = ref(null);
const explorer = ref(null),
  contextMenu = ref(null),
  properties = ref(null);
async function closeContext(reason) {
  contextMenu.value = null;
  if (reason === "action" || reason === "keyboard") {
    await nextTick();
    if (!editor.value && !form.value && !properties.value)
      explorer.value?.focus({ preventScroll: true });
  }
}
function openContext(row, event) {
  if (unavailable.value) return;
  if (!selected.value.has(key(row))) selectRow(row, event);
  menu.value = null;
  const bounds = event.currentTarget?.getBoundingClientRect();
  const hasPointer =
    Number.isFinite(event.clientX) &&
    Number.isFinite(event.clientY) &&
    (event.clientX !== 0 || event.clientY !== 0);
  contextMenu.value = {
    x: hasPointer ? event.clientX : (bounds?.left || 0) + 24,
    y: hasPointer ? event.clientY : bounds?.bottom || 24,
  };
}
function showProperties() {
  properties.value = selectedRows.value.map((row) => ({ ...row }));
}
function contextAction(action) {
  const row = activeRow.value;
  if (action === "properties") return showProperties();
  if (unavailable.value) return;
  if (action === "edit" && row) return preview(row);
  if (action === "open" && row) return openRow(row);
  if (action === "rename" && row) return openForm("rename", row);
  if (action === "copy" || action === "cut")
    return copySelection(action === "cut");
  if (action === "delete") return batch("delete", selectedRows.value);
  if (action === "download" || action === "transfer") return batch(action);
}
const history = ref([]),
  historyIndex = ref(-1);
let traveling = false,
  selectionAnchor = null,
  focusedKey = null;
const shortcuts = [
  { label: "插件目录", path: "ServerPlugins", icon: "folder" },
  { label: "日志目录", path: "tshock/logs", icon: "folder" },
  { label: "世界目录", path: "world", icon: "folder" },
  { label: "tshock 目录", path: "tshock", icon: "folder" },
  { label: "备份目录", path: "tshock/backups", icon: "folder" },
  {
    label: "config.json",
    path: "tshock/config.json",
    icon: "config",
    file: true,
  },
  {
    label: "sscconfig.json",
    path: "tshock/sscconfig.json",
    icon: "config",
    file: true,
  },
];
function rememberLocation() {
  if (traveling) return;
  const location = { path: directory.value, tab: tab.value };
  const current = history.value[historyIndex.value];
  if (current?.path === location.path && current?.tab === location.tab) return;
  history.value = history.value.slice(0, historyIndex.value + 1);
  history.value.push(location);
  historyIndex.value = history.value.length - 1;
}
async function travel(delta) {
  const index = historyIndex.value + delta,
    location = history.value[index];
  if (!location || busy.value || loading.value) return;
  traveling = true;
  try {
    if (location.tab === "server") {
      if (!(await loadDirectory(location.path, { history: false }))) return;
    }
    changeTab(location.tab);
    historyIndex.value = index;
  } finally {
    traveling = false;
  }
}
async function navigate(path) {
  if (busy.value || loading.value) return;
  tab.value = "server";
  if (await loadDirectory(path)) {
    rememberLocation();
    updateLocation();
    return true;
  }
}
async function shortcut(item) {
  if (!item.file) return navigate(item.path);
  if (!(await navigate(parent(item.path)))) return;
  const row = rows.value.find((row) => row.path === item.path);
  if (row) {
    selected.value = new Set([key(row)]);
    await preview(row);
  } else error.value = "找不到 " + item.path;
}
function selectRow(row, event = {}) {
  if (unavailable.value) return;
  event.currentTarget?.closest(".explorer")?.focus({ preventScroll: true });
  focusedKey = key(row);
  if (event.shiftKey && selectionAnchor) {
    const start = filtered.value.findIndex((r) => key(r) === selectionAnchor),
      end = filtered.value.indexOf(row);
    if (start >= 0) {
      selected.value = new Set(
        filtered.value
          .slice(Math.min(start, end), Math.max(start, end) + 1)
          .map(key),
      );
      return;
    }
  }
  if (event.ctrlKey || event.metaKey) toggle(row);
  else selected.value = new Set([key(row)]);
  selectionAnchor = key(row);
}
function openRow(row) {
  if (unavailable.value || !row) return;
  if (row.directory) return navigate(row.path);
  if (tab.value === "server" && editable(row)) return preview(row);
  return batch("download", [row]);
}
function typeName(row) {
  if (row.directory) return "文件夹";
  const ext = displayName(row).split(".");
  return ext.length > 1 ? ext.at(-1).toUpperCase() + " 文件" : "文件";
}
function copySelection(cut = false) {
  if (unavailable.value || tab.value !== "server" || !selectedRows.value.length)
    return;
  if (!cut && selectedRows.value.some((row) => row.directory)) {
    error.value = "复制暂仅支持文件，文件夹可使用剪切移动。";
    return;
  }
  clipboard.value = {
    cut,
    serverId: host.state.serverId,
    items: selectedRows.value.map((row) => ({ ...row })),
  };
  message.value = `已${cut ? "剪切" : "复制"} ${clipboard.value.items.length} 项，请进入目标目录粘贴`;
}
async function paste() {
  const clip = clipboard.value;
  if (
    !clip ||
    clip.serverId !== host.state.serverId ||
    unavailable.value ||
    tab.value !== "server"
  )
    return;
  let completed = 0;
  await run(async (scope) => {
    for (const row of clip.items) {
      let destination = join(directory.value, row.name);
      if (destination === row.path && clip.cut) continue;
      if (row.directory && directory.value.startsWith(row.path + "/"))
        throw Error("不能将文件夹移入其自身的子目录");
      if (rows.value.some((r) => r.path === destination)) {
        if (clip.cut) throw Error("目标目录已有同名项目：" + row.name);
        let n = 1;
        do {
          destination = join(
            directory.value,
            `${n === 1 ? "副本" : `副本 (${n})`}-${row.name}`,
          );
          n++;
        } while (rows.value.some((r) => r.path === destination));
      }
      await api(clip.cut ? "move" : "copy", scope, {
        path: row.path,
        destination,
        version: row.version,
      });
      completed++;
      if (clip.cut)
        clip.items = clip.items.filter((item) => item.path !== row.path);
    }
    message.value = `已粘贴 ${completed} 项`;
    if (clip.cut) clipboard.value = null;
  });
  if (completed) await refresh();
}
function keyboard(event) {
  if (
    editor.value ||
    properties.value ||
    form.value ||
    unavailable.value ||
    event.target.closest(
      "input,textarea,button,select,summary,a,[contenteditable=true]",
    )
  )
    return;
  const ctrl = event.ctrlKey || event.metaKey,
    k = event.key.toLowerCase();
  if (event.altKey && event.key === "Enter" && selectedRows.value.length) {
    event.preventDefault();
    showProperties();
    return;
  }
  if (ctrl && ["c", "x", "v", "a"].includes(k)) {
    event.preventDefault();
    if (k === "c" || k === "x") copySelection(k === "x");
    if (k === "v") paste();
    if (k === "a") selected.value = new Set(filtered.value.map(key));
  } else if (event.key === "Enter" && activeRow.value) {
    event.preventDefault();
    openRow(activeRow.value);
  } else if (event.key === "F2" && activeRow.value && tab.value === "server") {
    event.preventDefault();
    openForm("rename", activeRow.value);
  } else if (event.key === "Delete" && selectedRows.value.length) {
    event.preventDefault();
    batch("delete", selectedRows.value);
  } else if (event.key === "Escape") {
    selected.value = new Set();
    menu.value = null;
  } else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    const index = filtered.value.findIndex((row) => key(row) === focusedKey);
    const row =
      filtered.value[
        Math.max(
          0,
          Math.min(
            filtered.value.length - 1,
            index + (event.key === "ArrowDown" ? 1 : -1),
          ),
        )
      ];
    if (row) {
      selectRow(row, event);
      page.value = Math.floor(filtered.value.indexOf(row) / 100) + 1;
    }
  }
}
function closeMenu(event) {
  if (!event.target.closest(".explorer-menu")) menu.value = null;
}
const chosen = computed(() =>
  sourceRows.value.filter(
    (row) => selected.value.has(key(row)) && !row.directory,
  ),
);
const unavailable = computed(
  () =>
    busy.value ||
    loading.value ||
    (tab.value === "server" && !valid.value) ||
    !!(tab.value === "saved" && saved.error.value),
);
const bytes = (value) =>
  value < 1024
    ? value + " B"
    : value < 1048576
      ? (value / 1024).toFixed(1) + " KB"
      : (value / 1048576).toFixed(1) + " MB";
const date = (value) => new Date(value).toLocaleString();
const parent = (path) => path.split("/").slice(0, -1).join("/");
const join = (path, name) => (path ? path + "/" + name : name);
const editable = (row) =>
  !row.directory && row.size <= 5242880 && !knownBinary.test(row.name);
function normalize(value) {
  const path = String(value || "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/$/, "");
  if (
    path &&
    (/^[\/]|:/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === ".."))
  )
    throw Error("请输入游戏服根目录内的相对路径，例如 tshock/config.json");
  return path;
}
function updateLocation(
  path = directory.value,
  view = tab.value,
  replace = false,
) {
  if (!router || router.currentRoute.value.path !== "/s/files") return;
  const route = router.currentRoute.value;
  const next = {
    ...route.query,
    dir: path || undefined,
    view: view === "saved" ? "saved" : undefined,
  };
  if (
    route.query.dir === (next.dir || undefined) &&
    route.query.view === next.view
  )
    return;
  router[replace ? "replace" : "push"]({ path: route.path, query: next }).catch(
    () => {},
  );
}
async function loadDirectory(
  path = directory.value,
  { history = true, replace = false } = {},
) {
  if (busy.value) return;
  try {
    path = normalize(path);
  } catch (err) {
    error.value = err.message;
    return;
  }
  const current = ++listingGeneration;
  listingController?.abort();
  listingController = new AbortController();
  loading.value = true;
  valid.value = false;
  listError.value = "";
  selected.value = new Set();
  selectionAnchor = focusedKey = null;
  rows.value = [];
  try {
    const data = await host.api(
      "/api/file-manager/list?" + new URLSearchParams({ path }),
      { signal: listingController.signal },
    );
    if (current !== listingGeneration) return;
    const changed = directory.value !== path;
    directory.value = path;
    rows.value = data.entries || [];
    valid.value = true;
    pathMode.value = false;
    if (changed) query.value = "";
    page.value = 1;
    if (history) updateLocation(path, "server", replace);
    if (tab.value === "server") rememberLocation();
    return true;
  } catch (err) {
    if (current !== listingGeneration || err.name === "AbortError") return;
    listError.value = `无法打开 ${path || "游戏服根目录"}：${err.message}`;
    updateLocation(directory.value, tab.value, true);
  } finally {
    if (current === listingGeneration) loading.value = false;
  }
}
function changeTab(value) {
  tab.value = value;
  query.value = "";
  selected.value = new Set();
  page.value = 1;
  error.value = message.value = "";
  updateLocation(directory.value, value);
  if (value === "saved") saved.refresh();
  rememberLocation();
}
function toggle(row) {
  const next = new Set(selected.value);
  next.has(key(row)) ? next.delete(key(row)) : next.add(key(row));
  selected.value = next;
}
function order(value) {
  if (sort.value === value) descending.value = !descending.value;
  else {
    sort.value = value;
    descending.value = false;
  }
}
async function editPath() {
  pathText.value = directory.value;
  pathMode.value = true;
  await nextTick();
  pathInput.value?.focus();
  pathInput.value?.select();
}
function stop() {
  generation++;
  operation?.abort();
  operation = null;
  busy.value = false;
  progress.value = "";
  message.value = "操作已取消；已完成的文件会保留，请刷新确认。";
}
async function run(work) {
  if (busy.value) return;
  const current = ++generation,
    controller = (operation = new AbortController());
  const scope = {
    signal: controller.signal,
    serverId: host.state.serverId,
    token: host.state.token,
  };
  busy.value = true;
  error.value = message.value = "";
  try {
    await work(scope);
  } catch (err) {
    if (current === generation && err.name !== "AbortError") {
      error.value = err.message;
      if (editor.value) editorError.value = err.message;
      if (form.value) formError.value = err.message;
    }
  } finally {
    if (current === generation) {
      busy.value = false;
      progress.value = "";
      operation = null;
    }
  }
}
async function api(action, scope, json, params) {
  scope.signal.throwIfAborted();
  if (scope.serverId !== host.state.serverId)
    throw new DOMException("服务器已切换", "AbortError");
  const value = await host.api(
    "/api/file-manager/" +
      action +
      (params ? "?" + new URLSearchParams(params) : ""),
    {
      signal: scope.signal,
      ...(json === undefined ? {} : { method: "POST", json }),
    },
  );
  scope.signal.throwIfAborted();
  return value;
}
async function refresh() {
  if (tab.value === "saved") {
    await saved.refresh();
    return;
  }
  await loadDirectory(directory.value, { history: false });
}
function draftKey(path, server = host.state.serverId) {
  return (
    "tsweb:file-draft:" +
    JSON.stringify([host.state.user?.username || "current", server, path])
  );
}
function keepDraft() {
  if (!editor.value) return;
  try {
    if (content.value !== original.value)
      window.sessionStorage.setItem(
        editor.value.draftKey,
        JSON.stringify({
          content: content.value,
          version: editor.value.version,
        }),
      );
    else window.sessionStorage.removeItem(editor.value.draftKey);
    draftStored.value = true;
  } catch {
    draftStored.value = false;
  }
}
watch(content, keepDraft, { flush: "sync" });
function closeEditor() {
  if (busy.value) return;
  if (
    dirty.value &&
    !confirm(
      draftStored.value
        ? configIssue.value
          ? "配置视图还有未完成的输入，关闭会放弃这些输入；已完成的修改会保留为草稿。确认关闭？"
          : "修改尚未保存，确认关闭？草稿将保留在当前浏览器标签页，下次打开可恢复。"
        : "当前浏览器无法保留草稿，关闭会丢失修改。建议先下载草稿副本，仍要关闭？",
    )
  )
    return;
  keepDraft();
  editor.value = null;
  remote.value = null;
  editorError.value = "";
  configIssue.value = "";
  configNotice.value = "";
}
async function preview(row) {
  if (row.directory) {
    await loadDirectory(row.path);
    return;
  }
  if (!editable(row)) {
    error.value =
      row.size > 5242880
        ? "此文件超过文本编辑的 5 MB 限制，请使用下载。"
        : "此类文件不支持文本编辑，请使用下载。";
    return;
  }
  await run(async (scope) => {
    const value = await api("read", scope, undefined, { path: row.path });
    let draft;
    const storageKey = draftKey(row.path);
    try {
      draft = JSON.parse(window.sessionStorage.getItem(storageKey) || "null");
    } catch {}
    original.value = value.content;
    content.value = value.content;
    remote.value = null;
    editorError.value = "";
    draftStored.value = true;
    editor.value = { ...row, version: value.version, draftKey: storageKey };
    if (
      draft &&
      typeof draft.content === "string" &&
      confirm("发现此文件的未保存草稿，是否恢复？")
    ) {
      content.value = draft.content;
      if (draft.version !== value.version) {
        remote.value = value;
        editorError.value =
          "草稿对应的文件版本已变化，请比较服务器最新内容后再保存。";
        editor.value.version = draft.version;
      }
    } else {
      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {}
    }
    chooseEditor();
  });
}
async function save() {
  if (!editor.value || !dirty.value) return;
  if (configIssue.value) {
    configNotice.value = configIssue.value;
    return;
  }
  if (/\.json$/i.test(editor.value.name)) {
    try {
      JSON.parse(content.value.replace(/^\uFEFF/, ""));
    } catch (err) {
      editorError.value = "JSON 格式有误，尚未保存：" + err.message;
      return;
    }
  }
  await run(async (scope) => {
    editorError.value = "";
    const result = await api("write", scope, {
      path: editor.value.path,
      content: content.value,
      version: editor.value.version,
    });
    original.value = content.value;
    editor.value.version = result.version;
    remote.value = null;
    keepDraft();
    message.value = "文件已保存";
  });
  if (!busy.value && !dirty.value) await refresh();
}
async function compare() {
  await run(async (scope) => {
    remote.value = await api("read", scope, undefined, {
      path: editor.value.path,
    });
    editorError.value = "已读取服务器最新版本。你的草稿仍保留在编辑区。";
  });
}
function useRemote() {
  if (!confirm("使用服务器最新内容替换当前草稿？")) return;
  original.value = remote.value.content;
  content.value = remote.value.content;
  editor.value.version = remote.value.version;
  remote.value = null;
  editorError.value = "";
  keepDraft();
  chooseEditor();
}
async function retrySave() {
  if (!confirm("确认用编辑区草稿覆盖刚刚读取的服务器版本？")) return;
  editor.value.version = remote.value.version;
  await save();
}
function blobDownload(blob, name) {
  const url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportDraft() {
  blobDownload(
    new Blob([content.value], { type: "text/plain;charset=utf-8" }),
    editor.value.name + ".draft.txt",
  );
}
async function downloadOne(row, scope) {
  if (tab.value === "saved") {
    const response = await fetch(
      "/api/file-manager/saved/download?" +
        new URLSearchParams({ name: row.name }),
      {
        signal: scope.signal,
        headers: {
          Authorization: "Bearer " + scope.token,
          "x-server-id": scope.serverId,
        },
      },
    );
    if (!response.ok) throw Error((await response.json()).error || "下载失败");
    const blob = await response.blob();
    scope.signal.throwIfAborted();
    blobDownload(blob, displayName(row));
    return;
  }
  const chunks = [];
  let offset = 0,
    total,
    version = row.version;
  do {
    const part = await api("download", scope, undefined, {
      path: row.path,
      offset,
      length: 262144,
      version,
    });
    const chunk = Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0));
    if (
      part.offset !== offset ||
      part.version !== version ||
      (total !== undefined && part.total !== total) ||
      !Number.isSafeInteger(part.total) ||
      part.total > 209715200 ||
      part.total < offset + chunk.length ||
      (!chunk.length && offset < part.total)
    )
      throw Error("下载期间文件已变化，请刷新后重试");
    total = part.total;
    offset += chunk.length;
    chunks.push(chunk);
    progress.value =
      "下载 " + row.name + " · " + bytes(offset) + " / " + bytes(total);
  } while (offset < total);
  scope.signal.throwIfAborted();
  blobDownload(new Blob(chunks), row.name);
}
async function batch(action, items) {
  const targets = items || chosen.value;
  if (!targets.length) return;
  if (
    action === "delete" &&
    !confirm(
      `确认删除 ${targets.length} 项？此操作无法撤销，目录仅支持删除空目录。`,
    )
  )
    return;
  let completed = 0;
  await run(async (scope) => {
    for (const row of targets) {
      progress.value = `${completed + 1} / ${targets.length} · ${displayName(row)}`;
      if (action === "download") await downloadOne(row, scope);
      else if (action === "transfer")
        await api("transfer", scope, { path: row.path });
      else
        await api(tab.value === "saved" ? "saved/delete" : "delete", scope, {
          path: row.path,
          name: row.name,
          version: row.version,
        });
      completed++;
    }
    message.value =
      action === "download"
        ? `${completed} 个文件已交给浏览器下载`
        : `已${action === "delete" ? "删除" : "转存"} ${completed} 个文件`;
  });
  if (error.value && completed)
    error.value += `（已有 ${completed} 个文件完成）`;
  if (action !== "download") await refresh();
}
function openForm(action, row) {
  formError.value = "";
  error.value = "";
  form.value = {
    action,
    row,
    value:
      action === "rename"
        ? row.name
        : action === "restore"
          ? row.sourcePath || join(directory.value, displayName(row))
          : action === "copy"
            ? join(parent(row.path), "副本-" + row.name)
            : action === "move"
              ? row.path
              : "",
    directory: action === "folder",
  };
}
const formTitle = computed(
  () =>
    ({
      file: "新建文件",
      folder: "新建目录",
      rename: "重命名",
      move: "移动到",
      copy: "复制到",
      restore: "还原到游戏服",
    })[form.value?.action] || "",
);
async function submitForm() {
  const value = form.value;
  if (!value) return;
  await run(async (scope) => {
    let target = normalize(value.value);
    if (!target) throw Error("请输入名称或相对路径");
    if (
      ["rename", "file", "folder"].includes(value.action) &&
      target.includes("/")
    )
      throw Error("此处请输入名称，不能包含目录分隔符");
    if (value.action === "rename")
      target = join(parent(value.row.path), target);
    if (value.action === "file" || value.action === "folder")
      await api("create", scope, {
        path: join(directory.value, target),
        directory: value.action === "folder",
      });
    else if (value.action === "restore") {
      const listing = await api("list", scope, undefined, {
        path: parent(target),
      });
      const existing = listing.entries.find((row) => row.path === target);
      if (existing?.directory) throw Error("目标路径是目录，请输入文件路径");
      if (existing && !confirm("目标文件已存在，确认覆盖 " + target + "？"))
        return;
      await api("restore", scope, {
        name: value.row.name,
        path: target,
        savedVersion: value.row.version,
        overwrite: !!existing,
        version: existing?.version,
      });
    } else
      await api(value.action === "copy" ? "copy" : "move", scope, {
        path: value.row.path,
        destination: target,
        version: value.row.version,
      });
    message.value = formTitle.value + "成功";
    form.value = null;
  });
  if (!form.value) await refresh();
}
function base64(buffer) {
  let value = "";
  for (let i = 0; i < buffer.length; i += 8192)
    value += String.fromCharCode(...buffer.subarray(i, i + 8192));
  return btoa(value);
}
async function uploadFiles(input) {
  const targets = Array.from(input || []);
  if (!targets.length || unavailable.value || tab.value !== "server") return;
  let completed = 0;
  await run(async (scope) => {
    for (const file of targets) {
      if (file.size > 209715200)
        throw Error(file.name + " 超过 200 MB，未上传");
      const existing = rows.value.find((row) => row.name === file.name);
      if (existing?.directory) throw Error(file.name + " 与现有目录同名");
      if (existing && !confirm("文件 " + file.name + " 已存在，确认覆盖？"))
        continue;
      let id;
      try {
        id = (
          await api("upload/start", scope, {
            path: join(directory.value, file.name),
            total: file.size,
            overwrite: !!existing,
            version: existing?.version,
          })
        ).id;
        for (let offset = 0; offset < file.size; offset += 262144) {
          const buffer = new Uint8Array(
            await file.slice(offset, offset + 262144).arrayBuffer(),
          );
          await api("upload/chunk", scope, {
            id,
            offset,
            data: base64(buffer),
          });
          progress.value = `${completed + 1} / ${targets.length} · ${file.name} · ${bytes(Math.min(file.size, offset + buffer.length))} / ${bytes(file.size)}`;
        }
        const result = await api("upload/finish", scope, { id });
        id = null;
        completed++;
        const replacement = {
          name: file.name,
          path: join(directory.value, file.name),
          directory: false,
          size: file.size,
          version: result.version,
          modified: new Date().toISOString(),
        };
        rows.value = [
          ...rows.value.filter((row) => row.name !== file.name),
          replacement,
        ];
      } finally {
        if (id)
          fetch("/api/file-manager/upload/cancel", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + scope.token,
              "x-server-id": scope.serverId,
            },
            body: JSON.stringify({ id }),
            signal: AbortSignal.timeout(15000),
            keepalive: true,
          }).catch(() => {});
      }
    }
    message.value = `上传完成：${completed} 个文件`;
  });
  if (error.value && completed)
    error.value += `（已有 ${completed} 个文件上传完成）`;
  await refresh();
}
function picked(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  uploadFiles(files);
}
function drop(event) {
  drag.value = false;
  if (
    [...(event.dataTransfer.items || [])].some(
      (item) => item.webkitGetAsEntry?.()?.isDirectory,
    )
  ) {
    error.value = "暂不支持拖入整个目录，请选择目录内的文件。";
    return;
  }
  uploadFiles(event.dataTransfer.files);
}
watch(pages, (value) => {
  if (page.value > value) page.value = value;
});
watch(query, () => {
  page.value = 1;
  selected.value = new Set();
  selectionAnchor = null;
});
watch([directory, tab, loading, () => host.state.serverId], () => {
  contextMenu.value = null;
  menu.value = null;
});
watch(
  () => [
    router?.currentRoute.value.query.dir,
    router?.currentRoute.value.query.view,
  ],
  () => {
    if (!mounted || router?.currentRoute.value.path !== "/s/files") return;
    const route = router.currentRoute.value;
    if (
      route.query.dir !== directory.value &&
      (route.query.dir || "") !== directory.value
    )
      loadDirectory(String(route.query.dir || ""), { history: false });
    tab.value = route.query.view === "saved" ? "saved" : "server";
  },
);
watch(
  () => host.state.serverId,
  () => {
    clipboard.value = null;
    history.value = [];
    historyIndex.value = -1;
    selectionAnchor = null;
    keepDraft();
    generation++;
    operation?.abort();
    busy.value = false;
    editor.value = null;
    form.value = null;
    remote.value = null;
    properties.value = null;
    content.value = original.value = "";
    configIssue.value = configNotice.value = "";
    editorMode.value = "raw";
    directory.value = "";
    selected.value = new Set();
    message.value = error.value = "";
    loadDirectory("", { replace: true });
  },
);
onMounted(() => {
  document.addEventListener("click", closeMenu);
  mounted = true;
  tab.value =
    router?.currentRoute.value.query.view === "saved" ? "saved" : "server";
  loadDirectory(String(router?.currentRoute.value.query.dir || ""), {
    history: false,
  });
});
onUnmounted(() => {
  document.removeEventListener("click", closeMenu);
  keepDraft();
  generation++;
  operation?.abort();
  listingGeneration++;
  listingController?.abort();
});
</script>

<template>
  <section
    class="files-page"
    @dragover.prevent="drag = tab === 'server' && !unavailable"
    @dragleave.self="drag = false"
    @drop.prevent="drop"
  >
    <div
      ref="explorer"
      class="file-card explorer"
      :class="{ dragging: drag }"
      tabindex="0"
      @keydown="keyboard"
    >
      <div class="explorer-navigation">
        <div class="navigation-buttons">
          <button
            aria-label="后退"
            title="后退"
            :disabled="busy || loading || historyIndex <= 0"
            @click="travel(-1)"
          >
            <ExplorerIcon name="back" />
          </button>
          <button
            aria-label="前进"
            title="前进"
            :disabled="busy || loading || historyIndex >= history.length - 1"
            @click="travel(1)"
          >
            <ExplorerIcon name="forward" />
          </button>
          <button
            aria-label="返回上级目录"
            title="返回上级目录"
            :disabled="busy || loading || tab !== 'server' || !directory"
            @click="navigate(parent(directory))"
          >
            <ExplorerIcon name="up" />
          </button>
          <button
            aria-label="刷新"
            title="刷新"
            :disabled="busy || loading"
            @click="refresh"
          >
            <ExplorerIcon name="refresh" />
          </button>
        </div>
        <div
          class="explorer-address"
          @dblclick.self="tab === 'server' && editPath()"
        >
          <ExplorerIcon :name="tab === 'server' ? 'home' : 'folder'" />
          <form
            v-if="pathMode && tab === 'server'"
            class="path-form"
            @submit.prevent="navigate(pathText)"
            @keydown.esc.prevent="pathMode = false"
          >
            <input
              ref="pathInput"
              v-model="pathText"
              aria-label="相对目录路径"
            /><button :disabled="busy || loading">前往</button>
          </form>
          <Breadcrumbs
            v-else-if="tab === 'server'"
            :path="directory"
            :disabled="busy || loading"
            @navigate="navigate"
          />
          <span v-else>后端转存</span>
          <button
            v-if="tab === 'server' && !pathMode"
            class="path-edit"
            aria-label="输入目录路径"
            title="输入目录路径"
            @click="editPath"
          >
            <ExplorerIcon name="chevron" />
          </button>
        </div>
        <label class="explorer-search"
          ><input
            v-model="query"
            type="search"
            aria-label="搜索文件"
            :placeholder="
              '在 ' +
              (tab === 'saved'
                ? '后端转存'
                : directory.split('/').at(-1) || '游戏服') +
              ' 中搜索'
            " /><ExplorerIcon name="search"
        /></label>
      </div>
      <div class="explorer-commandbar">
        <div v-if="tab === 'server'" class="explorer-menu">
          <button
            :disabled="unavailable"
            aria-label="新建"
            :aria-expanded="menu === 'new'"
            @click="menu = menu === 'new' ? null : 'new'"
          >
            <ExplorerIcon name="new" /><span>新建</span
            ><ExplorerIcon class="caret" name="down" />
          </button>
          <div v-if="menu === 'new'" class="explorer-popup" role="menu">
            <button
              role="menuitem"
              @click="
                openForm('folder');
                menu = null;
              "
            >
              <ExplorerIcon name="folder" />新建目录
            </button>
            <button
              role="menuitem"
              @click="
                openForm('file');
                menu = null;
              "
            >
              <ExplorerIcon name="file" />新建文件
            </button>
          </div>
        </div>
        <span class="command-divider" />
        <button
          aria-label="剪切"
          title="剪切 (Ctrl+X)"
          :disabled="unavailable || tab !== 'server' || !selectedRows.length"
          @click="copySelection(true)"
        >
          <ExplorerIcon name="cut" />
        </button>
        <button
          aria-label="复制"
          title="复制 (Ctrl+C，仅文件)"
          :disabled="
            unavailable ||
            tab !== 'server' ||
            !selectedRows.length ||
            selectedRows.some((r) => r.directory)
          "
          @click="copySelection()"
        >
          <ExplorerIcon name="copy" />
        </button>
        <button
          aria-label="粘贴"
          title="粘贴 (Ctrl+V)"
          :disabled="unavailable || tab !== 'server' || !clipboard"
          @click="paste"
        >
          <ExplorerIcon name="paste" />
        </button>
        <button
          aria-label="重命名"
          title="重命名 (F2)"
          :disabled="unavailable || tab !== 'server' || !activeRow"
          @click="openForm('rename', activeRow)"
        >
          <ExplorerIcon name="rename" />
        </button>
        <button
          aria-label="保存到后端"
          title="保存到后端"
          :disabled="unavailable || tab !== 'server' || !chosen.length"
          @click="batch('transfer')"
        >
          <ExplorerIcon name="share" />
        </button>
        <button
          aria-label="删除所选"
          title="删除所选 (Delete)"
          :disabled="unavailable || !selectedRows.length"
          @click="batch('delete', selectedRows)"
        >
          <ExplorerIcon name="delete" />
        </button>
        <span class="command-divider" />
        <div class="explorer-menu">
          <button
            aria-label="排序"
            :aria-expanded="menu === 'sort'"
            @click="menu = menu === 'sort' ? null : 'sort'"
          >
            <ExplorerIcon name="sort" /><span>排序</span
            ><ExplorerIcon class="caret" name="down" />
          </button>
          <div v-if="menu === 'sort'" class="explorer-popup" role="menu">
            <button
              v-for="item in [
                { key: 'name', label: '名称' },
                { key: 'modified', label: '修改日期' },
                { key: 'size', label: '大小' },
              ]"
              :key="item.key"
              role="menuitemradio"
              :aria-checked="sort === item.key"
              @click="
                order(item.key);
                menu = null;
              "
            >
              {{ item.label }}
              {{ sort === item.key ? (descending ? "↓" : "↑") : "" }}
            </button>
          </div>
        </div>
        <div class="explorer-menu">
          <button
            aria-label="查看"
            :aria-expanded="menu === 'view'"
            @click="menu = menu === 'view' ? null : 'view'"
          >
            <ExplorerIcon name="view" /><span>查看</span
            ><ExplorerIcon class="caret" name="down" />
          </button>
          <div v-if="menu === 'view'" class="explorer-popup" role="menu">
            <button
              role="menuitemradio"
              :aria-checked="layout === 'details'"
              @click="
                layout = 'details';
                menu = null;
              "
            >
              <ExplorerIcon name="view" />详细列表
            </button>
            <button
              role="menuitemradio"
              :aria-checked="layout === 'icons'"
              @click="
                layout = 'icons';
                menu = null;
              "
            >
              <ExplorerIcon name="grid" />大图标
            </button>
          </div>
        </div>
        <div class="explorer-menu">
          <button
            aria-label="更多操作"
            title="更多操作"
            :aria-expanded="menu === 'more'"
            @click="menu = menu === 'more' ? null : 'more'"
          >
            <ExplorerIcon name="more" />
          </button>
          <div v-if="menu === 'more'" class="explorer-popup" role="menu">
            <button
              :disabled="unavailable || !activeRow"
              @click="
                openRow(activeRow);
                menu = null;
              "
            >
              打开
            </button>
            <button
              :disabled="unavailable || !chosen.length"
              @click="
                batch('download');
                menu = null;
              "
            >
              下载所选
            </button>
            <button
              v-if="tab === 'saved'"
              :disabled="unavailable || !activeRow"
              @click="
                openForm('restore', activeRow);
                menu = null;
              "
            >
              还原到游戏服
            </button>
            <button
              v-if="tab === 'server'"
              :disabled="unavailable || !activeRow"
              @click="
                openForm('move', activeRow);
                menu = null;
              "
            >
              移动到…
            </button>
            <button
              :disabled="unavailable"
              @click="
                selected = new Set(filtered.map(key));
                menu = null;
              "
            >
              全选
            </button>
          </div>
        </div>
        <button
          v-if="tab === 'server'"
          class="upload-command"
          :disabled="unavailable"
          @click="uploadInput.click()"
        >
          <ExplorerIcon name="upload" /><span>上传文件</span>
        </button>
        <button
          class="details-toggle"
          :aria-pressed="detailsVisible"
          @click="detailsVisible = !detailsVisible"
        >
          <ExplorerIcon name="info" /><span>详细信息</span>
        </button>
        <input
          ref="uploadInput"
          class="hidden"
          type="file"
          multiple
          aria-label="上传文件"
          @change="picked"
        />
      </div>
      <div class="explorer-body">
        <div class="explorer-sidebar" role="navigation" aria-label="常用位置">
          <button
            :class="{ active: tab === 'server' && !directory }"
            :disabled="busy || loading"
            @click="navigate('')"
          >
            <ExplorerIcon name="home" /><span>游戏服根目录</span>
          </button>
          <div class="sidebar-caption">常用位置</div>
          <button
            v-for="item in shortcuts"
            :key="item.path"
            :title="item.path"
            :class="{
              active:
                tab === 'server' &&
                (item.file
                  ? activeRow?.path === item.path
                  : directory === item.path),
            }"
            :disabled="busy || loading"
            @click="shortcut(item)"
          >
            <ExplorerIcon :name="item.icon" /><span>{{ item.label }}</span>
          </button>
          <div class="sidebar-divider" />
          <button
            :class="{ active: tab === 'saved' }"
            :disabled="busy || loading"
            @click="changeTab('saved')"
          >
            <ExplorerIcon name="share" /><span>后端转存</span>
          </button>
        </div>
        <main class="explorer-content" @click.self="selected = new Set()">
          <p v-if="message" class="notice success" role="status">
            {{ message }}
          </p>
          <p v-if="error && !editor && !form" class="notice error" role="alert">
            {{ error }}
          </p>
          <div v-if="busy && !editor && !form" class="operation" role="status">
            <span>{{ progress || "正在处理…" }}</span
            ><button @click="stop">取消操作</button>
          </div>
          <p
            v-if="tab === 'server' && listError"
            class="notice error"
            role="alert"
          >
            {{ listError }}
            <button @click="loadDirectory(directory)">
              返回当前目录并重试
            </button>
          </p>
          <p
            v-if="tab === 'saved' && saved.error.value"
            class="notice error"
            role="alert"
          >
            {{ saved.error.value }}
            <button @click="saved.refresh()">重试</button>
          </p>
          <p
            v-if="loading || (tab === 'saved' && saved.loading.value)"
            class="empty"
            role="status"
          >
            正在加载…
          </p>
          <div
            v-else-if="
              (tab === 'server' && valid) ||
              (tab === 'saved' && !saved.error.value)
            "
            class="explorer-list"
            :class="{ 'icon-layout': layout === 'icons' }"
            @click.self="selected = new Set()"
          >
            <table aria-label="文件列表" aria-multiselectable="true">
              <thead>
                <tr>
                  <th
                    :aria-sort="
                      sort === 'name'
                        ? descending
                          ? 'descending'
                          : 'ascending'
                        : 'none'
                    "
                  >
                    <button @click="order('name')">
                      名称 {{ sort === "name" ? (descending ? "↓" : "↑") : "" }}
                    </button>
                  </th>
                  <th class="modified">
                    <button @click="order('modified')">
                      {{ tab === "saved" ? "转存时间" : "修改日期" }}
                      {{ sort === "modified" ? (descending ? "↓" : "↑") : "" }}
                    </button>
                  </th>
                  <th class="file-type">类型</th>
                  <th class="size">
                    <button @click="order('size')">
                      大小 {{ sort === "size" ? (descending ? "↓" : "↑") : "" }}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in visible"
                  :key="key(row)"
                  :data-path="key(row)"
                  :aria-selected="selected.has(key(row))"
                  :class="{
                    selected: selected.has(key(row)),
                    cut:
                      clipboard?.cut &&
                      clipboard.items.some((r) => r.path === row.path),
                  }"
                  @click="selectRow(row, $event)"
                  @dblclick.prevent="openRow(row)"
                  @contextmenu.prevent.stop="openContext(row, $event)"
                >
                  <td class="name-cell">
                    <span
                      class="file-name"
                      :title="row.path || row.sourcePath || row.name"
                      ><ExplorerIcon
                        :name="
                          row.directory
                            ? 'folder'
                            : /\.json$/i.test(row.name)
                              ? 'config'
                              : 'file'
                        "
                      /><span>{{ displayName(row) }}</span></span
                    ><small v-if="tab === 'saved'">{{
                      row.sourcePath || "来源路径未记录"
                    }}</small>
                  </td>
                  <td class="modified muted">{{ date(row.modified) }}</td>
                  <td class="file-type muted">{{ typeName(row) }}</td>
                  <td class="size muted">
                    {{ row.directory ? "" : bytes(row.size) }}
                  </td>
                </tr>
                <tr v-if="!visible.length">
                  <td colspan="4" class="empty">
                    {{ query ? "没有匹配的文件" : "此目录暂无文件" }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </main>
        <div
          v-if="detailsVisible"
          class="explorer-details"
          role="complementary"
          aria-label="详细信息"
        >
          <template v-if="activeRow">
            <div class="detail-preview">
              <ExplorerIcon
                :name="
                  activeRow.directory
                    ? 'folder'
                    : /\.json$/i.test(activeRow.name)
                      ? 'config'
                      : 'file'
                "
              />
            </div>
            <h3>{{ displayName(activeRow) }}</h3>
            <button :disabled="unavailable" @click="openRow(activeRow)">
              {{
                activeRow.directory
                  ? "打开目录"
                  : tab === "server" && editable(activeRow)
                    ? "编辑"
                    : "下载"
              }}
            </button>
            <h4>详细信息</h4>
            <dl>
              <dt>类型</dt>
              <dd>{{ typeName(activeRow) }}</dd>
              <dt v-if="!activeRow.directory">大小</dt>
              <dd v-if="!activeRow.directory">{{ bytes(activeRow.size) }}</dd>
              <dt>文件位置</dt>
              <dd>
                {{ activeRow.path || activeRow.sourcePath || activeRow.name }}
              </dd>
              <dt>修改日期</dt>
              <dd>{{ date(activeRow.modified) }}</dd>
            </dl>
            <button
              v-if="tab === 'saved'"
              :disabled="unavailable"
              @click="openForm('restore', activeRow)"
            >
              还原到游戏服
            </button>
          </template>
          <div v-else class="detail-empty">
            <ExplorerIcon name="info" />
            <h3>
              {{
                selectedRows.length
                  ? `已选择 ${selectedRows.length} 项`
                  : "选择一个项目"
              }}
            </h3>
            <p>在此查看文件的详细信息</p>
          </div>
        </div>
      </div>
      <footer class="explorer-status">
        <span
          >{{ filtered.length }} 个项目
          <span v-if="selectedRows.length">
            · 选中 {{ selectedRows.length }} 个项目
            {{
              chosen.length
                ? bytes(chosen.reduce((sum, row) => sum + row.size, 0))
                : ""
            }}</span
          ></span
        >
        <nav v-if="pages > 1" aria-label="文件列表分页">
          <button :disabled="page <= 1" @click="page--">上一页</button
          ><span>{{ page }} / {{ pages }}</span
          ><button :disabled="page >= pages" @click="page++">下一页</button>
        </nav>
        <span class="status-hint">双击打开 · 可拖入文件上传</span>
      </footer>
      <div v-if="drag && !unavailable && tab === 'server'" class="drop-mask">
        松开以上传到 /{{ directory }}
      </div>
    </div>
    <ContextMenu
      v-if="contextMenu"
      :key="contextMenu.x + ':' + contextMenu.y"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :server="tab === 'server'"
      :single="selectedRows.length === 1"
      :folder="!!activeRow?.directory"
      :editable="!!activeRow && editable(activeRow)"
      :files-only="
        selectedRows.length > 0 && selectedRows.every((row) => !row.directory)
      "
      :disabled="unavailable"
      @action="contextAction"
      @close="closeContext"
    />
    <UiModal v-if="properties" title="属性" @close="properties = null">
      <div class="file-properties">
        <div class="properties-name">
          <ExplorerIcon
            :name="
              properties.length === 1 && properties[0].directory
                ? 'folder'
                : 'properties'
            "
          /><strong>{{
            properties.length === 1
              ? displayName(properties[0])
              : `已选择 ${properties.length} 个项目`
          }}</strong>
        </div>
        <dl>
          <template v-if="properties.length === 1"
            ><dt>类型</dt>
            <dd>{{ typeName(properties[0]) }}</dd>
            <dt>位置</dt>
            <dd>
              {{
                properties[0].sourcePath ||
                properties[0].path ||
                properties[0].name
              }}
            </dd>
            <dt>修改日期</dt>
            <dd>{{ date(properties[0].modified) }}</dd></template
          >
          <template v-else
            ><dt>包含</dt>
            <dd>
              {{ properties.filter((row) => !row.directory).length }} 个文件，{{
                properties.filter((row) => row.directory).length
              }}
              个文件夹
            </dd></template
          >
          <dt>文件大小</dt>
          <dd>
            {{
              properties.every((row) => row.directory)
                ? "未统计"
                : bytes(
                    properties
                      .filter((row) => !row.directory)
                      .reduce((total, row) => total + row.size, 0),
                  )
            }}
            <span
              v-if="
                properties.some((row) => row.directory) &&
                properties.some((row) => !row.directory)
              "
              >（仅所选文件）</span
            >
          </dd>
          <dt>存储位置</dt>
          <dd>{{ tab === "server" ? "游戏服" : "后端转存" }}</dd>
        </dl>
        <div class="form-actions">
          <button @click="properties = null">关闭</button>
        </div>
      </div>
    </UiModal>
    <UiModal
      v-if="editor"
      :title="editor.name"
      :contained="jsonFile && editorMode === 'config'"
      :close-on-backdrop="false"
      @close="closeEditor"
    >
      <div
        class="editor-body"
        :class="{ 'config-editor-body': jsonFile && editorMode === 'config' }"
      >
        <p class="editor-path">
          /{{ editor.path }}
          <span v-if="dirty">{{
            draftStored
              ? "· 尚未保存，草稿自动保留"
              : "· 草稿无法自动保留，请先下载副本"
          }}</span
          ><span v-else-if="message === '文件已保存'">· 已保存</span>
        </p>
        <div
          v-if="jsonFile"
          class="json-editor-tabs"
          role="tablist"
          aria-label="JSON 编辑模式"
        >
          <button
            role="tab"
            :aria-selected="editorMode === 'config'"
            :disabled="busy"
            @click="switchEditor('config')"
          >
            <ExplorerIcon name="config" />配置视图</button
          ><button
            role="tab"
            :aria-selected="editorMode === 'raw'"
            :disabled="busy"
            @click="switchEditor('raw')"
          >
            <ExplorerIcon name="file" />原始 JSON
          </button>
        </div>
        <p v-if="configNotice" class="config-notice" role="status">
          {{ configNotice }}
        </p>
        <JsonConfigurator
          v-if="jsonFile && editorMode === 'config'"
          ref="configurator"
          key="json-configurator"
          v-model="content"
          :original="original"
          :disabled="busy"
          @validity="configIssue = $event"
          @save="save"
        />
        <TextEditor
          v-else
          key="raw-editor"
          v-model="content"
          :name="editor.name"
          :disabled="busy"
          @save="save"
        />
        <div v-if="editorError" class="conflict" role="alert">
          <p>{{ editorError }}</p>
          <div>
            <button :disabled="busy" @click="compare">读取最新版本并比较</button
            ><button @click="exportDraft">下载草稿副本</button>
          </div>
        </div>
        <details v-if="remote" class="remote-version" open>
          <summary>服务器最新内容（只读，与上方草稿比较）</summary>
          <pre>{{ remote.content }}</pre>
          <div>
            <button :disabled="busy" @click="useRemote">使用服务器版本</button
            ><button :disabled="busy || !dirty" @click="retrySave">
              基于最新版本重试保存
            </button>
          </div>
        </details>
        <div class="editor-actions">
          <span>{{
            busy
              ? "正在保存或读取…"
              : dirty
                ? "有未保存的修改"
                : "修改前后会校验文件版本"
          }}</span
          ><button v-if="dirty" @click="exportDraft">下载草稿副本</button
          ><button :disabled="busy" @click="closeEditor">关闭</button
          ><button
            class="primary"
            :disabled="busy || !dirty || !!configIssue"
            @click="save"
          >
            {{ busy ? "正在处理…" : "保存修改" }}
          </button>
        </div>
      </div>
    </UiModal>
    <UiModal
      v-if="form"
      :title="formTitle"
      :close-on-backdrop="false"
      @close="!busy && (form = null)"
    >
      <form class="file-form" @submit.prevent="submitForm">
        <p v-if="form.row" class="muted">
          {{ form.row.path || form.row.sourcePath || form.row.name }}
        </p>
        <label
          >{{
            ["file", "folder", "rename"].includes(form.action)
              ? "名称"
              : "目标相对路径"
          }}<input
            v-model="form.value"
            :disabled="busy"
            autofocus
            required
            :aria-label="
              ['file', 'folder', 'rename'].includes(form.action)
                ? '名称'
                : '目标相对路径'
            "
        /></label>
        <p v-if="form.action === 'restore'" class="muted">
          还原前会检查目标文件；覆盖已有文件需要再次确认。
        </p>
        <p v-if="formError" class="error" role="alert">{{ formError }}</p>
        <div class="form-actions">
          <button type="button" :disabled="busy" @click="form = null">
            取消</button
          ><button class="primary" :disabled="busy">
            {{ busy ? "正在处理…" : "确认" }}
          </button>
        </div>
      </form>
    </UiModal>
  </section>
</template>

<style scoped src="./explorer.css"></style>
<style scoped>
.editor-body {
  min-width: 0;
  width: 100%;
  display: grid;
  gap: 12px;
}
.config-editor-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.config-editor-body > :not(.json-configurator) {
  flex-shrink: 0;
}
.config-editor-body > .json-configurator {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-right: 8px;
}
.config-editor-body > .conflict,
.config-editor-body > .remote-version {
  max-height: 25%;
  overflow: auto;
}
.json-editor-tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
}
.json-editor-tabs button {
  display: flex;
  align-items: center;
  gap: 7px;
  border-color: transparent;
  color: var(--muted);
}
.json-editor-tabs [aria-selected="true"] {
  background: var(--surface-raised);
  color: var(--accent);
  border-color: var(--border);
}
.json-editor-tabs svg {
  width: 16px;
  height: 16px;
}
.config-notice {
  font-size: 12px;
  line-height: 1.6;
  color: var(--muted);
  margin: 0;
  padding: 10px 12px;
  background: var(--surface-raised);
  border-radius: 5px;
}
.editor-path {
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
  color: var(--muted);
}
.editor-path span {
  color: var(--accent);
}
.editor-actions,
.form-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.editor-actions > span {
  margin-right: auto;
  color: var(--muted);
  font-size: 12px;
}
.conflict {
  border: 1px solid var(--border);
  padding: 10px;
  border-radius: 7px;
  color: var(--danger);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.conflict p {
  margin: 0 0 8px;
}
.conflict > div,
.remote-version > div {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  color: var(--text);
}
.remote-version {
  min-width: 0;
  font-size: 12px;
  color: var(--muted);
}
.remote-version pre {
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.file-form {
  display: grid;
  gap: 16px;
  min-width: 0;
}
.file-form p {
  margin: 0;
  overflow-wrap: anywhere;
}
.file-form label {
  display: grid;
  gap: 8px;
}
@media (max-width: 600px) {
  .editor-actions > span {
    width: 100%;
    margin: 0;
  }
}
</style>
