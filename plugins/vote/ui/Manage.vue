<script setup>
import {
  ref,
  computed,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount,
} from "vue";
import { useHost, useDirtyGuard, UiModal } from "@tsweb/client";
import Results from "./ManageResults.vue";
import Icon from "./ManageIcon.vue";
import Fields from "./ManageFields.vue";
import Drawer from "./ManageDrawer.vue";
import Rendering from "./Rendering.vue";
import ScrollArea from "./VoteScrollArea.vue";

const props = defineProps({ archive: Boolean });
const host = useHost(),
  lifetime = new AbortController();
const rounds = ref([]),
  loading = ref(true),
  loaded = ref(false),
  error = ref(""),
  draftConflict = ref(false),
  busy = ref(false);
const availability = ref({ qqBindAvailable: true, playtimeAvailable: true });
const selection = ref(null),
  query = ref(""),
  tab = ref("results"),
  recordQuery = ref("");
const detail = ref(null),
  detailLoading = ref(false),
  detailError = ref("");
const createOpen = ref(false),
  renderingOpen = ref(false),
  createError = ref(""),
  editError = ref(""),
  optionError = ref(""),
  newOption = ref("");
const confirmation = ref(null),
  actionError = ref(""),
  toast = ref(""),
  now = ref(Date.now());
const blank = () => ({
  title: "",
  description: "",
  options: ["", ""],
  endAt: "",
  maxVotesPerUser: 1,
  baseWeight: 1,
  allowProposals: false,
  maxProposalsPerUser: 1,
  allowUnbound: true,
  weightRules: [],
});
const form = ref(blank()),
  settings = ref(blank()),
  settingsBaseline = ref("");
let disposed = false,
  loadGeneration = 0,
  detailGeneration = 0,
  interval,
  toastTimer;
const pageRounds = computed(() => {
  const list = rounds.value.filter((r) => !!r.archived === props.archive);
  return props.archive
    ? list.sort((a, b) =>
        (b.archivedAt || "").localeCompare(a.archivedAt || ""),
      )
    : list;
});
const current = computed(() =>
  pageRounds.value.find((r) => r.id === selection.value),
);
const navigatorList = ref(null),
  navHighlight = ref(null);
const pageRoot = ref(null),
  pageHeight = ref("100%");
const renderingRef = ref(null);
function closeRendering() {
  if (renderingRef.value?.busy) return;
  if (
    !renderingRef.value?.dirty ||
    window.confirm("图片样式尚未保存，确定放弃修改？")
  )
    renderingOpen.value = false;
}
function fitPage() {
  if (pageRoot.value)
    pageHeight.value = `${Math.max(280, window.innerHeight - pageRoot.value.getBoundingClientRect().top - 16)}px`;
}
let navigatorResize;
function positionSelection() {
  const list = navigatorList.value;
  const selected = list?.querySelector(".round-nav.selected");
  if (!selected) {
    navHighlight.value = null;
    return;
  }
  navHighlight.value = {
    width: `${selected.offsetWidth}px`,
    height: `${selected.offsetHeight}px`,
    transform: `translate3d(${selected.offsetLeft}px, ${selected.offsetTop}px, 0)`,
  };
}
const isOpen = (r) => r?.status === "open" && !r.archived;
const countVotes = (r) =>
  (r?.options || []).reduce((sum, o) => sum + Number(o.votes || 0), 0);
const archiveCount = computed(
  () => rounds.value.filter((r) => r.archived).length,
);
const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return pageRounds.value.filter((r) => r.title.toLowerCase().includes(needle));
});
function selectVisible(preferred = selection.value) {
  selection.value =
    filtered.value.find((r) => r.id === preferred)?.id ??
    filtered.value[0]?.id ??
    null;
}
watch(query, () => {
  if (!dirty.value && !busy.value) selectVisible();
});
watch([selection, filtered], positionSelection, { flush: "post" });
watch(
  selection,
  () => {
    navigatorList.value
      ?.querySelector(".round-nav.selected")
      ?.scrollIntoView?.({ block: "nearest" });
  },
  { flush: "post" },
);
onMounted(async () => {
  await nextTick();
  if (disposed) return;
  positionSelection();
  navigatorResize = new ResizeObserver(positionSelection);
  if (navigatorList.value) navigatorResize.observe(navigatorList.value);
});
onBeforeUnmount(() => navigatorResize?.disconnect());
const dirty = computed(
  () =>
    settingsBaseline.value &&
    JSON.stringify(settings.value) !== settingsBaseline.value,
);
const createDirty = computed(
  () => JSON.stringify(form.value) !== JSON.stringify(blank()),
);
const status = (r) => (r.archived ? "archived" : r.status);
const statusText = (r) =>
  ({ open: "进行中", closed: "已结束", archived: "已归档" })[status(r)];
const fmt = (value) =>
  value
    ? new Date(value).toLocaleString("zh-CN", { hour12: false })
    : "长期开放";
const roundDate = (r) => {
  const date = r.archived ? r.archivedAt : r.closedAt || r.endAt;
  return date ? new Date(date).toLocaleDateString("zh-CN") : "";
};
const deadline = (r) => {
  if (r.archived) return "已从玩家页隐藏";
  if (r.status !== "open") return "投票已结束";
  if (!r.endAt) return "长期开放";
  const remaining = new Date(r.endAt).getTime() - now.value;
  if (remaining <= 0) return "已到截止时间";
  if (remaining < 3600000) return `还剩 ${Math.ceil(remaining / 60000)} 分钟`;
  return remaining < 86400000
    ? `还剩 ${Math.ceil(remaining / 3600000)} 小时`
    : `还剩 ${Math.ceil(remaining / 86400000)} 天`;
};
const localInput = (value) => {
  if (!value) return "";
  const d = new Date(value),
    pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const voterName = (v) => v.player || "未绑定";
const voterQq = (v) =>
  v.qq
    ? v.nickname && v.nickname !== v.qq
      ? `${v.nickname} · ${v.qq}`
      : String(v.qq)
    : "—";
const proposerText = (o) =>
  o.proposerDisplay || o.proposer || o.proposerQq || "身份未记录";
const recordRows = computed(() =>
  (detail.value?.options || [])
    .flatMap((o) =>
      (o.voters || []).map((v, i) => ({
        ...v,
        option: o.text,
        key: `${o.id}-${i}`,
      })),
    )
    .filter((v) =>
      [voterName(v), voterQq(v), v.option]
        .join(" ")
        .toLowerCase()
        .includes(recordQuery.value.trim().toLowerCase()),
    ),
);
const proposals = computed(() =>
  (detail.value?.options || []).filter((o) => o.type === "custom"),
);
function notify(message) {
  toast.value = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 3500);
}
async function api(url, method = "GET", json) {
  const data = await host.api(url, { method, json, signal: lifetime.signal });
  if (data?.success === false) throw new Error(data.error || "操作失败");
  return data;
}
function syncSettings(r) {
  if (!r) {
    settingsBaseline.value = "";
    return;
  }
  settings.value = {
    title: r.title || "",
    description: r.description || "",
    endAt: localInput(r.endAt),
    maxVotesPerUser: r.maxVotesPerUser ?? 1,
    baseWeight: r.baseWeight ?? 1,
    allowProposals: !!r.allowProposals,
    maxProposalsPerUser: r.maxProposalsPerUser ?? 1,
    allowUnbound: r.allowUnbound !== false,
    weightRules: (r.weightRules || []).map((x) => ({ ...x })),
  };
  settingsBaseline.value = JSON.stringify(settings.value);
}
async function loadRounds(quiet = false, preferred) {
  const generation = ++loadGeneration;
  if (!quiet) loading.value = true;
  try {
    const data = await api("/api/vote/admin/rounds");
    if (disposed || generation !== loadGeneration) return;
    const incoming = data.rounds || [];
    // A concurrent archive, restore or deletion must not discard the editor.
    draftConflict.value =
      !!dirty.value &&
      !incoming.some(
        (r) => r.id === selection.value && !!r.archived === props.archive,
      );
    if (draftConflict.value) return;
    rounds.value = incoming;
    availability.value = data;
    loaded.value = true;
    error.value = "";
    now.value = Date.now();
    if (preferred || !dirty.value || !current.value) selectVisible(preferred);
    if (!dirty.value) syncSettings(current.value);
  } catch (err) {
    if (!disposed && generation === loadGeneration)
      error.value = `加载失败：${err.message}`;
  } finally {
    if (!disposed && generation === loadGeneration) loading.value = false;
  }
}
watch(dirty, (value) => {
  if (!value && draftConflict.value && !busy.value) loadRounds(true);
});
async function loadDetail() {
  const r = current.value,
    generation = ++detailGeneration;
  if (!r) return;
  detailLoading.value = true;
  detailError.value = "";
  detail.value = null;
  try {
    const data = await api(
      `/api/vote/admin/rounds/${encodeURIComponent(r.id)}/detail`,
    );
    if (
      !disposed &&
      generation === detailGeneration &&
      current.value?.id === r.id
    )
      detail.value = data.round;
  } catch (err) {
    if (!disposed && generation === detailGeneration)
      detailError.value = err.message;
  } finally {
    if (!disposed && generation === detailGeneration)
      detailLoading.value = false;
  }
}
watch(selection, () => {
  detailGeneration++;
  detail.value = null;
  detailError.value = "";
  recordQuery.value = "";
  newOption.value = "";
  optionError.value = "";
  editError.value = "";
  syncSettings(current.value);
  tab.value = "results";
});
watch(tab, (value) => {
  if (["records", "proposals"].includes(value)) loadDetail();
});
function leaveSettings() {
  return !dirty.value || confirm("当前设置尚未保存，确认放弃修改？");
}
function chooseRound(r) {
  if (r && !busy.value && r.id !== selection.value && leaveSettings())
    selection.value = r.id;
}
function pickRound(event) {
  query.value = "";
  chooseRound(pageRounds.value.find((r) => r.id === event.target.value));
  event.target.value = selection.value;
}
function chooseTab(value) {
  if (busy.value || value === tab.value) return;
  if (tab.value === "settings" && !leaveSettings()) return;
  if (tab.value === "settings") syncSettings(current.value);
  tab.value = value;
}
function openCreate() {
  if (!busy.value && leaveSettings()) {
    syncSettings(current.value);
    createError.value = "";
    createOpen.value = true;
  }
}
function closeCreate() {
  if (
    !busy.value &&
    (!createDirty.value || confirm("新投票尚未发布，确认放弃草稿？"))
  ) {
    createOpen.value = false;
    form.value = blank();
  }
}
function payload(model, create = false) {
  if (!model.title.trim()) throw new Error("请填写投票标题");
  const out = {
    title: model.title.trim(),
    description: model.description.trim(),
    endAt: model.endAt ? new Date(model.endAt).toISOString() : null,
  };
  if (create) {
    out.options = model.options.map((o) => o.trim()).filter(Boolean);
    if (!out.options.length) throw new Error("请至少填写一个选项");
  }
  if (create || current.value?.status === "open")
    Object.assign(out, {
      maxVotesPerUser: Number(model.maxVotesPerUser),
      baseWeight: Number(model.baseWeight),
      allowProposals: model.allowProposals,
      maxProposalsPerUser: Number(model.maxProposalsPerUser),
      allowUnbound: model.allowUnbound,
      weightRules: model.weightRules.map((r) => ({
        field: r.field,
        op: ">=",
        threshold: Number(r.threshold),
        weight: Number(r.weight),
      })),
    });
  return out;
}
async function createRound() {
  if (busy.value) return;
  busy.value = true;
  createError.value = "";
  try {
    const data = await api(
      "/api/vote/rounds",
      "POST",
      payload(form.value, true),
    );
    if (disposed) return;
    createOpen.value = false;
    form.value = blank();
    syncSettings(current.value);
    query.value = "";
    await loadRounds(true, data.round.id);
    notify("投票已发布");
  } catch (err) {
    if (!disposed) createError.value = err.message;
  } finally {
    if (!disposed) busy.value = false;
  }
}
async function saveSettings() {
  if (busy.value || !current.value) return;
  busy.value = true;
  editError.value = "";
  try {
    await api(
      `/api/vote/rounds/${encodeURIComponent(current.value.id)}`,
      "PATCH",
      payload(settings.value),
    );
    if (disposed) return;
    settingsBaseline.value = JSON.stringify(settings.value);
    await loadRounds(true);
    notify("设置已保存，历史选票分值保持不变");
  } catch (err) {
    if (!disposed) editError.value = err.message;
  } finally {
    if (!disposed) busy.value = false;
  }
}
async function addOption() {
  if (busy.value || !newOption.value.trim()) return;
  busy.value = true;
  optionError.value = "";
  try {
    await api(
      `/api/vote/rounds/${encodeURIComponent(current.value.id)}/options`,
      "POST",
      { text: newOption.value.trim() },
    );
    if (disposed) return;
    newOption.value = "";
    await loadRounds(true);
    notify("选项已添加");
  } catch (err) {
    if (!disposed) optionError.value = err.message;
  } finally {
    if (!disposed) busy.value = false;
  }
}
function confirmOperation(action, option) {
  if (busy.value || !current.value || !leaveSettings()) return;
  syncSettings(current.value);
  const r = current.value,
    id = encodeURIComponent(r.id),
    meta = {
      close: {
        title: "结束这轮投票？",
        text: "结束后玩家无法再投票或提案，已投出的票仍会保留。手动结束不可重新开放。",
        button: "确认结束",
        path: `/api/vote/rounds/${id}/close`,
      },
      archive: {
        title: "归档这轮投票？",
        text: "归档后将从玩家页隐藏并暂停参与，可以随时取消归档。",
        button: "确认归档",
        path: `/api/vote/rounds/${id}/archive`,
      },
      unarchive: {
        title: "取消归档？",
        text: "轮次将重新显示在玩家页；已结束的投票仍保持结束状态。",
        button: "确认取消归档",
        path: `/api/vote/rounds/${id}/unarchive`,
      },
      delete: {
        title: "删除这轮投票？",
        text: "这轮投票及所有选票将永久删除，无法恢复。",
        button: "确认删除",
        path: `/api/vote/rounds/${id}`,
        method: "DELETE",
        danger: true,
      },
      removeOption: {
        title: "删除这个选项？",
        text: `选项「${option?.text}」和它的 ${option?.votes || 0} 张选票将永久删除，无法恢复。`,
        button: "确认删除选项",
        path: `/api/vote/rounds/${id}/options/${encodeURIComponent(option?.id)}`,
        method: "DELETE",
        danger: true,
      },
    };
  actionError.value = "";
  confirmation.value = {
    ...meta[action],
    action,
    roundId: r.id,
    roundTitle: r.title,
  };
}
async function runOperation() {
  if (busy.value || !confirmation.value) return;
  const operation = confirmation.value;
  busy.value = true;
  actionError.value = "";
  try {
    await api(operation.path, operation.method || "POST", operation.json);
    if (disposed) return;
    confirmation.value = null;
    // Keep the confirmed move visible even if the following GET fails.
    if (["archive", "unarchive"].includes(operation.action)) {
      const moved = rounds.value.find((r) => r.id === operation.roundId);
      if (moved) moved.archived = operation.action === "archive";
      selectVisible();
    }
    await loadRounds(true);
    if (["records", "proposals"].includes(tab.value)) await loadDetail();
    notify(
      {
        archive: "已移至「已归档」",
        unarchive: "已移回「未归档」",
      }[operation.action] || "操作已完成",
    );
  } catch (err) {
    if (!disposed) actionError.value = err.message;
  } finally {
    if (!disposed) busy.value = false;
  }
}
useDirtyGuard(() => !!dirty.value || (createOpen.value && createDirty.value));
onMounted(() => {
  fitPage();
  window.addEventListener("resize", fitPage);
  loadRounds();
  interval = setInterval(() => {
    now.value = Date.now();
    if (
      !document.hidden &&
      !busy.value &&
      !createOpen.value &&
      !confirmation.value
    ) {
      loadRounds(true);
      if (["records", "proposals"].includes(tab.value)) loadDetail();
    }
  }, 15000);
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", fitPage);
  disposed = true;
  loadGeneration++;
  detailGeneration++;
  lifetime.abort();
  clearInterval(interval);
  clearTimeout(toastTimer);
});
</script>

<template>
  <div ref="pageRoot" class="vote-management" :style="{ height: pageHeight }">
    <main class="studio-layout content-width">
      <header class="page-heading">
        <h1>
          <span class="vote-mark"
            ><Icon :name="archive ? 'archive' : 'poll'" :size="23"
          /></span>
          {{ archive ? "投票归档" : "投票管理" }}
        </h1>
        <div class="heading-actions">
          <button
            class="button secondary"
            aria-label="图片样式"
            title="图片样式"
            @click="renderingOpen = true"
          >
            <Icon name="settings" /><span>图片样式</span>
          </button>
          <a
            class="button secondary"
            aria-label="玩家页预览"
            title="玩家页预览"
            href="/vote"
            target="_blank"
            rel="noopener"
            ><Icon name="eye" /><span>玩家页预览</span></a
          >
          <button
            v-if="!archive"
            class="button primary"
            :disabled="busy || !loaded"
            @click="openCreate"
          >
            <Icon name="plus" /> 新建投票
          </button>
        </div>
      </header>
      <p v-if="!availability.qqBindAvailable" class="page-notice">
        QQ 绑定尚未启用，玩家暂时无法登录或在群内参与。
      </p>
      <p v-if="!availability.playtimeAvailable" class="page-notice">
        在线统计尚未启用，已绑定玩家暂时无法参与按时长加权的投票。
      </p>
      <p v-if="draftConflict" class="page-notice" role="alert">
        本轮已移出当前列表，未保存的草稿仍保留在编辑器中。保存或放弃草稿后将刷新列表。
      </p>
      <p v-if="error" class="page-error" role="alert">
        {{ error }}
        <button :disabled="loading" @click="loadRounds()">重试</button>
      </p>
      <div class="vote-workspace">
        <div class="round-navigator" role="complementary" aria-label="投票轮次">
          <nav class="round-pages" aria-label="投票分类">
            <RouterLink to="/b/vote" :class="{ active: !archive }">
              <Icon name="ballot" :size="16" /> 未归档
              <span>{{ loaded ? rounds.length - archiveCount : "–" }}</span>
            </RouterLink>
            <RouterLink to="/b/vote/archive" :class="{ active: archive }">
              <Icon name="archive" :size="16" /> 已归档
              <span>{{ loaded ? archiveCount : "–" }}</span>
            </RouterLink>
          </nav>
          <label v-if="pageRounds.length" class="mobile-round-picker">
            <span>切换投票</span>
            <select
              :value="selection"
              :disabled="busy"
              aria-label="切换投票轮次"
              @change="pickRound"
            >
              <option v-for="r in pageRounds" :key="r.id" :value="r.id">
                {{ r.title }} · {{ statusText(r) }}
              </option>
            </select>
          </label>
          <label class="search">
            <Icon name="search" :size="16" />
            <input
              v-model="query"
              :disabled="busy"
              type="search"
              placeholder="搜索投票标题"
              aria-label="搜索投票"
            />
          </label>
          <div v-if="loading && !loaded" class="small-empty" role="status">
            正在加载投票…
          </div>
          <ScrollArea class="rounds-scroll" label="投票轮次"
            ><div
              ref="navigatorList"
              class="navigator-list"
              :class="{ 'selection-ready': navHighlight }"
            >
              <div
                v-if="navHighlight"
                class="round-selection"
                :style="navHighlight"
                aria-hidden="true"
              ></div>
              <button
                v-for="r in filtered"
                :key="r.id"
                class="round-nav"
                :class="{ selected: selection === r.id }"
                :aria-pressed="selection === r.id"
                :disabled="busy"
                @click="chooseRound(r)"
              >
                <span class="nav-round-status" :class="status(r)">
                  <i></i>{{ statusText(r) }}
                  <small>{{ isOpen(r) ? deadline(r) : roundDate(r) }}</small>
                </span>
                <strong>{{ r.title }}</strong>
                <span class="nav-round-footer">
                  <Icon name="people" :size="14" />
                  {{ r.participants ?? "—" }} 人
                  <span>{{ r.options.length }} 个选项</span>
                  <Icon class="round-nav-arrow" name="arrow" :size="16" />
                </span>
              </button>
              <div v-if="loaded && !filtered.length" class="small-empty">
                {{
                  pageRounds.length
                    ? "没有匹配的轮次"
                    : archive
                      ? "暂无归档"
                      : "暂无投票"
                }}
                <button v-if="query" class="text-button" @click="query = ''">
                  清除搜索
                </button>
              </div>
            </div></ScrollArea
          >
        </div>
        <section v-if="current" :key="current.id" class="workspace-main">
          <div class="workspace-top">
            <h2 class="workspace-title">{{ current.title }}</h2>
            <span class="status" :class="status(current)"
              ><i></i>{{ statusText(current) }}</span
            >
          </div>
          <p
            v-if="
              current.description &&
              current.description.length <= 90 &&
              !current.description.includes('\n')
            "
            class="round-description"
          >
            {{ current.description }}
          </p>
          <details v-else-if="current.description" class="round-description">
            <summary>投票说明</summary>
            <p>{{ current.description }}</p>
          </details>
          <div class="workspace-facts">
            <span
              v-if="archive && current.archivedAt"
              :title="fmt(current.archivedAt)"
              ><Icon name="archive" :size="15" />{{
                roundDate(current)
              }}
              归档</span
            >
            <span
              v-else
              :title="
                current.archived
                  ? undefined
                  : fmt(current.closedAt || current.endAt)
              "
              ><Icon name="clock" :size="15" />{{ deadline(current) }}</span
            >
            <span
              ><Icon name="checklist" :size="15" />每人限选
              {{ current.maxVotesPerUser }} 项</span
            >
            <span v-if="current.weightRules?.length"
              ><Icon name="chart" :size="15" />{{
                current.weightRules.length
              }}
              条加权规则</span
            >
            <span v-if="current.allowProposals && isOpen(current)"
              ><Icon name="edit" :size="15" />开放提案</span
            >
          </div>
          <nav class="workspace-tabs" aria-label="管理内容">
            <button
              v-for="(label, key) in {
                results: '投票结果',
                records: '参与记录',
                settings: '设置与规则',
              }"
              :key="key"
              :class="{
                active:
                  tab === key || (key === 'records' && tab === 'proposals'),
              }"
              :aria-pressed="
                tab === key || (key === 'records' && tab === 'proposals')
              "
              :disabled="busy"
              @click="chooseTab(key)"
            >
              {{ label
              }}<span v-if="key === 'records'">{{ countVotes(current) }}</span
              ><i
                v-if="key === 'settings' && dirty"
                class="unsaved-dot"
                aria-label="有未保存修改"
              ></i>
            </button>
          </nav>
          <Results
            v-if="tab === 'results'"
            :round="current"
            :votes="countVotes(current)"
          />
          <div
            v-else-if="tab === 'records' || tab === 'proposals'"
            class="workspace-records"
          >
            <div class="record-view-switch" aria-label="记录类型">
              <button
                :class="{ active: tab === 'records' }"
                :aria-pressed="tab === 'records'"
                @click="chooseTab('records')"
              >
                选票明细
              </button>
              <button
                :class="{ active: tab === 'proposals' }"
                :aria-pressed="tab === 'proposals'"
                @click="chooseTab('proposals')"
              >
                玩家提案
              </button>
            </div>
            <div class="records-top">
              <div>
                <h3>{{ tab === "records" ? "参与记录" : "玩家提案" }}</h3>
                <p>匿名仅对玩家隐藏，管理员仍能查看身份。</p>
              </div>
              <label v-if="tab === 'records'" class="search"
                ><Icon name="search" :size="15" /><input
                  v-model="recordQuery"
                  placeholder="搜索玩家、QQ 或选项"
                  aria-label="搜索参与记录"
              /></label>
            </div>
            <p v-if="detailLoading" class="small-empty" role="status">
              正在加载明细…
            </p>
            <p v-else-if="detailError" class="form-error" role="alert">
              {{ detailError }}
              <button class="text-button" @click="loadDetail">重试</button>
            </p>
            <template v-else-if="tab === 'records'"
              ><div class="voter-list">
                <div v-for="v in recordRows" :key="v.key" class="voter-row">
                  <span class="avatar">{{ voterName(v).slice(0, 1) }}</span>
                  <div class="voter-identity">
                    <strong>{{ voterName(v) }}</strong
                    ><small>{{ voterQq(v) }}</small>
                  </div>
                  <div class="voter-option">
                    {{ v.option }}<small>{{ fmt(v.at) }}</small>
                  </div>
                  <b class="voter-weight">{{ v.weight }}<small>分</small></b>
                </div>
              </div>
              <p v-if="!recordRows.length" class="small-empty">
                {{ recordQuery ? "没有匹配的参与记录" : "尚无参与记录" }}
              </p>
              <p v-else class="record-count">
                共 {{ recordRows.length }} 条选票记录
              </p></template
            ><template v-else
              ><article
                v-for="o in proposals"
                :key="o.id"
                class="proposal-card"
              >
                <span class="proposal-avatar"
                  ><Icon name="file" :size="17"
                /></span>
                <div>
                  <h4>{{ o.text }}</h4>
                  <p>
                    {{ proposerText(o)
                    }}<span v-if="o.proposerQq"> · QQ {{ o.proposerQq }}</span>
                  </p>
                  <small>{{ o.anonymous ? "对玩家匿名" : "公开提案" }}</small>
                </div>
                <strong
                  >{{ o.votes }}<small>票支持 · {{ o.score }} 分</small></strong
                >
              </article>
              <p v-if="!proposals.length" class="small-empty">
                {{
                  current.allowProposals
                    ? "还没有玩家提案"
                    : "本轮未开启玩家提案"
                }}
              </p></template
            >
          </div>
          <div v-else class="inline-editor">
            <p class="lock-note">
              {{
                current.status !== "open"
                  ? "本轮已结束，参与规则与选项已锁定，仅能修改主题、说明和截止时间。"
                  : "规则修改只影响后续新票；已有选项通过下方独立管理，删除会同时删除对应选票。"
              }}
            </p>
            <form @submit.prevent="saveSettings">
              <Fields
                :model="settings"
                :locked="current.status !== 'open'"
                :busy="busy"
              />
              <p v-if="editError" class="form-error" role="alert">
                {{ editError }}
              </p>
              <div class="save-row">
                <span>{{ dirty ? "有未保存的修改" : "当前设置已保存" }}</span
                ><button
                  class="button primary"
                  :disabled="busy || !dirty"
                  type="submit"
                >
                  <Icon name="check" :size="16" />
                  {{ busy ? "保存中…" : "保存设置" }}
                </button>
              </div>
            </form>
            <section class="options-manager">
              <div class="result-section-title">
                <h3>
                  管理已有选项 <span>{{ current.options.length }} / 100</span>
                </h3>
                <span>操作即时保存</span>
              </div>
              <div
                v-for="o in current.options"
                :key="o.id"
                class="managed-option"
              >
                <span
                  >{{ o.text
                  }}<small
                    >{{ o.votes }} 票 · {{ o.score }} 分<span
                      v-if="o.type === 'custom'"
                    >
                      · 玩家提案</span
                    ></small
                  ></span
                ><button
                  class="icon-button danger-text"
                  :aria-label="'删除选项 ' + o.text"
                  :disabled="
                    busy ||
                    current.status !== 'open' ||
                    current.options.length <= 1
                  "
                  :title="
                    current.options.length <= 1
                      ? '至少保留一个选项'
                      : '删除选项及其选票'
                  "
                  @click="confirmOperation('removeOption', o)"
                >
                  <Icon name="trash" :size="16" />
                </button>
              </div>
              <form
                v-if="current.status === 'open'"
                class="add-option-bar"
                @submit.prevent="addOption"
              >
                <input
                  v-model="newOption"
                  maxlength="50"
                  placeholder="添加新选项，最多 50 字"
                  aria-label="新选项内容"
                  :disabled="busy || current.options.length >= 100"
                /><button
                  class="button secondary"
                  :disabled="
                    busy || !newOption.trim() || current.options.length >= 100
                  "
                  type="submit"
                >
                  <Icon name="plus" :size="15" /> 添加
                </button>
              </form>
              <p v-if="optionError" class="form-error" role="alert">
                {{ optionError }}
              </p>
            </section>
          </div>
          <footer class="workspace-footer">
            <button
              class="refresh-note"
              aria-label="刷新投票"
              :disabled="loading || busy"
              @click="loadRounds()"
            >
              <Icon name="reset" :size="15" />
              <span>{{
                dirty
                  ? "设置草稿待保存"
                  : loading
                    ? "更新中…"
                    : "每 15 秒自动更新"
              }}</span>
            </button>
            <div>
              <button
                v-if="isOpen(current)"
                class="button secondary compact-button"
                :disabled="busy"
                @click="confirmOperation('close')"
              >
                <Icon name="stop" :size="15" /> 结束投票</button
              ><button
                class="button secondary compact-button"
                :disabled="busy"
                @click="
                  confirmOperation(current.archived ? 'unarchive' : 'archive')
                "
              >
                <Icon name="archive" :size="15" />
                {{ current.archived ? "取消归档" : "归档" }}</button
              ><button
                class="icon-button danger-text"
                aria-label="删除当前投票"
                title="删除当前投票"
                :disabled="busy"
                @click="confirmOperation('delete')"
              >
                <Icon name="trash" :size="16" />
              </button>
            </div>
          </footer>
        </section>
        <section v-else class="workspace-main workspace-empty">
          <Icon
            :name="query ? 'search' : archive ? 'archive' : 'ballot'"
            :size="38"
          />
          <h2>
            {{
              loading
                ? "正在加载投票"
                : error
                  ? "无法加载投票"
                  : query
                    ? "没有匹配的投票"
                    : archive
                      ? "还没有归档投票"
                      : "还没有未归档投票"
            }}
          </h2>
          <template v-if="!loading && !error">
            <button v-if="query" class="button secondary" @click="query = ''">
              清除搜索
            </button>
            <RouterLink
              v-else-if="archive"
              class="button secondary"
              to="/b/vote"
              >返回未归档投票</RouterLink
            >
            <p v-else>点击「新建投票」发起新一轮投票。</p>
          </template>
        </section>
      </div>
    </main>
    <Drawer :open="renderingOpen" title="投票图片样式" @close="closeRendering"
      ><Rendering
        v-if="renderingOpen"
        ref="renderingRef"
        :round-id="current?.id"
    /></Drawer>
    <Drawer
      :open="createOpen"
      title="新建投票"
      :close-on-backdrop="!busy"
      @close="closeCreate"
      ><div class="vote-dialog">
        <form @submit.prevent="createRound">
          <Fields :model="form" create :busy="busy" />
          <p v-if="createError" class="form-error" role="alert">
            {{ createError }}
          </p>
          <footer class="dialog-actions">
            <button
              class="button secondary"
              :disabled="busy"
              type="button"
              @click="closeCreate"
            >
              取消</button
            ><button class="button primary" :disabled="busy" type="submit">
              <Icon name="plus" :size="16" />
              {{ busy ? "发布中…" : "发布投票" }}
            </button>
          </footer>
        </form>
      </div></Drawer
    >
    <UiModal
      v-if="confirmation"
      :title="confirmation.title"
      :close-on-backdrop="!busy"
      @close="!busy && (confirmation = null)"
      ><div class="vote-dialog confirmation">
        <p class="confirmation-round">{{ confirmation.roundTitle }}</p>
        <p>{{ confirmation.text }}</p>
        <p v-if="actionError" class="form-error" role="alert">
          {{ actionError }}
        </p>
        <footer class="dialog-actions">
          <button
            class="button secondary"
            :disabled="busy"
            @click="confirmation = null"
          >
            取消</button
          ><button
            class="button"
            :class="confirmation.danger ? 'danger' : 'primary'"
            :disabled="busy"
            @click="runOperation"
          >
            {{ busy ? "处理中…" : confirmation.button }}
          </button>
        </footer>
      </div></UiModal
    >
    <Transition name="vote-toast"
      ><div v-if="toast" class="toast-message" role="status">
        <Icon name="check" :size="16" /> {{ toast }}
      </div></Transition
    >
  </div>
</template>

<style src="./manage.css"></style>
<style src="./manage-theme.css"></style>
<style src="./manage-motion.css"></style>

<style src="./manage-compact.css"></style>
