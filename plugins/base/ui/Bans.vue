<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import { computed, inject, ref, watch, onUnmounted, nextTick } from "vue";
import { routeLocationKey, routerKey } from "vue-router";
import { groupBans, parseIdentifier } from "../../../shared/ban-groups.js";
import BanMembers from "./BanMembers.vue";
import BanDurationDialog from "./BanDurationDialog.vue";
import {
  useHost,
  useResource,
  rows,
  UiResource,
  UiPager,
  UiModal,
} from "@tsweb/client";

const props = defineProps({ embedded: Boolean, initialTicket: [Number, String] });
const route = inject(routeLocationKey, null);
const router = inject(routerKey, null);
const routeView = () => (route?.query.tab === "entries" ? "entries" : "bans");
const view = ref(props.embedded ? "bans" : routeView());
watch(
  () => route?.query.tab,
  () => {
    if (!props.embedded) view.value = routeView();
  },
);
function selectView(next) {
  view.value = next;
  if (!props.embedded && router)
    router.push({ path: "/s/bans", query: { ...route.query, tab: next } });
}
const expandedEntry = ref(null);
const host = useHost();
const emit = defineEmits(["changed", "open-player", "close"]);
const { data, loading, error, refresh } = useResource(
  (signal) =>
    host.state.serverId
      ? host.api("/api/base/bans/list", { signal })
      : Promise.resolve({ bans: [] }),
  { server: true },
);
const bans = computed(() => groupBans(rows(data.value, "bans", "rows")));
const statusFilter = ref("");
const statusOf = row => row.releasedBy ? "released" : row.expired ? "expired" : "active";
const search = ref("");
const page = ref(1);
const typeOptions = [
  { value: "", label: "所有标识" },
  { value: "账户", label: "账户封禁" },
  { value: "IP", label: "IP 封禁" },
  { value: "UUID", label: "UUID 封禁" },
];
const statusOptions = [
  { value: "", label: "全部状态" },
  { value: "active", label: "生效中" },
  { value: "released", label: "已解封" },
  { value: "expired", label: "已过期" },
];
const pageSizes = [10, 20, 50, 100].map(value => ({ value, label: String(value) }));
const pageSize = ref(10);
const selected = ref(new Set());
const pending = ref(false);
const actionError = ref("");
const resultMessage = ref("");
const progress = ref(0);
const operationTotal = ref(0);
const confirmDraft = ref(null);
const durationDraft = ref(null);
const canAdjust = computed(() => host.canAction?.("base.post.base.bans.duration") === true);
const typeFilter = ref("");
const detailTicket = ref(null),
  detailOpen = ref(false),
  detailPanel = ref(null);
const entryData = ref(null),
  entryLoading = ref(false),
  entryError = ref(""),
  entryPage = ref(1);
let entryGeneration = 0,
  entryController,
  entryOrigin;
let generation = 0;

const filtered = computed(() => {
  const query = search.value.trim().toLowerCase();
  return bans.value.flatMap((group) => {
    if (statusFilter.value && statusOf(group) !== statusFilter.value) return [];
    // A filter must never expand an unban to hidden tickets.
    const matches = group.members.filter((row) =>
      (!typeFilter.value || row.target.type === typeFilter.value) &&
      (!query ||
        [row.identifier, row.reason, row.operator, row.releasedBy, "#" + row.ticket].some((value) =>
          String(value ?? "")
            .toLowerCase()
            .includes(query),
        )),
    );
    if (!matches.length) return [];
    return [{ ...group, matches, tickets: group.expired ? [] : matches.map(row => row.ticket),
      narrowed: matches.length !== group.members.length }];
  });
});
const pageCount = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / pageSize.value)),
);
const listScroll = ref(null);
watch(
  [page, pageSize, search, typeFilter, statusFilter, () => host.state.serverId],
  () => {
    if (listScroll.value) listScroll.value.scrollTop = 0;
  },
);
const pageRows = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value),
);
const pageTickets = computed(() => pageRows.value.flatMap(row => row.tickets));
const isSelected = ticket => selected.value.has(ticket);
const allSelected = computed(
  () =>
    pageTickets.value.length > 0 &&
    pageTickets.value.every(isSelected),
);
const partiallySelected = computed(
  () =>
    !allSelected.value &&
    pageTickets.value.some(isSelected),
);
watch([statusFilter, search, pageSize, typeFilter], () => {
  page.value = 1;
});
watch(filtered, (list) => {
  page.value = Math.min(page.value, pageCount.value);
  const visible = new Set(list.flatMap((row) => row.tickets));
  selected.value = new Set(
    [...selected.value].filter((ticket) => visible.has(ticket)),
  );
});
watch(
  () => host.state.serverId,
  () => {
    generation++;
    pending.value = false;
    selected.value = new Set();
    page.value = 1;
    actionError.value = "";
    resultMessage.value = "";
    confirmDraft.value = null;
    durationDraft.value = null;
    detailTicket.value = null;
    detailOpen.value = false;
  },
  { flush: "sync" },
);
onUnmounted(() => {
  generation++;
  entryGeneration++;
  entryController?.abort();
});

const activeCount = computed(
  () => bans.value.filter((row) => !row.expired).length,
);
const permanentCount = computed(
  () => bans.value.filter((row) => !row.expired && row.permanent).length,
);
const detail = computed(() =>
  filtered.value.find((row) => row.ticket === detailTicket.value),
);
const target = computed(() => detail.value?.target);
const accountHref = computed(() =>
  target.value?.type === "账户" && target.value.value && host.canFeature("base:player-detail")
    ? "#/s/players/" + encodeURIComponent(target.value.value)
    : null,
);
if (props.embedded && props.initialTicket != null) {
  watch(data, () => {
    const row = filtered.value.find(group =>
      group.members.some(member => member.ticket === props.initialTicket));
    if (row) openDetails(row);
  }, { once: true });
}
const entries = computed(() => rows(entryData.value, "entries"));
const entryTotal = computed(() => Number(entryData.value?.total) || 0);
const canReadEntries = computed(
  () => host.canAction?.("base.get.base.bans.entries") !== false,
);
const canUnban = computed(
  () => host.canAction?.("base.get.base.players.unban") !== false,
);
const initials = (value) =>
  Array.from(value || "?")
    .slice(0, 2)
    .join("");
const shortDate = (ms) =>
  ms == null ? "时间未知" : new Date(ms).toLocaleDateString("zh-CN");
const statusText = (row) =>
  row.releasedBy ? "已解封" : row.expired ? "已过期" : row.permanent ? "永久封禁" : "临时封禁";
watch(filtered, (list) => {
  if (!list.some((row) => row.ticket === detailTicket.value)) {
    detailTicket.value = null;
    detailOpen.value = false;
  }
});
watch(
  [() => host.state.serverId, view],
  () => {
    entryData.value = null;
    expandedEntry.value = null;
    if (entryPage.value !== 1) entryPage.value = 1;
    else fetchEntries();
  },
  { flush: "sync", immediate: true },
);
watch(entryPage, () => {
  expandedEntry.value = null;
  fetchEntries();
});
watch(canReadEntries, fetchEntries);
async function fetchEntries() {
  const current = ++entryGeneration;
  entryController?.abort();
  entryData.value = null;
  entryError.value = "";
  entryLoading.value = false;
  if (view.value !== "entries" || !host.state.serverId || !canReadEntries.value)
    return;
  entryController = new AbortController();
  entryLoading.value = true;
  try {
    const query = new URLSearchParams({
      scope: "all",
      page: String(entryPage.value),
      pageSize: "10",
      afterBan: "true",
    });
    const response = await host.api("/api/base/bans/entries?" + query, {
      signal: entryController.signal,
    });
    if (current === entryGeneration) {
      if (
        !Array.isArray(response?.entries) ||
        response.scope !== "all" ||
        response.afterBan !== true
      )
        throw new Error("进入记录接口未返回有效数据，请检查游戏端 Base 版本。");
      entryData.value = response;
    }
  } catch (err) {
    if (current === entryGeneration && err.name !== "AbortError")
      entryError.value = err.message;
  } finally {
    if (current === entryGeneration) entryLoading.value = false;
  }
}
async function refreshAll() {
  await Promise.all([refresh(), fetchEntries()]);
}
async function openDetails(row, event) {
  if (detailOpen.value && detailTicket.value === row.ticket) return closeDetails();
  const origin = event?.currentTarget;
  entryOrigin = origin?.querySelector(".entry-button") || origin || document.activeElement;
  detailTicket.value = row.ticket;
  detailOpen.value = true;
  await nextTick();
  if (detailPanel.value) {
    detailPanel.value.querySelector(".inspector-scroll").scrollTop = 0;
    detailPanel.value.focus({ preventScroll: true });
  }
}
async function closeDetails() {
  if (props.embedded && props.initialTicket != null) {
    emit("close");
    return;
  }
  detailOpen.value = false;
  detailTicket.value = null;
  await nextTick();
  if (entryOrigin?.isConnected) entryOrigin.focus({ preventScroll: true });
}

function toggleTickets(tickets) {
  const next = new Set(selected.value);
  const remove = tickets.every(isSelected);
  for (const ticket of tickets) {
    if (remove) next.delete(ticket);
    else next.add(ticket);
  }
  selected.value = next;
}
function requestGroupUnban(row) {
  requestUnban(row.tickets, row.narrowed ? "解除匹配标识" : row.summary ? "整组解封" : "解除封禁");
}
function requestUnban(tickets, title) {
  if (pending.value || !tickets.length || !canUnban.value) return;
  const requested = new Set(tickets);
  const members = filtered.value.flatMap(group => group.matches)
    .filter(member => !member.expired && requested.has(member.ticket));
  if (members.length !== tickets.length) return;
  confirmDraft.value = { tickets, title, members };
}
async function unban(tickets) {
  const current = ++generation;
  const serverId = host.state.serverId;
  pending.value = true;
  actionError.value = "";
  resultMessage.value = "";
  progress.value = 0;
  operationTotal.value = tickets.length;
  const failures = [];
  const warnings = new Set();
  let successes = 0;
  try {
    for (const ticket of tickets) {
      if (current !== generation || serverId !== host.state.serverId) return;
      try {
        const result = await host.api(
          "/api/base/players/unban?ticket=" +
            encodeURIComponent(ticket) +
            "&fullDelete=false",
        );
        if (current !== generation) return;
        if (result?.warning) warnings.add(result.warning);
        successes++;
        const next = new Set(selected.value);
        next.delete(ticket);
        selected.value = next;
      } catch (err) {
        if (current !== generation) return;
        failures.push("#" + ticket + "：" + err.message);
      }
      progress.value++;
    }
    resultMessage.value =
      "解封完成：成功 " + successes + " 条，失败 " + failures.length + " 条";
    actionError.value = [...warnings, ...failures].join("；");
    if (successes) emit("changed");
    await refreshAll();
  } finally {
    if (current === generation) pending.value = false;
  }
}
function cancelUnban() {
  if (!pending.value) confirmDraft.value = null;
}
function confirmUnban() {
  const draft = confirmDraft.value;
  confirmDraft.value = null;
  if (draft) unban(draft.tickets);
}
async function durationSaved(tickets, created) {
  const current = generation;
  durationDraft.value = null;
  const changed = new Set(tickets);
  selected.value = new Set([...selected.value].filter(t => !changed.has(t)));
  actionError.value = "";
  resultMessage.value = created ? "已重新封禁 " + tickets.length + " 条标识" : "已调整 " + tickets.length + " 条标识的封禁时长";
  emit("changed");
  await refreshAll();
  if (current !== generation) return;
  const updated = filtered.value.find(group => group.members.some(m => changed.has(m.ticket)));
  if (updated && detailOpen.value) {
    detailTicket.value = updated.ticket;
    page.value = Math.floor(filtered.value.indexOf(updated) / pageSize.value) + 1;
  } else if (created && detailOpen.value) closeDetails();
}
const formatDate = (ms) =>
  ms == null ? "时间未知" : new Date(ms).toLocaleString("zh-CN");
function displayTarget({ type, value }) {
  return type === "UUID" && value.length > 24
    ? value.slice(0, 8) + "…" + value.slice(-6)
    : value;
}
const openAccount = (username, event) => {
  if (
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  if (!username) return;
  if (props.embedded) event.preventDefault();
  emit("open-player", username);
};
</script>

<template>
  <section
    class="ban-list"
    :class="{ 'is-embedded': embedded, 'has-detail': detailOpen && detail }"
    aria-label="封禁记录管理"
  >
    <div class="ban-overview-bar">
      <header v-if="!embedded" class="ban-heading">
        <div>
          <div class="ban-title-line">
            <span class="ban-title-icon"
              ><svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
              >
                <path
                  d="M12 3 4.5 6v5.5c0 4.4 3.2 7.8 7.5 9.5 4.3-1.7 7.5-5.1 7.5-9.5V6L12 3Z"
                />
                <path d="m9 12 2 2 4-4" /></svg
            ></span>
            <h1>封禁管理</h1>
          </div>
          <p>解封后保留历史。展开详情可查看解封人、时间及各标识的状态。</p>
        </div>
      </header>
      <div v-if="host.state.serverId" class="ban-stats" aria-label="封禁统计">
        <div class="stat-cell">
          <div>
            <span>封禁总数</span
            ><strong>{{ error ? "—" : bans.length }}<small>条</small></strong>
          </div>
        </div>
        <div class="stat-cell">
          <div>
            <span>生效中</span
            ><strong>{{ error ? "—" : activeCount }}<small>条</small></strong>
          </div>
        </div>
        <div class="stat-cell">
          <div>
            <span>永久封禁</span
            ><strong
              >{{ error ? "—" : permanentCount }}<small>条</small></strong
            >
          </div>
        </div>
        <div class="stat-cell">
          <div>
            <span>已解封 / 已过期</span
            ><strong
              >{{ error ? "—" : bans.length - activeCount
              }}<small>条</small></strong
            >
          </div>
        </div>
      </div>
      <button
        v-if="!embedded"
        class="refresh-button"
        :disabled="loading || pending"
        @click="refreshAll"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
        >
          <path d="M20 7v5h-5M4 17v-5h5" />
          <path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1" /></svg
        >刷新记录
      </button>
    </div>
    <p v-if="!host.state.serverId" class="entry-message">
      请选择服务器后查看封禁记录。
    </p>
    <div
      v-if="host.state.serverId"
      class="ban-content"
      :class="{ 'showing-bans': view === 'bans' }"
    >
      <div class="ban-content-head">
        <div
          v-if="host.state.serverId"
          class="ban-view-tabs"
          role="tablist"
          aria-label="封禁管理视图"
        >
          <button
            role="tab"
            :aria-selected="view === 'bans'"
            :class="{ current: view === 'bans' }"
            @click="selectView('bans')"
          >
            封禁名单
          </button>
          <button
            role="tab"
            :aria-selected="view === 'entries'"
            :class="{ current: view === 'entries' }"
            @click="selectView('entries')"
          >
            封禁后进入记录
          </button>
        </div>
        <div v-if="view === 'entries'" class="workspace-context">
          <span v-if="entryData" class="entry-total"
            >{{ entryTotal }} 次连接</span
          ><span class="post-ban-badge">仅封禁后</span>
          <details class="entry-help">
            <summary>
              <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
              >
                <circle cx="10" cy="10" r="7.5" />
                <path d="M10 9v5m0-8v1" /></svg
              >记录规则
            </summary>
            <p>
              仅显示封禁生效期间发起的连接，解封或到期后的新连接不计入。同次连接合并为一条。按账户、IP 或 UUID
              关联封禁，共享 IP 可能对应不同玩家；尝试进入不代表成功入服。
              <span v-if="entryData"
                >原始事件最多保留
                {{ entryData.retentionLimit || 10000 }}
                条，采集前的历史无法补回。</span
              >
            </p>
          </details>
        </div>
      </div>
      <section
        v-if="host.state.serverId && view === 'entries'"
        class="combined-entries ban-main"
        aria-label="所有玩家的封禁后进入记录"
      >
        <p v-if="!canReadEntries" class="entry-message">
          没有查看进入记录的权限。
        </p>
        <div v-else-if="entryLoading" class="entry-message" role="status">
          正在读取封禁后进入记录…
        </div>
        <div v-else-if="entryError" class="entry-error" role="alert">
          <p>{{ entryError }}</p>
          <button @click="fetchEntries">重试</button>
        </div>
        <template v-else-if="entryData">
          <p v-if="entryData.storageWarning" class="entry-error" role="alert">
            {{ entryData.storageWarning }}
          </p>
          <div v-if="!entries.length" class="entry-message">
            <strong>暂无封禁后的进入记录</strong>
            <p>
              采集启用前的历史无法补回；在观察事件前被拦截的连接也可能未被记录。
            </p>
          </div>
          <div v-else class="combined-entry-scroll">
            <div class="entry-table-header" aria-hidden="true">
              <span>玩家 / 来源</span><span>连接时间</span><span>关联封禁</span
              ><span>连接状态</span><span></span>
            </div>
            <div class="combined-entry-list">
              <article
                v-for="entry in entries"
                :key="entry.id"
                class="combined-entry"
                :class="{ expanded: expandedEntry === entry.id }"
              >
                <div class="entry-row">
                  <div class="combined-player">
                    <span class="target-avatar">{{
                      initials(entry.player || entry.account)
                    }}</span>
                    <div>
                      <strong>{{
                        entry.player || entry.account || "未取得角色名"
                      }}</strong
                      ><small
                        ><code>{{ entry.ip || "未知 IP" }}</code
                        ><span v-if="entry.account">
                          · {{ entry.account }}</span
                        ></small
                      >
                    </div>
                  </div>
                  <div class="combined-time">
                    <span class="entry-column-label">连接时间</span
                    ><time :datetime="new Date(entry.time).toISOString()">{{
                      formatDate(entry.time)
                    }}</time>
                  </div>
                  <div class="entry-ban-summary">
                    <span
                      v-for="ban in entry.matchedBans"
                      :key="ban.ticket"
                      class="entry-ban-ticket"
                      :title="ban.identifier"
                      >#{{ ban.ticket }}</span
                    ><small>{{
                      entry.matchedBans?.length > 1
                        ? "关联 " + entry.matchedBans.length + " 条封禁"
                        : parseIdentifier(entry.matchedBans?.[0]?.identifier)
                            .type + " 封禁"
                    }}</small>
                  </div>
                  <div class="combined-status">
                    <strong
                      class="entry-state"
                      :class="'state-' + entry.outcome"
                      ><i></i
                      >{{
                        entry.outcome === "blocked"
                          ? "已拦截"
                          : entry.outcome === "entered"
                            ? "已进入世界"
                            : entry.outcome === "authenticated"
                              ? "已验证账户"
                              : "尝试进入"
                      }}</strong
                    >
                  </div>
                  <button
                    class="entry-expand"
                    :aria-expanded="expandedEntry === entry.id"
                    :aria-label="
                      (expandedEntry === entry.id ? '收起 ' : '展开 ') +
                      (entry.player || entry.account || '玩家') +
                      ' 的连接详情'
                    "
                    @click="
                      expandedEntry =
                        expandedEntry === entry.id ? null : entry.id
                    "
                  >
                    <svg
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.5"
                    >
                      <path d="m7 4 6 6-6 6" />
                    </svg>
                  </button>
                </div>
                <div v-show="expandedEntry === entry.id" class="entry-evidence">
                  <div class="entry-evidence-identity">
                    <span>连接信息</span>
                    <p>
                      账户 <strong>{{ entry.account || "未验证" }}</strong>
                    </p>
                    <p>
                      来源 <code>{{ entry.ip || "未知 IP" }}</code>
                    </p>
                    <small>{{
                      entry.outcome === "blocked"
                        ? "已拦截，本次连接命中封禁规则。"
                        : entry.outcome === "connected"
                          ? "仅观察到连接建立，不代表成功入服。"
                          : entry.outcome === "entered"
                            ? "已收到进入世界事件。"
                            : "已通过游戏端账户验证。"
                    }}</small>
                  </div>
                  <div class="combined-match">
                    <span>关联封禁</span>
                    <div
                      v-for="ban in entry.matchedBans"
                      :key="ban.ticket"
                      class="matched-ban"
                    >
                      <strong :title="ban.identifier">{{
                        ban.identifier
                      }}</strong
                      ><small
                        >#{{ ban.ticket }} ·
                        {{ formatDate(ban.startMs) }} 起</small
                      >
                    </div>
                  </div>
                </div>
              </article>
            </div>
          </div>
          <div class="ban-pagination">
            <span class="pagination-total"
              ><span class="fixed-scope-dot"></span> 仅封禁后 · 共
              {{ entryTotal }} 次连接</span
            ><UiPager v-model:page="entryPage" :total="entryTotal" :size="10" />
          </div>
        </template>
      </section>
      <div
        v-if="host.state.serverId && view === 'bans'"
        class="ban-workspace"
        :class="{ 'list-only': !detailOpen || !detail }"
      >
        <div class="ban-main">
          <div class="ban-toolbar">
            <input
              v-model="search"
              class="ban-search"
              type="search"
              aria-label="搜索封禁记录"
              placeholder="搜索玩家、IP、UUID、原因、票号或操作人…"
              :disabled="pending"
            />
            <svg
              class="search-icon"
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <circle cx="10.5" cy="10.5" r="7" />
              <path d="m16 16 5 5" />
            </svg>
            <UiSelect v-model="typeFilter" label="封禁标识类型" :options="typeOptions" :disabled="pending" />
            <UiSelect v-model="statusFilter" label="封禁状态" :options="statusOptions" :disabled="pending" />
            <button
              v-if="embedded"
              :disabled="loading || pending"
              @click="refreshAll"
            >
              刷新
            </button>
          </div>
          <div v-show="selected.size || pending" class="ban-selection">
            <span>已选 {{ selected.size }} 条标识</span
            ><template v-if="canUnban"
              ><button
                class="batch-unban"
                :disabled="!selected.size || pending || loading || !!error"
                @click="
                  requestUnban(
                    [...selected],
                    '批量解封',
                  )
                "
              >
                批量解封</button
              ><button
                :disabled="!selected.size || pending"
                @click="selected = new Set()"
              >
                清空选择
              </button></template
            ><span v-if="pending" role="status"
              >正在解封 {{ progress }} / {{ operationTotal }}</span
            >
          </div>
          <p v-if="actionError" role="alert" class="ui-error">
            {{ actionError }}
          </p>
          <p v-if="resultMessage" role="status" class="ban-summary">
            {{ resultMessage }}
          </p>
          <UiResource :loading="loading" :error="error" @retry="refresh">
            <template v-if="!error">
              <div ref="listScroll" class="ban-table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th class="select-col">
                        <label>
                          <input
                            type="checkbox"
                            aria-label="选择当前页全部封禁"
                            :checked="allSelected"
                            :indeterminate="partiallySelected"
                            :disabled="pending || !pageTickets.length"
                          @change="toggleTickets(pageTickets)"
                          />
                          <span>选择本页</span>
                        </label>
                      </th>
                      <th class="target-col">玩家 / 封禁标识</th>
                      <th>封禁原因</th>
                      <th class="time-col">状态 / 时间</th>
                      <th class="actions-col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="row in pageRows"
                      :key="row.ticket"
                      @click="openDetails(row, $event)"
                      :class="{
                        'is-selected': row.tickets.some(isSelected),
                        'detail-selected':
                          detailOpen && detailTicket === row.ticket,
                      }"
                    >
                      <td @click.stop>
                        <input
                          type="checkbox"
                          :aria-label="'选择封禁 #' + row.ticket + (row.summary ? ' 的 ' + row.tickets.length + ' 条标识' : '')"
                          :checked="!!row.tickets.length && row.tickets.every(isSelected)"
                          :indeterminate="row.tickets.some(isSelected) && !row.tickets.every(isSelected)"
                          :disabled="pending || !row.tickets.length"
                          @change="toggleTickets(row.tickets)"
                        />
                      </td>
                      <td class="ban-identifier">
                        <div class="target-line">
                          <span
                            class="target-avatar"
                            :class="'avatar-' + row.target.type.toLowerCase()"
                            aria-hidden="true"
                          >
                            <svg
                              v-if="row.target.type === 'IP'"
                              viewBox="0 0 24 24"
                            >
                              <circle cx="12" cy="12" r="9" />
                              <ellipse cx="12" cy="12" rx="4" ry="9" />
                              <path d="M3 12h18" />
                            </svg>
                            <svg
                              v-else-if="row.target.type === 'UUID'"
                              viewBox="0 0 24 24"
                            >
                              <path
                                d="M5 5a10 10 0 0 1 14 0M3 13v-1a9 9 0 0 1 18 0v2M5 18c2-3 2-4 2-6a5 5 0 0 1 10 0q0 5 2 6M9 21q3-4 3-9m2 5q0 2 2 4"
                              />
                            </svg>
                            <template v-else>{{
                              initials(row.target.value)
                            }}</template>
                          </span>
                          <div class="target-copy">
                            <strong
                              :class="{
                                'target-uuid': row.target.type === 'UUID',
                              }"
                              :title="row.target.value"
                              >{{ displayTarget(row.target) }}</strong
                            >
                            <div class="target-meta">
                              <button v-if="row.summary" type="button" class="ban-group-summary"
                                :aria-label="'查看 ' + row.target.value + ' 的 ' + row.members.length + ' 条封禁标识'"
                                :aria-expanded="detailOpen && detailTicket === row.ticket"
                                @click.stop="openDetails(row, $event)">
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                  <path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5" />
                                </svg>
                                {{ row.summary }}
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                              </button>
                              <template v-else>
                                <span class="ban-type">{{ row.target.type }}</span>
                                <span class="ticket">#{{ row.ticket }}</span>
                              </template>
                            </div>
                            <small v-if="row.narrowed" class="ban-match">
                              {{ row.matches.length === 1 ? row.matches[0].identifier + ' #' + row.matches[0].ticket : '匹配 ' + row.matches.length + ' 条标识' }}
                            </small>
                          </div>
                        </div>
                      </td>
                      <td class="ban-reason">
                        <span :title="row.reason">{{
                          row.reason || "未填写原因"
                        }}</span
                        ><small :title="row.operator">{{
                          row.operator || "未知操作者"
                        }}</small>
                        <small v-if="row.releasedBy" :title="row.releasedBy">解封人 · {{ row.releasedBy }}</small>
                      </td>
                      <td class="ban-time">
                        <span
                          class="status-badge"
                          :class="
                            row.expired
                              ? statusOf(row)
                              : row.permanent
                                ? 'permanent'
                                : 'temporary'
                          "
                          ><i></i>{{ statusText(row) }}</span
                        ><small>{{
                          row.releasedBy ? shortDate(row.releasedAt) + " 解除" : row.permanent
                            ? shortDate(row.startMs) + " 起"
                            : shortDate(row.endMs) + " 到期"
                        }}</small>
                      </td>
                      <td class="row-actions" @click.stop>
                        <button
                          class="entry-button"
                          :aria-expanded="detailOpen && detailTicket === row.ticket"
                          :aria-label="(detailOpen && detailTicket === row.ticket ? '收起 ' : '查看 ') + row.target.value + ' 的封禁详情'"
                          @click="openDetails(row, $event)"
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M14 4v16M7 9h3M7 13h2"/></svg>
                          {{ detailOpen && detailTicket === row.ticket ? '收起' : '查看详情' }}</button
                        ><button
                          v-if="canUnban && !row.expired"
                          class="unban-link"
                          :disabled="pending"
                          @click="requestGroupUnban(row)"
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 7.8-1.3M12 14v3"/></svg>
                          {{ row.narrowed ? '解封匹配' : row.summary ? '整组解封' : '解封' }}
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <div v-if="!filtered.length" class="ban-empty">
                  <h3>
                    {{ bans.length ? "没有匹配的封禁记录" : "暂无封禁记录" }}
                  </h3>
                  <p>
                    {{
                      bans.length
                        ? "试试其他关键词，或调整上方筛选条件。"
                        : "当前服务器还没有可展示的封禁记录。"
                    }}
                  </p>
                </div>
              </div>
              <div class="ban-pagination">
                <span class="pagination-total"
                  >共 {{ filtered.length }} 条记录</span
                >
                <span class="page-size">
                  每页
                  <UiSelect v-model="pageSize" label="每页封禁条数" :options="pageSizes" :disabled="pending" />
                  条
                </span>
                <UiPager
                  v-model:page="page"
                  :total="filtered.length"
                  :size="pageSize"
                />
              </div>
            </template>
          </UiResource>
        </div>
        <section
          v-if="detailOpen && detail"
          ref="detailPanel"
          class="ban-inspector"
          aria-label="封禁详情"
          tabindex="-1"
          @keydown.esc.stop="closeDetails"
        >
          <div class="inspector-heading">
            <span>封禁详情</span>
            <button
              class="close-inspector"
              aria-label="关闭记录详情"
              @click="closeDetails"
            >
              ×
            </button>
          </div>
          <div class="inspector-scroll">
          <div class="inspector-identity">
            <span
              class="target-avatar large"
              :class="'avatar-' + target.type.toLowerCase()"
              >{{
                target.type === "账户"
                  ? initials(target.value)
                  : target.type === "IP"
                    ? "IP"
                    : "ID"
              }}</span
            >
            <div>
              <h2 :title="target.value">
                <a v-if="accountHref" :href="accountHref" class="ban-account-link"
                  :aria-label="'查看玩家 ' + target.value + ' 的详情'"
                  @click="openAccount(target.value, $event)">
                  {{ target.value }}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18 18 6M7 6h11v11"/></svg>
                </a>
                <template v-else>{{ displayTarget(target) }}</template>
              </h2>
              <p>{{ target.type }} · #{{ detail.ticket }}</p>
            </div>
            <span class="status-badge"
                  :class="
                    detail.expired
                      ? statusOf(detail)
                      : detail.permanent
                        ? 'permanent'
                        : 'temporary'
                  "
                  ><i></i>{{ statusText(detail) }}</span>
          </div>
          <div class="inspector-reason">
            <span>封禁原因</span>
            <p>{{ detail.reason || "未填写原因" }}</p>
          </div>
          <dl id="ban-info-panel" class="ban-info">
            <div v-if="!detail.summary" class="identifier-info">
              <dt>封禁标识</dt>
              <dd class="full-identifier">{{ detail.identifier }}</dd>
            </div>
            <div>
              <dt>封禁人</dt>
              <dd>{{ detail.operator || "未知" }}</dd>
            </div>
            <div>
              <dt>开始时间</dt>
              <dd>{{ formatDate(detail.startMs) }}</dd>
            </div>
            <div>
              <dt>{{ detail.releasedBy ? "原到期时间" : "到期时间" }}</dt>
              <dd v-if="detail.releasedBy">{{ detail.originalEndMs == null ? "永久" : formatDate(detail.originalEndMs) }}</dd>
              <dd v-else>{{ detail.permanent ? "永久 · 不自动解除" : formatDate(detail.endMs) }}</dd>
            </div>
            <template v-if="detail.releasedBy">
              <div><dt>解封人</dt><dd>{{ detail.releasedBy }}</dd></div>
              <div><dt>{{ detail.summary ? "最后解封时间" : "解封时间" }}</dt><dd>{{ formatDate(detail.releasedAt) }}</dd></div>
            </template>
          </dl>
          <BanMembers v-if="detail.summary" :key="detail.ticket" :members="detail.matches"
            :total="detail.members.length" :pending="pending" :can-unban="canUnban"
            :account-href="accountHref" @open-player="openAccount"
            @unban="member => requestUnban([member.ticket], '单独解封')" />
          </div>
          <div v-if="canAdjust || (canUnban && !detail.expired)" class="inspector-footer">
            <div class="inspector-actions">
              <button v-if="canAdjust" type="button" class="inspector-duration"
                :disabled="pending || loading" @click="durationDraft = detail">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
                {{ detail.expired ? '重新封禁' : '调整时长' }}
              </button>
              <button v-if="canUnban && !detail.expired" class="inspector-unban" :disabled="pending" @click="requestGroupUnban(detail)">
                {{ detail.summary ? (detail.narrowed ? '解封匹配' : '整组解封') + '（' + detail.matches.length + ' 条标识）' : '解除此条封禁' }}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  </section>
  <BanDurationDialog v-if="durationDraft && canAdjust" :group="durationDraft"
    @close="durationDraft = null" @saved="durationSaved" />
  <UiModal
    v-if="confirmDraft"
    :title="confirmDraft.title"
    @close="cancelUnban"
  >
    <div class="ban-confirm">
      <p>确认解除以下 <strong>{{ confirmDraft.tickets.length }}</strong> 条标识的封禁？</p>
      <ul aria-label="待解封标识">
        <li v-for="member in confirmDraft.members" :key="member.ticket">
          <span>{{ member.target.type }}</span>
          <strong>{{ member.target.value }}</strong>
          <small>#{{ member.ticket }}</small>
        </li>
      </ul>
      <p class="ban-confirm-note">仅解除上列标识。原封禁记录会保留，并记录解封账号和时间。</p>
    </div>
    <div class="ban-confirm-actions">
      <button type="button" @click="cancelUnban">取消</button
      ><button class="danger" type="button" @click="confirmUnban">
        确认解封
      </button>
    </div>
  </UiModal>
</template>
<style scoped src="./bans.css"></style>
