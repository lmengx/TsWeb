<script setup>
import { computed, ref, watch, onUnmounted, nextTick } from "vue";
import {
  useHost,
  useResource,
  useDirtyGuard,
  UiModal,
  UiResource,
  UiPager,
} from "@tsweb/client";
import {
  TASK_TEMPLATES,
  BOSS_NAMES,
  emptyTask,
  normalizeForm,
  conditionSummary,
  scheduleSummary,
  formError,
  statusLabel,
  cmdStatusLabel,
  fmtDur,
  warningText,
} from "./task-model.js";

const host = useHost();
const draft = ref(null),
  commandText = ref(""),
  playerText = ref("");
const nameInput = ref(null),
  inspectorElement = ref(null);
const message = ref(""),
  formMessage = ref(""),
  busy = ref(false),
  actionBusy = ref(false);
const search = ref(""),
  filter = ref("all"),
  page = ref(1);
const selectedId = ref(""),
  detail = ref(null),
  detailLoading = ref(false),
  detailError = ref("");
const inspectorTab = ref("details"),
  templatePicker = ref(false),
  selectedTemplate = ref(-1);
const confirmation = ref(null),
  logTask = ref(null),
  logData = ref(null),
  logPage = ref(1);
const logLoading = ref(false),
  logError = ref(""),
  logDetail = ref(null);
let contextVersion = 0,
  detailVersion = 0,
  logVersion = 0,
  originalDraft = "";
const { data, loading, error, refresh } = useResource(
  (signal) => host.api("/api/task-scheduler/tasks/list", { signal }),
  { server: true },
);
const tasks = computed(() => data.value?.tasks || []);
const enabledCount = computed(
  () => tasks.value.filter((t) => t.enabled).length,
);
const selected = computed(() =>
  tasks.value.find((t) => t.id === selectedId.value),
);
const selectedTask = computed(() =>
  detail.value?.id === selectedId.value ? detail.value : null,
);
const filtered = computed(() =>
  tasks.value.filter(
    (t) =>
      (!search.value.trim() ||
        t.name.toLowerCase().includes(search.value.trim().toLowerCase())) &&
      (filter.value === "all" ||
        (filter.value === "enabled" ? t.enabled : !t.enabled)),
  ),
);
const visible = computed(() =>
  filtered.value.slice((page.value - 1) * 9, page.value * 9),
);
const commandCount = computed(() => lines(commandText.value).length);
function snapshot() {
  return JSON.stringify([draft.value, commandText.value, playerText.value]);
}
const dirty = computed(() => !!draft.value && snapshot() !== originalDraft);
useDirtyGuard(() => dirty.value);
watch([search, filter], () => {
  page.value = 1;
});
watch(
  () => filtered.value.length,
  (n) => {
    page.value = Math.min(page.value, Math.max(1, Math.ceil(n / 9)));
  },
);
watch([tasks, () => !!draft.value], ([list, editing], [previousList]) => {
  if (list !== previousList && !list.some((t) => t.id === selectedId.value)) {
    selectedId.value = list[0]?.id || "";
    detail.value = null;
    inspectorTab.value = "details";
    closeLogs();
  }
  if (
    selectedId.value &&
    !editing &&
    (list !== previousList || !selectedTask.value)
  )
    loadDetail(selectedId.value);
});
function lines(value) {
  return value
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}
function openDraft(task) {
  draft.value = normalizeForm(JSON.parse(JSON.stringify(task)));
  updateCondition();
  commandText.value = draft.value.commands.join("\n");
  playerText.value = draft.value.condition.params.playerNames.join("，");
  formMessage.value = "";
  originalDraft = snapshot();
  inspectorTab.value = "details";
  nextTick(() => {
    nameInput.value?.focus({ preventScroll: true });
    revealInspector();
  });
}
function updateCondition() {
  if (draft.value?.condition.type === "always")
    draft.value.condition.not = false;
}
function revealInspector() {
  if (window.matchMedia?.("(max-width: 700px)").matches)
    inspectorElement.value?.scrollIntoView({ block: "start" });
}
function proceed(action) {
  if (busy.value || actionBusy.value) return;
  if (dirty.value) confirmation.value = { type: "leave", action };
  else action();
}
function create() {
  proceed(() => {
    draft.value = null;
    selectedTemplate.value = -1;
    templatePicker.value = true;
  });
}
function beginCreate() {
  openDraft(
    selectedTemplate.value < 0
      ? emptyTask()
      : { ...emptyTask(), ...TASK_TEMPLATES[selectedTemplate.value].build() },
  );
  templatePicker.value = false;
}
function closeDraft() {
  proceed(() => {
    draft.value = null;
    formMessage.value = "";
  });
}
function selectTask(task) {
  if (task.id === selectedId.value && !draft.value) return;
  proceed(() => {
    draft.value = null;
    detail.value = null;
    selectedId.value = task.id;
    inspectorTab.value = "details";
    closeLogs();
    loadDetail(task.id);
    nextTick(revealInspector);
  });
}
async function loadDetail(id) {
  const version = ++detailVersion,
    context = contextVersion;
  detailLoading.value = true;
  detailError.value = "";
  try {
    const result = await host.api(
      "/api/task-scheduler/tasks/get?id=" + encodeURIComponent(id),
    );
    if (
      context === contextVersion &&
      version === detailVersion &&
      id === selectedId.value
    ) {
      if (!result.task) throw new Error("任务详情不可用，请重试。");
      detail.value = normalizeForm(result.task);
    }
  } catch (err) {
    if (context === contextVersion && version === detailVersion)
      detailError.value = err.message;
  } finally {
    if (context === contextVersion && version === detailVersion)
      detailLoading.value = false;
  }
}
function edit() {
  if (selectedTask.value && !detailLoading.value && !actionBusy.value)
    openDraft(selectedTask.value);
}
async function save() {
  if (busy.value || !draft.value) return;
  const task = JSON.parse(JSON.stringify(draft.value));
  if (task.condition.type === "always") task.condition.not = false;
  task.name = task.name.trim();
  task.commands = lines(commandText.value);
  task.condition.params.playerNames = playerText.value
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  formMessage.value = formError(task);
  if (formMessage.value) return;
  const version = contextVersion;
  busy.value = true;
  try {
    const result = await host.api("/api/task-scheduler/tasks/save", {
      method: "POST",
      json: { task },
    });
    if (version !== contextVersion) return;
    selectedId.value = result.id || result.task?.id || task.id;
    draft.value = null;
    detail.value = null;
    message.value = result.pushError
      ? `任务已保存，下发未完成：${result.pushError}`
      : "任务已保存并下发。";
    await refresh();
  } catch (err) {
    if (version === contextVersion) formMessage.value = err.message;
  } finally {
    if (version === contextVersion) busy.value = false;
  }
}
function askAction(task, type) {
  message.value = "";
  confirmation.value = { task, type, name: task.name };
}
async function confirmAction() {
  const pending = confirmation.value;
  if (!pending || actionBusy.value) return;
  if (pending.type === "leave") {
    confirmation.value = null;
    pending.action();
    return;
  }
  const version = contextVersion;
  actionBusy.value = true;
  try {
    const result = await host.api("/api/task-scheduler/tasks/" + pending.type, {
      method: "POST",
      json: { id: pending.task.id, force: false },
    });
    if (version !== contextVersion) return;
    confirmation.value = null;
    message.value =
      result.pushError ||
      (pending.type === "delete"
        ? "任务已删除。"
        : "已提交执行，请在执行记录中查看结果。");
    if (pending.type === "delete") {
      detail.value = null;
      closeLogs();
    }
    await refresh();
    if (
      version === contextVersion &&
      pending.type === "run" &&
      selected.value?.id === pending.task.id
    )
      showLogs(selected.value);
  } catch (err) {
    if (version === contextVersion) message.value = err.message;
  } finally {
    if (version === contextVersion) actionBusy.value = false;
  }
}
async function toggleTask() {
  if (
    busy.value ||
    actionBusy.value ||
    !selectedTask.value ||
    detailLoading.value
  )
    return;
  const version = contextVersion;
  const id = selectedTask.value.id;
  const enabled = !selectedTask.value.enabled;
  actionBusy.value = true;
  try {
    const latest = await host.api(
      "/api/task-scheduler/tasks/get?id=" + encodeURIComponent(id),
    );
    if (version !== contextVersion) return;
    if (!latest.task || latest.task.id !== id)
      throw new Error("任务详情不可用，请重试。");
    const task = JSON.parse(JSON.stringify(latest.task));
    task.enabled = enabled;
    const result = await host.api("/api/task-scheduler/tasks/save", {
      method: "POST",
      json: { task },
    });
    if (version !== contextVersion) return;
    const saved = { ...task, ...result.task };
    // Persisted configuration stays visible even when the following list refresh fails.
    const summary = tasks.value.find((item) => item.id === id);
    if (summary)
      Object.assign(summary, saved, { commandCount: saved.commands.length });
    if (selectedId.value === id) {
      ++detailVersion;
      detail.value = normalizeForm(saved);
      detailLoading.value = false;
      detailError.value = "";
    }
    message.value = result.pushError
      ? `任务已${task.enabled ? "启用" : "暂停"}，下发未完成：${result.pushError}`
      : `任务已${task.enabled ? "启用" : "暂停"}并下发。`;
    await refresh();
  } catch (err) {
    if (version === contextVersion) message.value = err.message;
  } finally {
    if (version === contextVersion) actionBusy.value = false;
  }
}
async function showLogs(task, targetPage = 1) {
  const version = ++logVersion;
  inspectorTab.value = "logs";
  logTask.value = task;
  logPage.value = targetPage;
  logDetail.value = null;
  logData.value = null;
  logLoading.value = true;
  logError.value = "";
  try {
    const result = await host.api(
      "/api/task-scheduler/tasks/logs?" +
        new URLSearchParams({
          taskId: task.id,
          page: targetPage,
          pageSize: 20,
        }),
    );
    if (version === logVersion) logData.value = result;
  } catch (err) {
    if (version === logVersion) logError.value = err.message;
  } finally {
    if (version === logVersion) logLoading.value = false;
  }
}
async function showLogDetail(log) {
  const version = ++logVersion;
  logLoading.value = true;
  logError.value = "";
  try {
    const result = await host.api(
      "/api/task-scheduler/tasks/logs/detail?" +
        new URLSearchParams({ id: log.id }),
    );
    if (version === logVersion) logDetail.value = result.log;
  } catch (err) {
    if (version === logVersion) logError.value = err.message;
  } finally {
    if (version === logVersion) logLoading.value = false;
  }
}
function closeLogs() {
  ++logVersion;
  logTask.value = null;
  logData.value = null;
  logDetail.value = null;
  logLoading.value = false;
}
function showConfig() {
  closeLogs();
  inspectorTab.value = "details";
}
function formatDate(value) {
  return value
    ? String(value)
        .replace("T", " ")
        .replace(/\.\d+Z$/, "")
        .replace(/Z$/, "")
    : "尚未执行";
}
watch(
  () => host.state.serverId,
  () => {
    ++contextVersion;
    ++detailVersion;
    selectedId.value = "";
    detail.value = null;
    detailLoading.value = false;
    detailError.value = "";
    draft.value = null;
    confirmation.value = null;
    templatePicker.value = false;
    message.value = "";
    busy.value = false;
    actionBusy.value = false;
    search.value = "";
    filter.value = "all";
    page.value = 1;
    inspectorTab.value = "details";
    closeLogs();
  },
);
onUnmounted(() => {
  ++contextVersion;
  ++detailVersion;
  ++logVersion;
});
</script>

<template>
  <section class="tasks-page">
    <header class="page-heading">
      <div>
        <span class="eyebrow">自动任务</span>
        <h1>任务计划</h1>
        <p>安排日常维护，查看任务配置与执行记录。</p>
      </div>
      <button
        class="primary create-button"
        :disabled="busy || actionBusy"
        @click="create"
      >
        <span aria-hidden="true">＋</span> 新建任务
      </button>
    </header>
    <div v-if="message" class="feedback" role="status">{{ message }}</div>
    <UiResource :loading="loading && !data" :error="error" @retry="refresh">
      <div v-if="data?.runtimeError" class="warning" role="status">
        运行状态暂不可用：{{ data.runtimeError }}
      </div>
      <div
        v-for="(warning, index) in data?.warnings || []"
        :key="index"
        class="warning"
      >
        {{ warningText(warning) }}
      </div>
      <div class="task-workspace" :class="{ 'is-editing': draft }">
        <section class="task-list" aria-label="任务列表">
          <div class="task-toolbar">
            <input
              v-model="search"
              type="search"
              aria-label="搜索任务"
              placeholder="搜索任务名称…"
            />
            <select v-model="filter" aria-label="任务状态">
              <option value="all">全部状态</option>
              <option value="enabled">已启用</option>
              <option value="disabled">已停用</option>
            </select>
          </div>
          <div class="list-columns">
            <span>任务 / 执行计划</span><span>状态</span>
          </div>
          <div v-if="!filtered.length" class="empty-state">
            <h3>{{ tasks.length ? "没有匹配的任务" : "还没有自动任务" }}</h3>
            <p>
              {{
                tasks.length
                  ? "试试其他名称或任务状态。"
                  : "新建任务，选择模板或从空白开始。"
              }}
            </p>
            <button v-if="!tasks.length" @click="create">创建第一个任务</button>
          </div>
          <button
            v-for="task in visible"
            :key="task.id"
            class="task-row"
            :class="{ 'is-selected': selectedId === task.id }"
            :aria-pressed="selectedId === task.id"
            :disabled="busy || actionBusy"
            @click="selectTask(task)"
          >
            <span class="task-copy"
              ><strong>{{ task.name }}</strong
              ><small
                >{{ scheduleSummary(task) }} ·
                {{ conditionSummary(task.condition) }}</small
              ></span
            >
            <span class="task-state"
              ><span class="status-pill" :class="{ active: task.enabled }"
                ><i v-if="task.enabled" />{{
                  task.running ? "执行中" : task.enabled ? "已启用" : "已停用"
                }}</span
              ><small>{{
                task.runtimeAvailable === false
                  ? "运行状态未知"
                  : task.runCount
                    ? `已执行 ${task.runCount} 次`
                    : "尚未执行"
              }}</small></span
            >
          </button>
          <footer class="list-footer">
            <span>{{ tasks.length }} 项任务 · {{ enabledCount }} 项已启用</span
            ><button :disabled="loading || busy || actionBusy" @click="refresh">
              {{ loading ? "刷新中…" : "刷新" }}
            </button>
          </footer>
          <UiPager
            v-if="filtered.length > 9"
            v-model:page="page"
            :total="filtered.length"
            :size="9"
          />
        </section>
        <section
          ref="inspectorElement"
          class="task-inspector"
          aria-label="任务详情"
        >
          <template v-if="draft">
            <div class="inspector-heading">
              <div>
                <small>{{ draft.id ? "编辑任务" : "创建任务" }}</small>
                <h2>{{ draft.name || "空白任务" }}</h2>
              </div>
              <button
                aria-label="关闭编辑"
                :disabled="busy"
                @click="closeDraft"
              >
                ×
              </button>
            </div>
            <form class="task-form" @submit.prevent="save">
              <fieldset :disabled="busy">
                <section class="form-section">
                  <div class="form-section-title">
                    <span>01</span>
                    <h3>基本信息</h3>
                  </div>
                  <div class="name-row">
                    <label class="grow" for="task-name"
                      >任务名称<input
                        id="task-name"
                        ref="nameInput"
                        v-model="draft.name"
                        maxlength="80"
                        placeholder="例如：每晚自动保存"
                        required /></label
                    ><label class="check-label"
                      ><input
                        v-model="draft.enabled"
                        type="checkbox"
                      />启用任务</label
                    >
                  </div>
                </section>
                <section class="form-section">
                  <div class="form-section-title">
                    <span>02</span>
                    <h3>执行计划</h3>
                  </div>
                  <div class="form-grid">
                    <label for="task-trigger"
                      >触发方式<select
                        id="task-trigger"
                        v-model="draft.triggerMode"
                      >
                        <option value="manual">手动执行</option>
                        <option value="interval">间隔执行</option>
                        <option value="daily">每天定时</option>
                      </select></label
                    ><label
                      v-if="draft.triggerMode === 'interval'"
                      for="task-interval"
                      >执行间隔（秒）<input
                        id="task-interval"
                        v-model.number="draft.intervalSeconds"
                        type="number"
                        min="1"
                        step="1"
                        required /></label
                    ><label v-if="draft.triggerMode === 'daily'" for="task-time"
                      >每天执行时间<input
                        id="task-time"
                        v-model="draft.dailyTime"
                        type="time"
                        required /></label
                    ><label for="task-exec"
                      >命令执行方式<select
                        id="task-exec"
                        v-model="draft.execMode"
                      >
                        <option value="sequential">顺序执行</option>
                        <option value="concurrent">并发执行</option>
                      </select></label
                    >
                  </div>
                  <p class="field-help">
                    {{
                      draft.execMode === "sequential"
                        ? "按命令排列顺序逐条执行。"
                        : "同时开始执行所有命令。含等待命令时建议使用顺序执行。"
                    }}
                  </p>
                </section>
                <section class="form-section">
                  <div class="form-section-title">
                    <span>03</span>
                    <h3>前提条件</h3>
                  </div>
                  <div class="form-grid">
                    <label for="task-condition"
                      >满足什么条件时执行<select
                        id="task-condition"
                        v-model="draft.condition.type"
                        @change="updateCondition"
                      >
                        <option value="always">无条件</option>
                        <option value="online_count">在线人数</option>
                        <option value="boss_defeated">Boss 已击败</option>
                        <option value="player_online">指定玩家在线</option>
                      </select></label
                    ><label
                      v-if="draft.condition.type !== 'always'"
                      class="check-label"
                      ><input
                        id="task-condition-not"
                        v-model="draft.condition.not"
                        type="checkbox"
                      />反向条件（条件不满足时执行）</label
                    ><template v-if="draft.condition.type === 'online_count'"
                      ><label for="task-min"
                        >最少人数<input
                          id="task-min"
                          v-model.number="draft.condition.params.min"
                          type="number"
                          min="0"
                          step="1"
                          required /></label
                      ><label for="task-max"
                        >最多人数<input
                          id="task-max"
                          v-model.number="draft.condition.params.max"
                          type="number"
                          min="0"
                          step="1"
                          required /></label
                    ></template>
                  </div>
                  <div
                    v-if="draft.condition.type === 'boss_defeated'"
                    class="boss-grid"
                  >
                    <label
                      v-for="boss in BOSS_NAMES"
                      :key="boss"
                      class="check-label"
                      ><input
                        v-model="draft.condition.params.bossNames"
                        type="checkbox"
                        :value="boss"
                      />{{ boss }}</label
                    >
                  </div>
                  <label
                    v-if="draft.condition.type === 'player_online'"
                    for="task-players"
                    >玩家名称<input
                      id="task-players"
                      v-model="playerText"
                      placeholder="多个名字用逗号分隔"
                  /></label>
                </section>
                <section class="form-section">
                  <div class="form-section-title">
                    <span>04</span>
                    <h3>执行命令</h3>
                    <small>{{ commandCount }} 条命令</small>
                  </div>
                  <label for="task-commands" class="sr-only"
                    >命令（每行一条）</label
                  ><textarea
                    id="task-commands"
                    v-model="commandText"
                    class="command-editor"
                    rows="6"
                    spellcheck="false"
                    placeholder="/bc 正在保存世界&#10;/save"
                    required
                  />
                  <p class="field-help">
                    每行一条命令。等待 1 分钟可填写 /wait 60000。
                  </p>
                </section>
              </fieldset>
              <p v-if="formMessage" class="error form-error" role="alert">
                {{ formMessage }}
              </p>
              <footer class="form-footer">
                <p>
                  {{
                    draft.id
                      ? "修改仅应用于当前服务器"
                      : "保存后应用于当前服务器"
                  }}<small
                    >{{ scheduleSummary(draft) }} ·
                    {{ conditionSummary(draft.condition) }}</small
                  >
                </p>
                <div>
                  <button type="button" :disabled="busy" @click="closeDraft">
                    取消</button
                  ><button type="submit" class="primary" :disabled="busy">
                    {{ busy ? "正在保存…" : "保存任务" }}
                  </button>
                </div>
              </footer>
            </form>
          </template>
          <template v-else-if="selected">
            <div class="inspector-heading">
              <h2>{{ selected.name }}</h2>
              <span class="status-pill" :class="{ active: selected.enabled }"
                ><i v-if="selected.enabled" />{{
                  selected.running
                    ? "执行中"
                    : selected.enabled
                      ? "已启用"
                      : "已停用"
                }}</span
              >
            </div>
            <nav class="inspector-tabs" aria-label="任务详情视图">
              <button
                :aria-pressed="inspectorTab === 'details'"
                @click="showConfig"
              >
                任务配置</button
              ><button
                :aria-pressed="inspectorTab === 'logs'"
                @click="showLogs(selected)"
              >
                执行记录
              </button>
            </nav>
            <template v-if="inspectorTab === 'details'">
              <UiResource
                :loading="detailLoading"
                :error="detailError"
                @retry="loadDetail(selectedId)"
              >
                <template v-if="selectedTask">
                  <ol class="task-chain">
                    <li>
                      <small>何时执行</small
                      ><strong>{{ scheduleSummary(selectedTask) }}</strong>
                    </li>
                    <li>
                      <small>前提条件</small
                      ><strong>{{
                        conditionSummary(selectedTask.condition)
                      }}</strong>
                    </li>
                    <li>
                      <small>{{
                        selectedTask.execMode === "concurrent"
                          ? "并发执行"
                          : "按顺序执行"
                      }}</small>
                      <div class="command-stack">
                        <code
                          v-for="(command, index) in selectedTask.commands"
                          :key="index"
                          >{{ command }}</code
                        >
                      </div>
                    </li>
                  </ol>
                  <div class="recent-run">
                    <span>最近执行</span
                    ><span>{{
                      selected.runtimeAvailable === false
                        ? "运行状态未知"
                        : formatDate(selected.lastRunAt)
                    }}</span>
                  </div>
                  <div class="inspector-actions">
                    <button
                      class="primary"
                      :disabled="actionBusy"
                      @click="edit"
                    >
                      编辑任务</button
                    ><button
                      :disabled="actionBusy || selected.running"
                      @click="askAction(selected, 'run')"
                    >
                      执行一次
                    </button>
                  </div>
                  <div class="inspector-secondary">
                    <button :disabled="actionBusy" @click="toggleTask">
                      {{ selected.enabled ? "暂停任务" : "启用任务" }}</button
                    ><button
                      class="delete-button"
                      :disabled="actionBusy"
                      @click="askAction(selected, 'delete')"
                    >
                      删除
                    </button>
                  </div>
                </template>
              </UiResource>
            </template>
            <div v-else class="task-logs" aria-label="当前任务执行记录">
              <UiResource
                :loading="logLoading"
                :error="logError"
                @retry="showLogs(logTask, logPage)"
              >
                <div v-if="logDetail" class="log-detail">
                  <button @click="logDetail = null">返回记录列表</button>
                  <p>
                    {{ formatDate(logDetail.triggeredAt) }} ·
                    {{ statusLabel(logDetail.status) }} ·
                    {{ fmtDur(logDetail.durationMs) }}
                  </p>
                  <p v-if="logDetail.errorSummary" class="error">
                    {{ logDetail.errorSummary }}
                  </p>
                  <div
                    v-for="(command, index) in logDetail.commands || []"
                    :key="index"
                    class="command-result"
                  >
                    <code>{{ command.command }}</code
                    ><span>{{ cmdStatusLabel(command) }}</span>
                    <p v-if="command.error || command.output">
                      {{ command.error || command.output }}
                    </p>
                  </div>
                </div>
                <template v-else
                  ><p v-if="!logData?.logs?.length" class="log-empty">
                    暂无执行记录。任务执行后会显示在这里。
                  </p>
                  <button
                    v-for="log in logData?.logs || []"
                    :key="log.id"
                    class="log-row"
                    @click="showLogDetail(log)"
                  >
                    <span
                      >{{ formatDate(log.triggeredAt)
                      }}<small>{{
                        log.errorSummary ||
                        (log.skipped ? "前提条件未满足" : "查看命令执行详情")
                      }}</small></span
                    ><span>{{ statusLabel(log.status) }}</span
                    ><span>{{ fmtDur(log.durationMs) }}</span></button
                  ><UiPager
                    v-if="logData?.total > 20"
                    :page="logPage"
                    :total="logData.total"
                    :size="20"
                    @update:page="showLogs(logTask, $event)"
                /></template>
              </UiResource>
            </div>
          </template>
          <div v-else class="empty-inspector">
            <h2>从一个任务开始</h2>
            <p>新建后，在这里查看配置和执行记录。</p>
          </div>
        </section>
      </div>
    </UiResource>
  </section>
  <UiModal
    v-if="templatePicker"
    title="创建任务"
    :close-on-backdrop="false"
    @close="templatePicker = false"
  >
    <p class="picker-intro">选择一个起点，再调整执行计划、条件和命令。</p>
    <div class="template-options" aria-label="任务模板">
      <button
        class="template-option"
        :aria-pressed="selectedTemplate === -1"
        @click="selectedTemplate = -1"
      >
        <strong>空白任务</strong><small>从一个空白计划开始</small>
      </button>
      <button
        v-for="(item, index) in TASK_TEMPLATES"
        :key="item.name"
        class="template-option"
        :data-template="index"
        :aria-pressed="selectedTemplate === index"
        @click="selectedTemplate = index"
      >
        <strong>{{ item.name }}</strong
        ><small>{{ item.desc }}</small>
      </button>
    </div>
    <div class="confirm-actions">
      <button @click="templatePicker = false">取消</button
      ><button class="primary" @click="beginCreate">使用所选起点</button>
    </div>
  </UiModal>
  <UiModal
    v-if="confirmation"
    :title="
      confirmation.type === 'leave'
        ? '保留当前修改？'
        : confirmation.type === 'delete'
          ? '删除任务'
          : '执行任务'
    "
    :close-on-backdrop="false"
    @close="!actionBusy && (confirmation = null)"
  >
    <p class="confirm-copy">
      {{
        confirmation.type === "leave"
          ? "当前编辑还没有保存。离开后，本次修改将丢弃。"
          : confirmation.type === "delete"
            ? `确定删除「${confirmation.name}」？删除后将停止后续计划。`
            : `现在执行「${confirmation.name}」？仍会检查该任务的前提条件。`
      }}
    </p>
    <p v-if="message" class="field-help" role="status">{{ message }}</p>
    <div class="confirm-actions">
      <button :disabled="actionBusy" @click="confirmation = null">
        {{ confirmation.type === "leave" ? "继续编辑" : "取消" }}</button
      ><button
        :class="confirmation.type === 'delete' ? 'danger' : 'primary'"
        :disabled="actionBusy"
        @click="confirmAction"
      >
        {{
          actionBusy
            ? "处理中…"
            : confirmation.type === "leave"
              ? "丢弃修改并继续"
              : "确认"
        }}
      </button>
    </div>
  </UiModal>
</template>

<style scoped>
.tasks-page {
  max-width: 1280px;
  margin: 0 auto;
  display: grid;
  gap: 22px;
  padding-bottom: 24px;
}
.page-heading,
.inspector-heading,
.form-section-title,
.form-footer,
.confirm-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.page-heading {
  padding: 8px 0;
}
.eyebrow {
  font-size: 12px;
  color: var(--muted);
}
.page-heading h1 {
  font-size: 26px;
  line-height: 1.3;
  margin: 8px 0;
  letter-spacing: -0.6px;
}
.page-heading p {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
.create-button {
  white-space: nowrap;
  min-height: 40px;
}
.tasks-page button.primary,
.confirm-actions button.primary {
  background: var(--accent);
  color: var(--bg);
}
.task-workspace {
  display: grid;
  grid-template-columns: minmax(260px, 1.2fr) minmax(300px, 0.85fr);
  align-items: start;
  gap: 20px;
  min-width: 0;
}
.task-workspace.is-editing {
  grid-template-columns: minmax(240px, 0.85fr) minmax(360px, 1.2fr);
}
.task-list,
.task-inspector {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 13px;
  background: var(--surface-solid);
  overflow: hidden;
}
.task-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px;
  margin: 0;
}
.task-toolbar input {
  min-width: 0;
  flex: 1;
  margin: 0;
}
.task-toolbar select {
  width: auto;
  max-width: 115px;
  flex-shrink: 0;
  margin: 0;
}
.list-columns {
  display: flex;
  justify-content: space-between;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
  color: var(--muted);
  font-size: 12px;
  background: var(--input);
}
.task-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-width: 0;
  min-height: 100px;
  padding: 20px 16px;
  text-align: left;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
}
.task-row:hover {
  background: var(--surface-raised);
  transform: none;
}
.task-row.is-selected {
  background: color-mix(in srgb, var(--accent) 15%, var(--surface-solid));
  box-shadow: inset 3px 0 var(--accent);
}
.task-copy {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 10px;
}
.task-copy strong {
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.task-row.is-selected .task-copy strong {
  color: var(--accent);
}
.task-copy small,
.task-state small {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.task-state {
  display: grid;
  justify-items: end;
  gap: 10px;
  min-width: 65px;
}
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 5px;
  font-size: 11px;
  color: var(--muted);
  background: var(--surface-raised);
  white-space: nowrap;
}
.status-pill.active {
  color: var(--ok);
  background: color-mix(in srgb, var(--ok) 12%, var(--surface-solid));
}
.status-pill i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}
.list-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  color: var(--muted);
  font-size: 11px;
  gap: 8px;
}
.list-footer button {
  border: 0;
  background: transparent;
  padding: 4px 8px;
  color: var(--muted);
}
.task-list :deep(.ui-pager) {
  padding: 0 12px 14px;
  margin: 0;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
}
.task-list :deep(.ui-pager button) {
  padding: 6px 9px;
}
.task-inspector {
  padding: 22px;
}
.inspector-heading {
  align-items: flex-start;
}
.inspector-heading h2 {
  font-size: 16px;
  margin: 0;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.inspector-heading small {
  display: block;
  font-size: 11px;
  color: var(--muted);
  margin-bottom: 4px;
}
.inspector-heading > button {
  flex-shrink: 0;
  padding: 3px 8px;
  background: transparent;
  border: 0;
  font-size: 20px;
  color: var(--muted);
}
.inspector-tabs {
  display: flex;
  gap: 20px;
  margin: 20px 0 24px;
  border-bottom: 1px solid var(--border);
}
.inspector-tabs button {
  background: transparent;
  border: 0;
  border-radius: 0;
  padding: 10px 0 12px;
  color: var(--muted);
  font-size: 13px;
}
.inspector-tabs button[aria-pressed="true"] {
  color: var(--accent);
  box-shadow: 0 2px var(--accent);
}
.task-chain {
  list-style: none;
  margin: 0 0 20px;
  padding: 0 0 0 19px;
}
.task-chain li {
  position: relative;
  padding: 0 0 22px 15px;
  border-left: 1px solid var(--border);
  display: grid;
  gap: 9px;
}
.task-chain li:last-child {
  padding-bottom: 0;
  border-left-color: transparent;
}
.task-chain li:before {
  content: "";
  position: absolute;
  width: 8px;
  height: 8px;
  border: 2px solid var(--accent);
  border-radius: 50%;
  background: var(--surface-solid);
  left: -6px;
  top: 3px;
}
.task-chain small {
  color: var(--muted);
  font-size: 11px;
}
.task-chain strong {
  font-size: 13px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.command-stack {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.command-stack code {
  display: block;
  font: 12px/1.7 var(--mono);
  background: var(--input);
  padding: 7px 9px;
  border-radius: 5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.recent-run {
  display: grid;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
  padding-top: 6px;
  overflow-wrap: anywhere;
}
.inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 24px;
}
.inspector-secondary {
  display: flex;
  gap: 16px;
  border-top: 1px solid var(--border);
  margin-top: 22px;
  padding-top: 16px;
}
.inspector-secondary button {
  border: 0;
  background: transparent;
  padding: 6px 8px;
}
.delete-button {
  color: var(--danger);
}
.empty-state,
.empty-inspector {
  padding: 32px 16px;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
  line-height: 1.8;
}
.empty-state h3,
.empty-inspector h2 {
  font-size: 15px;
  color: var(--text);
}
.feedback,
.warning {
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: 9px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.feedback {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
}
.warning {
  color: var(--warn);
  margin-bottom: 14px;
}
.picker-intro {
  color: var(--muted);
  font-size: 13px;
  margin-bottom: 20px;
}
.template-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.template-option {
  text-align: left;
  display: grid;
  gap: 9px;
  min-width: 0;
  padding: 18px;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.template-option strong {
  font-size: 14px;
}
.template-option small {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.template-option[aria-pressed="true"] {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--surface-solid));
}
.task-form fieldset {
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.draft-templates {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.draft-templates button {
  font-size: 12px;
  padding: 8px 12px;
}
.form-section {
  padding: 22px 0;
  border-bottom: 1px solid var(--border-light);
}
.form-section-title {
  justify-content: flex-start;
  margin-bottom: 16px;
  gap: 10px;
}
.form-section-title > span {
  color: var(--accent);
  font-size: 10px;
  font-weight: 700;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  border-radius: 5px;
  padding: 4px 6px;
}
.form-section-title h3 {
  font-size: 14px;
  margin: 0;
}
.form-section-title small {
  color: var(--muted);
  font-size: 11px;
  margin-left: auto;
}
.name-row {
  display: flex;
  align-items: center;
  gap: 24px;
}
.grow {
  flex: 1;
  min-width: 0;
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.task-form label {
  font-size: 12px;
  color: var(--muted);
}
.task-form input,
.task-form select,
.task-form textarea {
  margin-top: 8px;
}
.task-form .check-label {
  display: flex;
  align-items: center;
  gap: 8px;
  line-height: 1.7;
  margin: 0;
}
.task-form .check-label input {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  margin: 0;
  accent-color: var(--primary);
}
.boss-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-top: 18px;
}
.command-editor {
  width: 100%;
  box-sizing: border-box;
  font-family: var(--mono);
  line-height: 1.8;
  font-size: 13px;
  resize: vertical;
  min-height: 140px;
}
.field-help {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.7;
  margin: 10px 0 0;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
}
.form-footer {
  position: sticky;
  bottom: -24px;
  padding: 18px 0;
  margin-bottom: -12px;
  background: var(--surface-solid);
  border-top: 1px solid var(--border);
  z-index: 1;
}
.form-footer p {
  font-size: 12px;
  color: var(--muted);
  margin: 0;
  line-height: 1.6;
}
.form-footer small {
  display: block;
  font-size: 11px;
  color: var(--subtle);
}
.form-footer > div {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.form-error {
  font-size: 13px;
  padding: 10px 0;
}
.confirm-copy {
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.confirm-actions {
  justify-content: flex-end;
  margin-top: 24px;
}
.log-empty {
  text-align: center;
  color: var(--muted);
  padding: 36px 0;
  font-size: 13px;
}
.log-row {
  display: flex;
  width: 100%;
  text-align: left;
  align-items: center;
  gap: 20px;
  padding: 14px;
  margin-bottom: 8px;
}
.log-row > span:first-child {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.log-row small {
  display: block;
  font-size: 11px;
  color: var(--muted);
  margin-top: 5px;
}
.log-row > span {
  font-size: 12px;
}
.log-detail p {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.command-result {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}
.command-result code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-width: 0;
  flex: 1;
}
.command-result p {
  flex-basis: 100%;
  color: var(--muted);
  margin: 0;
}

.task-form .form-grid {
  grid-template-columns: 1fr;
  gap: 13px;
}
.task-form .name-row {
  align-items: stretch;
  flex-direction: column;
  gap: 14px;
}
.task-form label:not(.check-label) {
  display: grid;
  gap: 8px;
  margin-bottom: 0;
}
.task-form input:not([type="checkbox"]),
.task-form select,
.task-form textarea {
  width: 100%;
  margin-top: 0;
}
.task-form .boss-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.task-form .form-footer {
  position: static;
  padding: 18px 0 0;
  margin: 0;
  flex-wrap: wrap;
}
.task-form .form-footer p {
  flex-basis: 100%;
}
.task-form .form-footer > div {
  margin-left: auto;
}
.task-logs :deep(.ui-pager) {
  flex-wrap: wrap;
  justify-content: flex-start;
  gap: 8px;
  font-size: 11px;
}
.task-logs .log-row {
  padding: 12px 8px;
  gap: 8px;
}
@media (max-width: 1000px) {
  .task-workspace,
  .task-workspace.is-editing {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 14px;
  }
  .task-toolbar {
    flex-wrap: wrap;
  }
  .task-toolbar input {
    flex-basis: 100%;
  }
  .task-toolbar select {
    width: 100%;
    max-width: none;
  }
  .task-inspector {
    padding: 18px;
  }
}
@media (max-width: 700px) {
  .task-workspace,
  .task-workspace.is-editing {
    grid-template-columns: minmax(0, 1fr);
  }
  .page-heading {
    align-items: flex-start;
    gap: 12px;
  }
  .page-heading h1 {
    font-size: 23px;
  }
  .page-heading p {
    max-width: 190px;
    line-height: 1.7;
  }
  .page-heading .create-button {
    padding: 9px 12px;
    font-size: 12px;
  }
  .task-toolbar {
    flex-wrap: nowrap;
  }
  .task-toolbar input {
    flex-basis: auto;
  }
  .task-toolbar select {
    width: auto;
    max-width: 110px;
  }
  .template-options {
    grid-template-columns: minmax(0, 1fr);
  }
  .task-row {
    min-height: 90px;
  }
  .task-form .boss-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (pointer: coarse) {
  .tasks-page button,
  .template-options button,
  .confirm-actions button {
    min-height: 44px;
  }
  .tasks-page input,
  .tasks-page select,
  .tasks-page textarea {
    font-size: 16px;
  }
}
</style>
