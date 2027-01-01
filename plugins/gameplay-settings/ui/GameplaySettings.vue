<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useHost, useDirtyGuard, UiModal } from "@tsweb/client";
import { randomId } from "../../../client/core/ids.js";

const host = useHost();
const draft = ref(null),
  baseline = ref(""),
  snapshot = ref(null);
const loading = ref(false),
  saving = ref(false),
  error = ref(""),
  pollError = ref(""),
  message = ref("");
const confirmation = ref(null),
  uncertain = ref(null);
const playerChanges = ref({});
const playerQuery = ref("");
const workspace = ref("rules"),
  management = ref("players");
const playerPage = ref(1),
  deathHeading = ref(null),
  pvpHeading = ref(null),
  managementHeading = ref(null);
const pageSize = 20;
let generation = 0,
  poll,
  active = new Set(),
  polling = false,
  draftRevision = 0,
  draftWorldId = null;
const labels = {
  inherit: "不接管",
  mediumcore: "中核模式",
  hardcore: "硬核模式",
  forced: "强制 PvP",
  randomTeams: "随机分队并 PvP",
};
const deathModes = [
  { value: "inherit", text: "沿用角色原有的死亡规则。" },
  { value: "mediumcore", text: "死亡掉落物品后可复活；可选保留部分物品。" },
  {
    value: "hardcore",
    text: "死亡按原版变为幽灵；服务器角色按原规则重置，不额外封禁账号。",
  },
];
const pvpModes = [
  { value: "inherit", text: "沿用服务器原有的 PvP 与队伍规则。" },
  { value: "forced", text: "所有玩家互相敌对，不能加入队伍。" },
  {
    value: "randomTeams",
    text: "按账号固定分队，同队免伤、异队对战；可选开放玩家换队。",
  },
];
const teamNames = ["红队", "绿队", "蓝队", "黄队", "粉队"];
const dropCategories = [
  {
    key: "inventory",
    label: "物品栏",
    max: 50,
    hint: "快捷栏起共 50 格，不含钱币、弹药和鼠标物品",
  },
  {
    key: "equipment",
    label: "装备栏",
    max: 10,
    hint: "当前配装的盔甲和功能饰品，自上而下共最多 10 格",
  },
];
function validPair(pair, max) {
  return (
    Number.isInteger(pair.range) &&
    pair.range >= 0 &&
    pair.range <= max &&
    Number.isInteger(pair.keep) &&
    pair.keep >= 0 &&
    pair.keep <= pair.range
  );
}
const dropError = computed(() => {
  if (!draft.value?.mediumcoreDrops.enabled) return "";
  for (const item of dropCategories) {
    if (!validPair(draft.value.mediumcoreDrops[item.key], item.max))
      return `${item.label}：范围须为 0–${item.max}，随机保留格数须为 0–范围格数。`;
  }
  return "";
});
function toggleRetention(event) {
  const rules = draft.value.mediumcoreDrops;
  rules.enabled = event.target.checked;
  // Collapsing the controls must allow saving an off switch even after invalid editing.
  if (!rules.enabled)
    for (const item of dropCategories)
      if (!validPair(rules[item.key], item.max))
        rules[item.key] =
          item.key === "inventory"
            ? { range: 1, keep: 1 }
            : { range: 0, keep: 0 };
}
const serializeConfig = (config) =>
  JSON.stringify({
    ...config,
    enabledTeams: [...(config.enabledTeams || [1, 2, 3, 4, 5])].sort(
      (a, b) => a - b,
    ),
    spectatorAdmins: [...(config.spectatorAdmins || [])].sort((a, b) => a - b),
  });
const dirty = computed(
  () => !!draft.value && serializeConfig(draft.value) !== baseline.value,
);
const busy = computed(() => loading.value || saving.value || !!uncertain.value);
const runtime = computed(() => snapshot.value?.runtime || {});
const settingLabels = {
  Enabled: "SSC（服务器端角色）",
  RequireLogin: "强制登录游戏账号",
  PvPMode: "服务器 PvP 模式",
  SoftcoreOnly: "只允许软核角色",
  MediumcoreOnly: "只允许中核角色",
  HardcoreOnly: "只允许硬核角色",
  KickOnMediumcoreDeath: "中核死亡踢出",
  BanOnMediumcoreDeath: "中核死亡封禁",
  KickOnHardcoreDeath: "硬核死亡踢出",
  BanOnHardcoreDeath: "硬核死亡封禁",
};
const settingValue = (value) =>
  typeof value === "boolean"
    ? value
      ? "开启"
      : "关闭"
    : value === "normal"
      ? "normal（由玩法控制）"
      : String(value ?? "未读取");
const automaticChanges = computed(() => {
  if (!runtime.value.automaticSetup || !draft.value) return [];
  const requirements = runtime.value.setupRequirements || {};
  const death =
    draft.value.deathMode === "hardcore" && draft.value.hardcoreAccountDeath
      ? "hardcoreAccountDeath"
      : draft.value.deathMode;
  const changes = new Map();
  for (const rule of [
    ...(requirements[death] || []),
    ...(requirements[draft.value.pvpMode] || []),
  ]) {
    const before = runtime.value.serverSettings?.[rule.key];
    if (before !== rule.value)
      changes.set(rule.file + "/" + rule.key, {
        ...rule,
        before,
        title: settingLabels[rule.key] || rule.key,
      });
  }
  return [...changes.values()];
});
const needsSave = computed(
  () => dirty.value || automaticChanges.value.length > 0,
);
const automaticSummary = computed(() =>
  automaticChanges.value
    .map((row) => `${row.title} → ${settingValue(row.value)}`)
    .join("；"),
);
const canReset = computed(
  () =>
    !busy.value &&
    !dirty.value &&
    draft.value?.pvpMode === "randomTeams" &&
    runtime.value.effectivePvpMode === "randomTeams" &&
    !runtime.value.storageError,
);
const teamError = computed(() =>
  !Array.isArray(draft.value?.enabledTeams) ||
  draft.value.enabledTeams.length < 2 ||
  draft.value.enabledTeams.length > 5 ||
  new Set(draft.value.enabledTeams).size !== draft.value.enabledTeams.length ||
  draft.value.enabledTeams.some(
    (team) => !Number.isInteger(team) || team < 1 || team > 5,
  )
    ? "至少启用两支不同队伍。"
    : "",
);
const switchPolicyError = computed(() =>
  Number.isInteger(draft.value?.teamSwitchCooldownMinutes) &&
  draft.value.teamSwitchCooldownMinutes >= 1 &&
  draft.value.teamSwitchCooldownMinutes <= 10080
    ? ""
    : "换队冷却时长须为 1 至 10080 分钟。",
);
const canManagePlayers = computed(
  () =>
    !busy.value &&
    !dirty.value &&
    draft.value?.pvpMode === "randomTeams" &&
    runtime.value.effectivePvpMode === "randomTeams" &&
    !runtime.value.storageError,
);
const filteredPlayers = computed(() => {
  const query = playerQuery.value.trim().toLocaleLowerCase();
  return (snapshot.value?.teams.players || []).filter(
    (player) =>
      !query ||
      player.name.toLocaleLowerCase().includes(query) ||
      String(player.accountId).includes(query),
  );
});
const pageCount = computed(() =>
  Math.max(1, Math.ceil(filteredPlayers.value.length / pageSize)),
);
const visiblePlayers = computed(() =>
  filteredPlayers.value.slice(
    (playerPage.value - 1) * pageSize,
    playerPage.value * pageSize,
  ),
);
const pendingAssignments = computed(
  () => Object.keys(playerChanges.value).length,
);
const hasTeams = computed(
  () =>
    snapshot.value?.config.pvpMode === "randomTeams" ||
    draft.value?.pvpMode === "randomTeams",
);
const validationIssues = computed(() =>
  [
    { text: dropError.value },
    { text: teamError.value },
    { text: switchPolicyError.value },
  ].filter((item) => item.text),
);
const managementReason = computed(() =>
  dirty.value
    ? "先保存或放弃规则与观战权限的修改，再调整玩家队伍。"
    : runtime.value.storageError
      ? "请先处理存档错误，再调整或重置队伍。"
      : runtime.value.effectivePvpMode !== "randomTeams"
        ? "随机分队尚未生效，请先保存规则并检查运行状态。"
        : "",
);
async function showRules(section = "death") {
  workspace.value = "rules";
  await nextTick();
  const heading = section === "pvp" ? pvpHeading.value : deathHeading.value;
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView?.({ block: "nearest" });
}
async function openManagement(value = "players") {
  workspace.value = "manage";
  management.value = value;
  await nextTick();
  managementHeading.value?.focus({ preventScroll: true });
}
function normalizeInactiveFields() {
  if (!draft.value) return;
  if (
    draft.value.deathMode !== "mediumcore" ||
    !draft.value.mediumcoreDrops.enabled
  )
    for (const item of dropCategories)
      if (!validPair(draft.value.mediumcoreDrops[item.key], item.max))
        draft.value.mediumcoreDrops[item.key] =
          item.key === "inventory"
            ? { range: 1, keep: 1 }
            : { range: 0, keep: 0 };
  if (draft.value.pvpMode !== "randomTeams" && teamError.value)
    draft.value.enabledTeams = JSON.parse(baseline.value).enabledTeams;
  if (
    (draft.value.pvpMode !== "randomTeams" ||
      !draft.value.allowPlayerTeamSwitch ||
      !draft.value.teamSwitchCooldownEnabled) &&
    switchPolicyError.value
  )
    draft.value.teamSwitchCooldownMinutes = 60;
}
watch(
  () => [
    draft.value?.deathMode,
    draft.value?.pvpMode,
    draft.value?.allowPlayerTeamSwitch,
    draft.value?.teamSwitchCooldownEnabled,
  ],
  normalizeInactiveFields,
);
watch([playerQuery, management], () => {
  playerPage.value = 1;
});
watch(pageCount, (count) => {
  playerPage.value = Math.min(playerPage.value, count);
});
useDirtyGuard(
  () =>
    dirty.value ||
    pendingAssignments.value ||
    saving.value ||
    !!uncertain.value,
);
const optionReason = (value) => runtime.value[`${value}Unavailable`];
function accept(data, operation) {
  const remaining =
    operation?.kind === "assign" ? { ...playerChanges.value } : {};
  delete remaining[operation?.accountId];
  snapshot.value = data;
  draft.value = JSON.parse(JSON.stringify(data.config));
  draft.value.mediumcoreDrops ??= {
    enabled: false,
    inventory: { range: 1, keep: 1 },
    equipment: { range: 0, keep: 0 },
  };
  draft.value.hardcoreAccountDeath ??= false;
  draft.value.enabledTeams ??= [1, 2, 3, 4, 5];
  draft.value.spectatorAdmins ??= [];
  draft.value.allowPlayerTeamSwitch ??= false;
  draft.value.teamSwitchCooldownEnabled ??= false;
  draft.value.teamSwitchCooldownMinutes ??=
    (draft.value.teamSwitchCooldownHours ?? 1) * 60;
  delete draft.value.teamSwitchCooldownHours;
  playerChanges.value = Object.fromEntries(
    Object.entries(remaining).filter(
      ([id, team]) =>
        data.teams.players?.some(
          (player) => player.accountId === Number(id) && player.team !== team,
        ) && draft.value.enabledTeams.includes(team),
    ),
  );
  baseline.value = serializeConfig(draft.value);
  draftRevision = data.revision;
  draftWorldId = data.runtime.worldId;
}
async function api(suffix, options = {}) {
  const controller = new AbortController();
  active.add(controller);
  try {
    return await host.api("/api/gameplay-settings/" + suffix, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    active.delete(controller);
  }
}
async function load() {
  const current = ++generation;
  for (const c of active) c.abort();
  active.clear();
  polling = false;
  loading.value = true;
  saving.value = false;
  error.value = "";
  pollError.value = "";
  message.value = "";
  confirmation.value = null;
  if (!host.state.serverId) {
    snapshot.value = null;
    draft.value = null;
    baseline.value = "";
    loading.value = false;
    return;
  }
  try {
    const data = await api("config");
    if (current === generation) accept(data);
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) loading.value = false;
  }
}
async function refresh() {
  if (
    !draft.value ||
    busy.value ||
    polling ||
    Object.keys(playerChanges.value).length ||
    !host.state.serverId
  )
    return;
  const current = generation;
  polling = true;
  try {
    const result = await api("status");
    if (
      current === generation &&
      !busy.value &&
      result.revision >= snapshot.value.revision
    ) {
      if (!dirty.value) accept(result);
      else {
        if (
          serializeConfig(result.config) === baseline.value &&
          result.runtime.worldId === draftWorldId
        )
          draftRevision = result.revision;
        snapshot.value = result;
      }
      pollError.value = "";
    }
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      pollError.value = err.message;
  } finally {
    if (current === generation) polling = false;
  }
}
function requestSave() {
  if (
    !needsSave.value ||
    busy.value ||
    pendingAssignments.value ||
    validationIssues.value.length
  )
    return;
  if (
    draft.value.deathMode === "hardcore" &&
    (snapshot.value.config.deathMode !== "hardcore" ||
      (draft.value.hardcoreAccountDeath &&
        !snapshot.value.config.hardcoreAccountDeath))
  )
    confirmation.value = {
      kind: "save",
      text: draft.value.hardcoreAccountDeath
        ? "启用后，硬核死亡会使游戏账号在本世界阵亡，当前已死亡的硬核账号也会记录。重进仍为幽灵；只有更换世界 ID 才清除阵亡记录。确认启用？"
        : "启用后，死亡玩家会按原版变为幽灵，服务器角色数据也会按原规则重置。确认启用硬核模式？",
    };
  else submit("save");
}
function requestReset() {
  if (canReset.value && !pendingAssignments.value)
    confirmation.value = {
      kind: "reset",
      text: "将重新分配当前在线玩家的队伍；离线玩家下次登录时重新分配。是否继续？",
    };
}
function selectedTeam(player) {
  return playerChanges.value[player.accountId] ?? player.team;
}
function chooseTeam(player, event) {
  const team = Number(event.target.value);
  if (team === player.team) delete playerChanges.value[player.accountId];
  else playerChanges.value[player.accountId] = team;
}
function setSpectatorAdmin(player, event) {
  const admins = new Set(draft.value.spectatorAdmins);
  if (event.target.checked) admins.add(player.accountId);
  else admins.delete(player.accountId);
  draft.value.spectatorAdmins = [...admins].sort((a, b) => a - b);
}
function requestAssign(player) {
  const team = selectedTeam(player);
  if (!canManagePlayers.value || team === player.team) return;
  confirmation.value = {
    kind: "assign",
    payload: { accountId: player.accountId, team },
    text:
      "将 " +
      player.name +
      " 调整到" +
      teamNames[team - 1] +
      "？在线玩家会立即切换队伍。",
  };
}
async function submit(kind, retry, payload) {
  if (saving.value) return;
  confirmation.value = null;
  const current = generation;
  const operation = retry || {
    kind,
    operationId: randomId(),
    expectedRevision: draftRevision,
    expectedWorldId: draftWorldId,
    ...(kind === "save"
      ? {
          config: {
            ...JSON.parse(JSON.stringify(draft.value)),
            enabledTeams: [...draft.value.enabledTeams].sort((a, b) => a - b),
          },
        }
      : {}),
    ...(kind === "assign" ? payload || {} : {}),
  };
  saving.value = true;
  error.value = "";
  message.value = "";
  try {
    const endpoint =
      kind === "save"
        ? "config"
        : kind === "reset"
          ? "teams/reset"
          : "teams/assign";
    const result = await api(endpoint, { method: "POST", json: operation });
    if (current !== generation) return;
    uncertain.value = null;
    accept(result, operation);
    message.value =
      kind === "reset"
        ? "已重新分队"
        : kind === "assign"
          ? "玩家队伍已调整"
          : result.runtime?.sscSyncError ||
            "设置已保存，服务器依赖已落盘并加载生效";
  } catch (err) {
    if (current !== generation || err.name === "AbortError") return;
    // A rejected validation is final. Transport/server failures may have happened after commit.
    if (![400, 401, 403, 404, 409, 429, 501].includes(Number(err.status))) {
      uncertain.value = operation;
      error.value = `${err.message || "保存未完成"}。尚未确认操作结果，请先核对；重复提交会继续使用同一操作编号。`;
    } else error.value = err.message;
  } finally {
    if (current === generation) saving.value = false;
  }
}
async function checkOperation() {
  if (!uncertain.value || saving.value) return;
  const current = generation;
  saving.value = true;
  error.value = "";
  try {
    const result = await api("operations/" + uncertain.value.operationId);
    if (current === generation) {
      accept(result, uncertain.value);
      uncertain.value = null;
      message.value = "已核对，操作已完成";
    }
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) saving.value = false;
  }
}
async function reload() {
  if (uncertain.value) return checkOperation();
  if (
    (dirty.value || pendingAssignments.value) &&
    !confirm("当前修改尚未保存，确认放弃并重新读取？")
  )
    return;
  await load();
}
function time(value) {
  return value ? new Date(value).toLocaleString("zh-CN") : "尚未重置";
}
watch(
  () => host.state.serverId,
  () => {
    uncertain.value = null;
    draft.value = null;
    baseline.value = "";
    snapshot.value = null;
    playerChanges.value = {};
    playerQuery.value = "";
    playerPage.value = 1;
    workspace.value = "rules";
    management.value = "players";
    load();
  },
  { flush: "sync" },
);
onMounted(() => {
  load();
  poll = setInterval(refresh, 10000);
});
onUnmounted(() => {
  generation++;
  clearInterval(poll);
  for (const c of active) c.abort();
  active.clear();
});
</script>

<template>
  <main class="gameplay-page">
    <header class="heading">
      <div>
        <h1>玩法设置</h1>
        <p>先选规则，再调整细节，确认后统一生效。</p>
      </div>
      <button :disabled="loading || saving" @click="reload">重新读取</button>
    </header>
    <div v-if="error" class="notice error" role="alert">
      {{ error }} <button v-if="!draft && !loading" @click="load">重试</button>
    </div>
    <p v-if="loading" class="empty" role="status">正在读取玩法设置…</p>
    <p v-else-if="!host.state.serverId" class="empty">请先选择服务器。</p>
    <template v-else-if="draft">
      <section class="live-summary" aria-label="当前生效规则">
        <div class="world-label">
          <span class="live-dot" aria-hidden="true"></span
          ><strong>{{ runtime.worldName || "等待世界就绪" }}</strong
          ><span>当前生效</span>
        </div>
        <div class="live-rules">
          <span
            >死亡 ·
            <strong>{{
              labels[runtime.effectiveDeathMode] || "等待确认"
            }}</strong></span
          ><span
            >对战 ·
            <strong>{{
              labels[runtime.effectivePvpMode] || "等待确认"
            }}</strong></span
          >
        </div>
      </section>
      <p v-if="pollError" class="notice error" role="alert">
        状态更新失败：{{ pollError }}
      </p>
      <p
        v-for="(issue, index) in [
          runtime.deathError,
          runtime.pvpError,
          runtime.storageError,
          runtime.hardcoreError,
          runtime.sscSyncError,
        ].filter(Boolean)"
        :key="index"
        class="notice error"
        role="alert"
      >
        {{ issue }}
      </p>
      <p v-if="runtime.pendingPlayers" class="notice">
        {{ runtime.pendingPlayers }}
        名玩家等待登录、同步或完成本次死亡；已死亡玩家不会因修改设置自动复活。
      </p>

      <nav class="workspaces" aria-label="玩法工作区">
        <button
          :aria-current="workspace === 'rules' ? 'page' : undefined"
          @click="showRules()"
        >
          规则设置<span
            v-if="dirty"
            class="draft-dot"
            aria-label="有未保存修改"
          ></span>
        </button>
        <button
          :aria-current="workspace === 'manage' ? 'page' : undefined"
          @click="openManagement()"
        >
          玩家与观战<span class="count">{{
            snapshot.teams.players?.length || 0
          }}</span>
        </button>
      </nav>

      <div v-show="workspace === 'rules'" class="rule-workspace">
        <section class="panel rule-panel" aria-labelledby="death-title">
          <header class="section-title">
            <div>
              <h2 id="death-title" ref="deathHeading" tabindex="-1">
                死亡规则
              </h2>
              <p>选择角色死亡后的处理方式，相关细项会在下方展开。</p>
            </div>
          </header>
          <fieldset :disabled="busy" class="settings">
            <div class="rule-body" data-section="death">
              <div
                class="mode-grid"
                role="radiogroup"
                aria-label="角色死亡规则"
              >
                <label
                  v-for="item in deathModes"
                  :key="item.value"
                  class="mode"
                  :class="{
                    selected: draft.deathMode === item.value,
                    unavailable: !!optionReason(item.value),
                  }"
                >
                  <input
                    v-model="draft.deathMode"
                    type="radio"
                    name="death-mode"
                    :value="item.value"
                    :disabled="!!optionReason(item.value)"
                  /><strong>{{ labels[item.value] }}</strong
                  ><span>{{ item.text }}</span
                  ><small v-if="optionReason(item.value)">{{
                    optionReason(item.value)
                  }}</small>
                </label>
              </div>
              <p v-if="draft.deathMode === 'inherit'" class="context-note">
                不接管时，本插件不会更改角色的死亡处理。可独立搭配下方的对战规则。
              </p>
              <div
                v-if="draft.deathMode === 'mediumcore'"
                class="drop-settings setting-block"
              >
                <label class="toggle"
                  ><input
                    :checked="draft.mediumcoreDrops.enabled"
                    type="checkbox"
                    aria-label="保留部分物品"
                    @change="toggleRetention"
                  /><span
                    ><strong>保留部分物品</strong
                    ><small
                      >可选。关闭时采用原版中核掉落；开启后再指定保留范围。</small
                    ></span
                  ></label
                >
                <div
                  v-if="draft.mediumcoreDrops.enabled"
                  class="retention-controls"
                >
                  <div class="drop-grid">
                    <article
                      v-for="item in dropCategories"
                      :key="item.key"
                      class="drop-category"
                    >
                      <h3>{{ item.label }}</h3>
                      <p class="muted">{{ item.hint }}</p>
                      <div class="drop-inputs">
                        <label
                          >参与抽取的前几格<input
                            v-model.number="
                              draft.mediumcoreDrops[item.key].range
                            "
                            :aria-label="item.label + '范围'"
                            type="number"
                            min="0"
                            :max="item.max"
                            step="1" /></label
                        ><label
                          >随机保留几格<input
                            v-model.number="
                              draft.mediumcoreDrops[item.key].keep
                            "
                            :aria-label="item.label + '随机保留'"
                            type="number"
                            min="0"
                            :max="draft.mediumcoreDrops[item.key].range"
                            step="1"
                        /></label>
                      </div>
                      <p
                        v-if="
                          validPair(draft.mediumcoreDrops[item.key], item.max)
                        "
                        class="rule-example"
                      >
                        {{
                          draft.mediumcoreDrops[item.key].keep === 0
                            ? "不保留此栏物品。"
                            : `从前 ${draft.mediumcoreDrops[item.key].range} 格中，随机保留 ${draft.mediumcoreDrops[item.key].keep} 个非空格的完整物品堆叠。`
                        }}
                      </p>
                    </article>
                  </div>
                  <p v-if="dropError" class="notice error" role="alert">
                    {{ dropError }}
                  </p>
                  <details class="help-details">
                    <summary>哪些物品参与保留？</summary>
                    <p>
                      从非空格中随机抽取，数量不足时保留全部已有物品。装备仅计当前配装，不含时装、染料或备用配装；钱币、弹药及鼠标物品按原版掉落，个人储物不受影响。
                    </p>
                  </details>
                </div>
              </div>
              <div
                v-if="draft.deathMode === 'hardcore'"
                class="hardcore-settings setting-block"
              >
                <p class="context-note">
                  TShock
                  原版硬核死亡后，重进可获得初始的空白角色。若希望账号在本轮永久阵亡，可开启以下选项。
                </p>
                <label class="toggle"
                  ><input
                    v-model="draft.hardcoreAccountDeath"
                    type="checkbox"
                    aria-label="账号阵亡，世界重置后恢复"
                    :disabled="
                      !!runtime.hardcoreAccountDeathUnavailable &&
                      !draft.hardcoreAccountDeath
                    "
                  /><span
                    ><strong>账号阵亡，世界重置后恢复</strong
                    ><small
                      >死亡后重进仍为幽灵。改名、换角色和普通重启均不恢复，只有更换世界
                      ID 才重置记录。</small
                    ></span
                  ></label
                >
                <p
                  v-if="runtime.hardcoreAccountDeathUnavailable"
                  class="notice"
                >
                  {{ runtime.hardcoreAccountDeathUnavailable }}
                </p>
                <p v-if="draft.hardcoreAccountDeath" class="context-note">
                  本世界已记录
                  {{ runtime.hardcoreDeadAccounts || 0 }}
                  个阵亡账号；保存启用时会再次确认。
                </p>
              </div>
              <p
                v-if="
                  draft.deathMode === 'hardcore' && runtime.hardcoreSurvival
                "
                class="notice"
              >
                {{
                  draft.hardcoreAccountDeath
                    ? "账号硬核开启后，每次死亡都会记录账号阵亡。"
                    : "当前世界使用原版硬核存活规则，可能先扣除生命上限，耗尽后才变为幽灵。"
                }}
              </p>
            </div>
          </fieldset>
        </section>
        <section class="panel rule-panel" aria-labelledby="pvp-title">
          <header class="section-title">
            <div>
              <h2 id="pvp-title" ref="pvpHeading" tabindex="-1">对战与分队</h2>
              <p>独立选择玩家之间的对战规则，需要的分队与换队选项随选随设。</p>
            </div>
          </header>
          <fieldset :disabled="busy" class="settings">
            <div class="rule-body" data-section="pvp">
              <div class="mode-grid" role="radiogroup" aria-label="PvP 规则">
                <label
                  v-for="item in pvpModes"
                  :key="item.value"
                  class="mode"
                  :class="{
                    selected: draft.pvpMode === item.value,
                    unavailable: !!optionReason(item.value),
                  }"
                  ><input
                    v-model="draft.pvpMode"
                    type="radio"
                    name="pvp-mode"
                    :value="item.value"
                    :disabled="!!optionReason(item.value)"
                  /><strong>{{ labels[item.value] }}</strong
                  ><span>{{ item.text }}</span
                  ><small v-if="optionReason(item.value)">{{
                    optionReason(item.value)
                  }}</small></label
                >
              </div>
              <p v-if="draft.pvpMode === 'inherit'" class="context-note">
                沿用服务器现有规则，不修改玩家的 PvP 开关与队伍。
              </p>
              <p v-if="draft.pvpMode === 'forced'" class="context-note">
                保存后所有玩家开启 PvP，并设为无队伍；玩家不能加入颜色队。
              </p>
              <div
                v-if="draft.pvpMode === 'randomTeams'"
                class="teams-settings"
              >
                <div class="setting-block">
                  <div class="block-heading">
                    <div>
                      <h3>哪些队伍参与？</h3>
                      <p>至少选择两队。按账号固定分配，重连或改名不会重抽。</p>
                    </div>
                    <span class="count"
                      >已选 {{ draft.enabledTeams.length }} / 5</span
                    >
                  </div>
                  <div class="enabled-teams">
                    <label
                      v-for="(name, index) in teamNames"
                      :key="name"
                      class="team-choice"
                      :class="[
                        'team-' + (index + 1),
                        { inactive: !draft.enabledTeams.includes(index + 1) },
                      ]"
                      ><input
                        v-model="draft.enabledTeams"
                        type="checkbox"
                        :value="index + 1"
                      /><span class="team-dot" aria-hidden="true"></span
                      ><span>{{ name }}</span></label
                    >
                  </div>
                  <p v-if="teamError" class="notice error" role="alert">
                    {{ teamError }}
                  </p>
                  <p class="muted">
                    停用某队时，该队在线与离线账号都会迁入启用队伍。
                  </p>
                </div>
                <div
                  class="switch-policy setting-block"
                  aria-label="玩家换队规则"
                >
                  <label class="toggle"
                    ><input
                      v-model="draft.allowPlayerTeamSwitch"
                      type="checkbox"
                      aria-label="允许玩家自行切换队伍"
                    /><span
                      ><strong>允许玩家自行切换队伍</strong
                      ><small
                        >默认锁队；管理员始终可以手动调整。开放后，玩家需在 10
                        秒内再次选择同一队伍确认。</small
                      ></span
                    ></label
                  >
                  <div
                    v-if="draft.allowPlayerTeamSwitch"
                    class="nested-settings"
                  >
                    <label class="toggle"
                      ><input
                        v-model="draft.teamSwitchCooldownEnabled"
                        type="checkbox"
                        aria-label="启用换队冷却"
                      /><span
                        ><strong>启用换队冷却</strong
                        ><small
                          >成功换队后开始计时，服务器重启后继续生效。</small
                        ></span
                      ></label
                    >
                    <label
                      v-if="draft.teamSwitchCooldownEnabled"
                      class="duration-control"
                      >冷却时长
                      <input
                        v-model.number="draft.teamSwitchCooldownMinutes"
                        type="number"
                        min="1"
                        max="10080"
                        step="1"
                        aria-label="换队冷却时长"
                      />
                      分钟 <small>1–10080 分钟</small></label
                    >
                    <p
                      v-if="switchPolicyError"
                      class="notice error"
                      role="alert"
                    >
                      {{ switchPolicyError }}
                    </p>
                  </div>
                </div>
                <details class="advanced-settings">
                  <summary>
                    <span
                      ><strong>世界重置规则</strong
                      ><small>{{
                        draft.resetRandomTeamsOnWorldChange
                          ? "换世界重新分队 · 普通重启保留"
                          : "换世界继续保留队伍"
                      }}</small></span
                    ><span class="disclosure">展开设置</span>
                  </summary>
                  <label class="toggle"
                    ><input
                      v-model="draft.resetRandomTeamsOnWorldChange"
                      type="checkbox"
                      aria-label="重开世界后重置随机分队"
                    /><span
                      ><strong>重开世界后重置随机分队</strong
                      ><small
                        >以世界 ID
                        变化为准。普通重启与重新连接保留原队伍。</small
                      ></span
                    ></label
                  >
                </details>
                <p class="context-note">
                  玩家调队、各队人数和跨队观战权限，可在「玩家与观战」中管理。
                </p>
              </div>
            </div>
          </fieldset>
        </section>
      </div>

      <section v-show="workspace === 'manage'" class="panel management-panel">
        <header class="section-title">
          <div>
            <h2 ref="managementHeading" tabindex="-1">玩家与观战</h2>
            <p>调队单独确认并立即生效；观战权限修改后点击下方保存设置。</p>
          </div>
        </header>
        <div v-if="!hasTeams" class="empty">
          <h3>先开启随机分队</h3>
          <p>保存并生效后，即可查看人数、调整玩家队伍与设置观战权限。</p>
          <button class="primary" @click="showRules('pvp')">
            前往对战与分队
          </button>
        </div>
        <template v-else>
          <div class="team-meta">
            <span
              >分队轮次 <strong>{{ snapshot.teams.generation }}</strong></span
            ><span>最近重置 {{ time(snapshot.teams.lastResetAtUtc) }}</span>
          </div>
          <div class="teams" aria-label="各队人数">
            <article
              v-for="row in snapshot.teams.rows"
              :key="row.team"
              :class="['team', 'team-' + row.team, { disabled: !row.enabled }]"
              :aria-disabled="!row.enabled"
            >
              <h3>
                <span class="team-dot" aria-hidden="true"></span
                >{{ teamNames[row.team - 1]
                }}<small v-if="!row.enabled">未启用</small>
              </h3>
              <strong>{{ row.online }} <small>在线</small></strong
              ><span>累计 {{ row.total }} 人</span>
            </article>
          </div>
          <nav class="management-tabs" aria-label="管理内容">
            <button
              :aria-current="management === 'players' ? 'page' : undefined"
              @click="management = 'players'"
            >
              玩家分队</button
            ><button
              :aria-current="management === 'spectators' ? 'page' : undefined"
              @click="management = 'spectators'"
            >
              观战权限
              <span class="count">{{ draft.spectatorAdmins.length }}</span>
            </button>
          </nav>
          <div class="search-row">
            <label class="search-label"
              ><span>查找账号</span
              ><input
                v-model="playerQuery"
                class="player-search"
                type="search"
                aria-label="搜索分队玩家"
                placeholder="玩家名称或账号 ID" /></label
            ><span class="muted"
              >{{ filteredPlayers.length }} /
              {{ snapshot.teams.players?.length || 0 }} 个账号</span
            ><button v-if="playerQuery" @click="playerQuery = ''">
              清除搜索
            </button>
          </div>
          <p v-if="managementReason" class="notice">
            {{ managementReason }}
          </p>
          <p v-if="pendingAssignments" class="notice">
            {{ pendingAssignments }}
            个调队选择尚未确认。请点击对应玩家的「调整」，或<button
              @click="playerChanges = {}"
            >
              取消调队选择
            </button>
          </p>
          <section
            v-show="management === 'players'"
            class="player-management"
            aria-label="手动管理分队玩家"
          >
            <p class="context-note">
              选择新队伍后点击「调整」，确认后立即生效。离线账号在下次登录时应用。
            </p>
            <p v-if="!snapshot.teams.players?.length" class="empty">
              暂无已分队账号，玩家登录并完成分队后会出现在这里。
            </p>
            <p v-else-if="!filteredPlayers.length" class="empty">
              没有匹配的分队玩家，请尝试其他名称或账号 ID。
            </p>
            <div v-else class="player-list">
              <article
                v-for="player in visiblePlayers"
                :key="player.accountId"
                class="player-row"
              >
                <div class="player-name">
                  <strong>{{ player.name }}</strong
                  ><small
                    >账号 #{{ player.accountId }} ·
                    {{ player.online ? "在线" : "离线" }}</small
                  >
                </div>
                <span :class="['player-team', 'team-' + player.team]"
                  ><span class="team-dot" aria-hidden="true"></span
                  >{{ teamNames[player.team - 1] }}</span
                ><select
                  :aria-label="'调整 ' + player.name + ' 的队伍'"
                  :value="selectedTeam(player)"
                  :disabled="!canManagePlayers"
                  @change="chooseTeam(player, $event)"
                >
                  <option
                    v-for="team in snapshot.config.enabledTeams || [
                      1, 2, 3, 4, 5,
                    ]"
                    :key="team"
                    :value="team"
                  >
                    {{ teamNames[team - 1] }}
                  </option></select
                ><button
                  :disabled="
                    !canManagePlayers || selectedTeam(player) === player.team
                  "
                  @click="requestAssign(player)"
                >
                  调整
                </button>
              </article>
            </div>
          </section>
          <section
            v-show="management === 'spectators'"
            class="spectator-admins"
            aria-label="观战管理员名单"
          >
            <p class="context-note">
              勾选后可观战任意队伍，不改变该账号的分队。未勾选的玩家只能观战本队。
            </p>
            <p v-if="!snapshot.teams.players?.length" class="empty">
              暂无可管理账号，玩家登录并完成分队后会出现在这里。
            </p>
            <p v-else-if="!filteredPlayers.length" class="empty">
              没有匹配的账号，清除搜索可查看全部玩家。
            </p>
            <div v-else class="admin-list">
              <label
                v-for="player in visiblePlayers"
                :key="player.accountId"
                class="admin-row"
                ><input
                  type="checkbox"
                  :checked="draft.spectatorAdmins.includes(player.accountId)"
                  :disabled="busy"
                  @change="setSpectatorAdmin(player, $event)"
                /><span
                  ><strong>{{ player.name }}</strong
                  ><small
                    >账号 #{{ player.accountId }} ·
                    {{ player.online ? "在线" : "离线" }}</small
                  ></span
                ><em>{{
                  draft.spectatorAdmins.includes(player.accountId)
                    ? "可观战所有队伍"
                    : "仅可观战本队"
                }}</em></label
              >
            </div>
          </section>
          <nav
            v-if="pageCount > 1"
            class="pagination"
            aria-label="玩家列表分页"
          >
            <button :disabled="playerPage === 1" @click="playerPage--">
              上一页</button
            ><span
              >{{ playerPage }} / {{ pageCount }} 页 · 每页
              {{ pageSize }} 人</span
            ><button :disabled="playerPage === pageCount" @click="playerPage++">
              下一页
            </button>
          </nav>
          <details v-if="management === 'players'" class="reset-details">
            <summary>重置整轮分队 <span>影响所有已分队账号</span></summary>
            <p>
              在线玩家立即重新分配；离线玩家下次登录分配。此操作不会清除硬核阵亡记录。
            </p>
            <button
              class="danger-button"
              :disabled="!canReset || !!pendingAssignments"
              @click="requestReset"
            >
              手动重置随机分队
            </button>
            <p v-if="dirty" class="muted">请先保存设置，再手动重置分队。</p>
          </details>
        </template>
      </section>

      <div v-if="validationIssues.length" class="notice error" role="alert">
        <p v-for="issue in validationIssues" :key="issue.text">
          {{ issue.text }}
        </p>
      </div>
      <section
        v-if="automaticChanges.length"
        class="notice automatic-setup"
        aria-label="自动同步的服务器设置"
      >
        <strong>保存时自动处理服务器依赖</strong>
        <p>{{ automaticSummary }}</p>
        <details>
          <summary>查看自动调整项</summary>
          <ul>
            <li v-for="row in automaticChanges" :key="row.key">
              {{ row.title }}：{{ settingValue(row.before) }} →
              {{ settingValue(row.value) }}
              <small>（{{ row.file }} · {{ row.key }}）</small>
            </li>
          </ul>
          <p>
            与玩法一起写入配置并重新加载到内存，无需手动修改或重启。开启 SSC
            会加载服务器角色；切回“不接管”会保留这些服务器设置。
          </p>
        </details>
      </section>
      <footer class="savebar">
        <div class="save-state" role="status">
          <strong>{{
            saving
              ? "正在处理…"
              : uncertain
                ? "操作结果待确认"
                : needsSave
                  ? "有未保存修改"
                  : message || "设置已同步"
          }}</strong
          ><small>{{
            dirty ? "修改后直接保存，即时生效" : "仅影响当前选择的服务器"
          }}</small>
        </div>
        <div class="save-actions">
          <button v-if="dirty" :disabled="busy" @click="reload">
            放弃修改
          </button>
          <button
            class="primary"
            :disabled="
              busy ||
              !needsSave ||
              !!pendingAssignments ||
              !!validationIssues.length
            "
            @click="requestSave"
          >
            {{ saving ? "保存中…" : "保存设置" }}
          </button>
        </div>
      </footer>
      <p v-if="workspace === 'rules' && pendingAssignments" class="notice">
        还有未确认的调队选择。<button @click="openManagement()">
          返回处理
        </button>
      </p>
      <div v-if="uncertain" class="notice operation" role="alert">
        <span>操作结果尚待确认，请先核对；重试会沿用同一操作编号。</span
        ><button :disabled="saving" @click="checkOperation">核对结果</button
        ><button :disabled="saving" @click="submit(uncertain.kind, uncertain)">
          重试原操作
        </button>
      </div>
    </template>
    <UiModal
      v-if="confirmation"
      :title="
        confirmation.kind === 'reset'
          ? '确认重置整轮分队'
          : confirmation.kind === 'assign'
            ? '确认调整玩家队伍'
            : '确认修改玩法'
      "
      @close="confirmation = null"
      ><p class="confirm-text">{{ confirmation.text }}</p>
      <p
        v-if="confirmation.kind === 'save' && automaticChanges.length"
        class="notice"
      >
        同时自动同步并落盘：{{ automaticSummary }}。
      </p>
      <div class="confirm-actions">
        <button @click="confirmation = null">取消</button
        ><button
          class="primary"
          @click="submit(confirmation.kind, null, confirmation.payload)"
        >
          确认
        </button>
      </div></UiModal
    >
  </main>
</template>

<style scoped>
.gameplay-page {
  max-width: 1120px;
  margin: 0 auto;
  padding: 24px;
  color: var(--text);
  font-size: 14px;
  line-height: 1.6;
}
.gameplay-page *,
.confirm-actions * {
  box-sizing: border-box;
}
h1,
h2,
h3,
p {
  margin: 0;
}
h1 {
  font-size: 25px;
  letter-spacing: -0.5px;
}
h2 {
  font-size: 19px;
  line-height: 1.5;
}
h3 {
  font-size: 14px;
}
.heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 20px;
}
.heading p,
.section-title p,
.block-heading p {
  color: var(--muted);
  font-size: 13px;
  margin-top: 5px;
}
button,
input,
select {
  font: inherit;
}
button {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 9px 14px;
  background: var(--surface-solid);
  color: var(--text);
  font-size: 13px;
  cursor: pointer;
  line-height: 1.5;
}
button:hover:not(:disabled) {
  border-color: var(--accent);
}
button:disabled {
  color: var(--muted);
  background: var(--surface-raised);
  cursor: not-allowed;
  box-shadow: none;
}
button.primary {
  background: var(--primary);
  border-color: var(--primary);
  color: #fff;
}
button.primary:disabled {
  background: var(--surface-raised);
  border-color: var(--border);
  color: var(--muted);
}
button:focus-visible,
input:focus-visible,
select:focus-visible,
summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
h2:focus {
  outline: none;
}
input[type="checkbox"],
input[type="radio"] {
  accent-color: var(--primary);
  width: 17px;
  height: 17px;
  flex-shrink: 0;
  margin: 3px 0 0;
}
input[type="number"],
input[type="search"],
select {
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 9px 10px;
  color: var(--text);
  background: var(--input);
  min-width: 0;
}
.live-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 24px;
  justify-content: space-between;
  align-items: center;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 18px;
  background: var(--surface);
  margin-bottom: 16px;
}
.world-label,
.live-rules {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  font-size: 12px;
  color: var(--muted);
}
.world-label strong {
  color: var(--text);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.live-rules strong {
  font-weight: 500;
  color: var(--text);
}
.live-dot,
.draft-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  display: inline-block;
  flex-shrink: 0;
}
.draft-dot {
  background: var(--warn);
}
.workspaces,
.management-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0 0 18px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
}
.workspaces button,
.management-tabs button {
  display: flex;
  gap: 8px;
  align-items: center;
  background: transparent;
  border-color: transparent;
  color: var(--muted);
}
.workspaces button[aria-current],
.management-tabs button[aria-current] {
  background: color-mix(in srgb, var(--primary) 12%, transparent);
  color: var(--accent);
  font-weight: 600;
}
.count {
  display: inline-block;
  border-radius: 5px;
  padding: 1px 6px;
  font-size: 11px;
  color: var(--muted);
  background: var(--surface-raised);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  font-weight: 400;
}
.rule-workspace {
  display: grid;
  gap: 18px;
}
.automatic-setup p {
  margin: 6px 0;
}
.automatic-setup ul {
  margin: 8px 0;
  padding-left: 20px;
}
.automatic-setup li {
  margin: 6px 0;
  overflow-wrap: anywhere;
}
.panel {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 24px;
  background: var(--surface);
  margin-bottom: 16px;
  min-width: 0;
}
.section-title {
  margin-bottom: 22px;
}
.section-title .eyebrow {
  color: var(--accent);
  font-size: 11px;
  margin: 0 0 6px;
}
.settings {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.mode {
  position: relative;
  padding: 17px 36px 17px 16px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  border: 1px solid var(--border);
  border-radius: 9px;
  cursor: pointer;
  min-width: 0;
  transition:
    background-color 0.16s,
    border-color 0.16s;
}
.mode input {
  position: absolute;
  right: 12px;
  top: 16px;
}
.mode strong {
  font-size: 14px;
}
.mode span,
.mode small {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.7;
}
.mode.selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--primary) 9%, transparent);
}
.mode.unavailable {
  cursor: not-allowed;
}
.mode small {
  color: var(--warn);
}
.context-note,
.muted {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.8;
}
.context-note {
  margin: 16px 0;
}
.setting-block {
  margin-top: 22px;
  border-top: 1px solid var(--border);
  padding-top: 20px;
}
.setting-block > .context-note:first-child {
  margin-top: 0;
}
.toggle {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  font-size: 13px;
  cursor: pointer;
}
.toggle strong {
  font-weight: 600;
}
.toggle small {
  display: block;
  margin-top: 4px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.8;
}
.toggle > span {
  min-width: 0;
}
.retention-controls {
  margin-top: 16px;
}
.drop-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.drop-category {
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.drop-category .muted {
  margin-top: 4px;
}
.drop-inputs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 14px;
}
.drop-inputs label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--muted);
  font-size: 12px;
}
.drop-inputs input {
  width: 100%;
}
.rule-example {
  color: var(--accent);
  background: color-mix(in srgb, var(--primary) 8%, transparent);
  padding: 10px;
  border-radius: 6px;
  font-size: 12px;
  margin-top: 14px;
}
details {
  font-size: 13px;
}
summary {
  cursor: pointer;
  color: var(--muted);
  padding: 12px 0;
}
details p {
  margin: 8px 0 12px;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.8;
}
.help-details {
  margin-top: 10px;
}
.block-heading {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
  margin-bottom: 14px;
}
.enabled-teams {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.team-choice {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--accent);
  background: color-mix(in srgb, var(--primary) 7%, transparent);
  border-radius: 8px;
  padding: 10px 14px;
  cursor: pointer;
  font-size: 13px;
}
.team-choice.inactive {
  border-color: var(--border);
  background: transparent;
  color: var(--muted);
}
.team-choice input {
  margin: 0;
}
.team-dot {
  width: 8px;
  height: 8px;
  display: inline-block;
  background: var(--team);
  border-radius: 50%;
  flex-shrink: 0;
}
.team-1 {
  --team: #d65a70;
}
.team-2 {
  --team: #38a879;
}
.team-3 {
  --team: #5584dc;
}
.team-4 {
  --team: #c6a136;
}
.team-5 {
  --team: #b968b3;
}
.enabled-teams + .muted {
  margin-top: 10px;
}
.nested-settings {
  margin: 16px 0 0 28px;
  border-left: 2px solid var(--border);
  padding-left: 18px;
}
.duration-control {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
  margin-top: 14px;
}
.duration-control input {
  width: 80px;
}
.duration-control small {
  color: var(--muted);
}
.advanced-settings {
  margin-top: 22px;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}
.advanced-settings summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 0;
}
.advanced-settings summary strong {
  color: var(--text);
}
.advanced-settings summary small {
  display: block;
  margin-top: 3px;
  font-size: 12px;
}
.advanced-settings .toggle {
  margin-bottom: 18px;
}
.disclosure {
  flex-shrink: 0;
  font-size: 12px;
}
.advanced-settings[open] .disclosure {
  font-size: 0;
}
.advanced-settings[open] .disclosure::after {
  content: "收起设置";
  font-size: 12px;
}
.team-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  color: var(--muted);
  font-size: 12px;
  margin-bottom: 12px;
}
.teams {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 24px;
}
.team {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.team.disabled {
  opacity: 0.6;
}
.team h3 {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
}
.team > strong {
  font-size: 22px;
  font-variant-numeric: tabular-nums;
}
.team small,
.team > span {
  font-size: 11px;
  color: var(--muted);
  font-weight: 400;
}
.search-row {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 14px;
}
.search-label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
  flex: 1 1 200px;
  max-width: 360px;
}
.search-row > .muted {
  padding-bottom: 8px;
}
.player-search {
  width: 100%;
}
.player-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 75px 130px auto;
  align-items: center;
  gap: 14px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}
.player-list,
.admin-list {
  border-top: 1px solid var(--border);
}
.player-name,
.admin-row > span {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}
.player-name strong,
.admin-row strong {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.player-name small,
.admin-row small {
  color: var(--muted);
  font-size: 11px;
}
.player-team {
  display: flex;
  gap: 7px;
  align-items: center;
  font-size: 12px;
}
.player-row select {
  width: 100%;
  font-size: 13px;
}
.admin-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
}
.admin-row em {
  color: var(--muted);
  font-size: 12px;
  font-style: normal;
}
.pagination {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 14px;
  font-size: 12px;
  color: var(--muted);
  margin-top: 16px;
}
.reset-details {
  margin-top: 24px;
  border-top: 1px solid var(--border);
}
.reset-details summary {
  color: var(--danger);
}
.reset-details summary span {
  color: var(--muted);
  font-size: 12px;
  margin-left: 8px;
}
.danger-button {
  color: var(--danger);
}
.savebar {
  position: sticky;
  bottom: 12px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 18px;
  box-shadow: var(--shadow-sm);
}
.save-state {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.save-state strong {
  font-size: 12px;
  font-weight: 500;
}
.save-state small {
  color: var(--muted);
  font-size: 11px;
}
.save-actions,
.confirm-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
.save-actions button {
  white-space: nowrap;
}
.notice {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px 14px;
  font-size: 12px;
  line-height: 1.8;
  margin: 14px 0;
  background: var(--surface);
}
.notice.error {
  border-left: 3px solid var(--danger);
}
.notice button {
  margin-left: 8px;
  padding: 5px 10px;
}
.empty {
  padding: 32px 12px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
}
.empty p {
  margin: 8px 0 16px;
}
.confirm-text {
  font-size: 14px;
  line-height: 1.9;
}
.confirm-actions {
  margin-top: 24px;
}
.operation {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
@media (max-width: 760px) {
  .gameplay-page {
    padding: 16px 12px;
  }
  .panel {
    padding: 18px;
  }
  .live-rules {
    gap: 6px 12px;
  }
  .mode-grid {
    grid-template-columns: 1fr;
    gap: 9px;
  }
  .mode {
    padding: 13px 38px 13px 14px;
    gap: 4px;
  }
  .mode input {
    top: 13px;
  }
  .drop-grid {
    grid-template-columns: 1fr;
  }
  .teams {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .savebar {
    flex-wrap: wrap;
    padding: 12px;
    gap: 10px;
  }
  .save-actions {
    margin-left: auto;
  }
  .player-row {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
  }
  .player-team {
    justify-self: end;
  }
  .player-row select {
    grid-column: 1;
  }
  .admin-row {
    grid-template-columns: 18px minmax(0, 1fr);
  }
  .admin-row em {
    grid-column: 2;
  }
  .pagination {
    justify-content: center;
    gap: 8px;
  }
  .nested-settings {
    margin-left: 8px;
    padding-left: 14px;
  }
}
@media (max-width: 440px) {
  .heading h1 {
    font-size: 22px;
  }
  .heading p {
    max-width: 220px;
  }
  .heading button {
    padding: 8px 10px;
    white-space: nowrap;
  }
  .section-title {
    margin-bottom: 16px;
  }
  h2 {
    font-size: 17px;
  }
  .panel {
    padding: 16px;
  }
  .enabled-teams {
    gap: 8px;
  }
  .team-choice {
    padding: 9px 11px;
  }
  .save-actions {
    width: 100%;
    display: flex;
  }
  .save-actions .primary {
    flex: 1;
  }
  .save-state small {
    display: none;
  }
  .advanced-settings summary {
    align-items: flex-start;
  }
  .disclosure {
    font-size: 11px;
  }
  .team {
    padding: 9px;
  }
  .team > strong {
    font-size: 19px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mode {
    transition: none;
  }
}
</style>
