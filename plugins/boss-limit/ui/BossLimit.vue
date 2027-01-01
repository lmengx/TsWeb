<script setup>
import { cloneJson } from "../../../client/core/clone-json.js";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useHost, useDirtyGuard } from "@tsweb/client";
import BossIcon from "./BossIcon.vue";

const host = useHost();
const tab = ref("summon"),
  draft = ref(null),
  baseline = ref(""),
  runtime = ref({});
const bossNames = ref([]),
  scheduleStatus = ref([]),
  battle = ref(null);
const loading = ref(false),
  saving = ref(false),
  error = ref(""),
  statusError = ref(""),
  message = ref("");
const query = ref(""),
  policy = ref("all"),
  group = ref("all");
const adding = ref({ name: "", day: 2, time: "12:00" }),
  releasing = ref("");
const tabs = [
  { id: "summon", label: "召唤策略", icon: "sword" },
  { id: "time", label: "时间解锁", icon: "clock" },
  { id: "prevention", label: "防逃课", icon: "ghost" },
];
const modeDescriptions = {
  disabled: "遵循游戏原有条件",
  playerlimit: "达到人数后开放首杀",
  killrequired: "仅允许重复挑战",
};
const modeIcons = {
  disabled: "bolt",
  playerlimit: "users",
  killrequired: "shield",
};
const bossArt = {
  史莱姆王: "King_Slime.png",
  克苏鲁之眼: "Eye_of_Cthulhu.png",
  世界吞噬者: "Eater_of_Worlds.webp",
  克苏鲁之脑: "Brain_of_Cthulhu.png",
  蜂后: "QueenBee.png",
  巨鹿: "Deerclops.png",
  骷髅王: "Skeletron.png",
  血肉墙: "Wall_of_Flesh.png",
  史莱姆皇后: "Queen_Slime.png",
  毁灭者: "The_Destroyer.png",
  机械骷髅王: "Skeletron_Prime.png",
  双子魔眼: "The_Twins.png",
  世纪之花: "Plantera.png",
  石巨人: "Golem.png",
  猪龙鱼公爵: "Duke_Fishron.png",
  光之女皇: "Empress_of_Light.png",
  拜月教教徒: "Lunatic_Cultist.png",
  月亮领主: "Moon_Lord.png",
  哀木: "Mourning_Wood.png",
  南瓜王: "Pumpking.png",
  常绿尖叫怪: "Everscream.png",
  圣诞坦克: "Santa_NK1.png",
  冰雪女王: "Ice_Queen.png",
  荷兰飞盗船: "Flying_Dutchman.png",
  火星飞碟: "Martian_Saucer.png",
};
const failedArt = ref(new Set());
function artFailed(name) {
  failedArt.value.add(name);
}
const serverName = computed(
  () =>
    host.state.servers?.find((s) => s.id === host.state.serverId)?.name ||
    "当前服务器",
);
let generation = 0,
  readController,
  saveController,
  statusController,
  poll;
const dirty = computed(
  () => draft.value && JSON.stringify(draft.value) !== baseline.value,
);
useDirtyGuard(() => dirty.value);
const modes = [
  {
    value: "disabled",
    label: "不限制",
    hint: "按游戏原有条件召唤。手动许可和时间锁仍分别生效。",
  },
  {
    value: "playerlimit",
    label: "按在线人数",
    hint: "仅限制尚未击败的 Boss；已击败过的 Boss 可再次召唤。",
  },
  {
    value: "killrequired",
    label: "需击败过",
    hint: "普通玩家只能再次召唤已击败过的 Boss。",
  },
];
const modeHint = computed(
  () => modes.find((m) => m.value === draft.value?.bossLimitMode)?.hint,
);
const labels = { auto: "按规则", allow: "允许", deny: "禁止" };
const filtered = computed(() =>
  (draft.value?.summonRules || []).filter(
    (r) =>
      r.name.includes(query.value.trim()) &&
      (policy.value === "all" || r.policy === policy.value) &&
      (group.value === "all" ||
        bossNames.value.includes(r.name) === (group.value === "main")),
  ),
);
const overrides = computed(
  () => draft.value?.summonRules.filter((r) => r.policy !== "auto").length || 0,
);

function accept(result) {
  draft.value = cloneJson(result.config);
  baseline.value = JSON.stringify(draft.value);
  runtime.value = result.runtime;
  bossNames.value = result.bossNames;
  scheduleStatus.value = result.scheduleStatus || [];
  if (!adding.value.name) adding.value.name = result.bossNames[0] || "";
}
async function load() {
  const current = ++generation;
  readController?.abort();
  saveController?.abort();
  statusController?.abort();
  statusController = null;
  readController = new AbortController();
  loading.value = true;
  saving.value = false;
  error.value = "";
  message.value = "";
  battle.value = null;
  if (!host.state.serverId) {
    draft.value = null;
    baseline.value = "";
    loading.value = false;
    return;
  }
  try {
    const result = await host.api("/api/boss-limit/config", {
      signal: readController.signal,
    });
    if (current === generation) accept(result);
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) loading.value = false;
  }
  if (current === generation && draft.value && tab.value === "prevention")
    refreshStatus();
}
async function reload() {
  if (dirty.value && !confirm("当前修改尚未保存，确认重新读取？")) return;
  await load();
}
async function save() {
  if (!draft.value || saving.value || loading.value) return;
  const current = generation;
  // 保存中禁止编辑，避免确认旧快照时覆盖用户的新草稿。
  const config = cloneJson(draft.value);
  saveController = new AbortController();
  saving.value = true;
  error.value = "";
  message.value = "";
  try {
    const result = await host.api("/api/boss-limit/config", {
      method: "POST",
      json: { config },
      signal: saveController.signal,
    });
    if (current !== generation) return;
    accept(result);
    message.value = "已保存并生效";
    if (tab.value === "prevention") refreshStatus();
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) saving.value = false;
  }
}
function bulk(value) {
  if (
    !filtered.value.length ||
    !confirm(
      `将筛选到的 ${filtered.value.length} 位 Boss 设为「${labels[value]}」？保存后生效。`,
    )
  )
    return;
  for (const rule of filtered.value) rule.policy = value;
}
function addSchedule() {
  if (draft.value.timeSchedule.some((s) => s.name === adding.value.name)) {
    error.value = "该 Boss 已有解锁计划，请修改原计划";
    return;
  }
  if (
    !Number.isInteger(adding.value.day) ||
    adding.value.day < 1 ||
    adding.value.day > 3650 ||
    !adding.value.time
  ) {
    error.value = "请填写有效的天数和时间";
    return;
  }
  draft.value.timeSchedule.push({ ...adding.value });
  error.value = "";
}
function scheduleLabel(name) {
  if (!draft.value.timeLockEnabled) return "未启用";
  if (dirty.value) return "保存后更新";
  const s = scheduleStatus.value.find((s) => s.name === name);
  return s?.unlocked ? "已解锁" : s?.unlockAt ? `${s.unlockAt} 解锁` : "待计算";
}
async function refreshStatus() {
  if (
    !host.state.serverId ||
    tab.value !== "prevention" ||
    statusController ||
    loading.value ||
    !draft.value
  )
    return;
  const current = generation,
    controller = new AbortController();
  statusController = controller;
  try {
    const result = await host.api("/api/boss-limit/status", {
      signal: controller.signal,
    });
    if (current === generation && !controller.signal.aborted) {
      battle.value = result.battle;
      statusError.value = "";
    }
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      statusError.value = err.message;
  } finally {
    if (statusController === controller) statusController = null;
  }
}
async function release(player) {
  if (releasing.value || !confirm(`立即解除 ${player} 的幽灵状态？`)) return;
  const current = generation,
    controller = new AbortController();
  releasing.value = player;
  saveController = controller;
  try {
    await host.api("/api/boss-limit/release", {
      method: "POST",
      json: { player },
      signal: controller.signal,
    });
    if (current === generation) {
      message.value = "已解除幽灵状态";
      statusController?.abort();
      statusController = null;
      await refreshStatus();
    }
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      statusError.value = err.message;
  } finally {
    if (current === generation) releasing.value = "";
  }
}
watch(tab, (value) => {
  if (value === "prevention") refreshStatus();
});
watch(
  () => host.state.serverId,
  () => {
    draft.value = null;
    baseline.value = "";
    runtime.value = {};
    statusError.value = "";
    releasing.value = "";
    statusController?.abort();
    statusController = null;
    load();
  },
  { flush: "sync" },
);
onMounted(() => {
  load();
  poll = setInterval(refreshStatus, 10000);
});
onUnmounted(() => {
  generation++;
  clearInterval(poll);
  readController?.abort();
  saveController?.abort();
  statusController?.abort();
});
</script>

<template>
  <main class="boss-page">
    <header class="page-heading">
      <div class="page-identity">
        <div class="page-emblem"><BossIcon name="sword" /></div>
        <div>
          <h1>Boss 限制</h1>
          <p>掌握挑战节奏，让每一次首杀都有准备。</p>
        </div>
      </div>
      <div class="save-actions">
        <span v-if="dirty" class="save-state unsaved"
          ><i></i>有未保存的修改</span
        >
        <span v-else-if="message" class="save-state saved" role="status"
          ><BossIcon name="check" />{{ message }}</span
        >
        <span v-else class="save-state server-name"
          ><i></i>{{ serverName }}</span
        >
        <button
          class="quiet-button"
          type="button"
          :disabled="loading || saving || !!releasing"
          @click="reload"
        >
          <BossIcon name="refresh" /><span>重新读取</span>
        </button>
        <button
          class="primary"
          type="button"
          :disabled="!dirty || saving || loading || !!releasing"
          @click="save"
        >
          <BossIcon name="check" />{{ saving ? "保存中…" : "保存设置" }}
        </button>
      </div>
    </header>
    <nav class="boss-tabs" role="tablist" aria-label="Boss 限制设置">
      <button
        v-for="item in tabs"
        :id="'boss-tab-' + item.id"
        :key="item.id"
        type="button"
        role="tab"
        :aria-selected="tab === item.id"
        :aria-controls="'boss-panel-' + item.id"
        :class="{ active: tab === item.id }"
        @click="tab = item.id"
      >
        <BossIcon :name="item.icon" />{{ item.label
        }}<span
          v-if="item.id === 'time' && draft?.timeLockEnabled"
          class="tab-dot"
        ></span>
      </button>
    </nav>
    <div v-if="error" class="error" role="alert">
      <BossIcon name="info" /><span>{{ error }}</span
      ><button v-if="!draft" type="button" @click="load">重试</button>
    </div>
    <p v-if="loading" class="empty" role="status">正在读取 Boss 设置…</p>
    <p v-else-if="!host.state.serverId" class="empty">请先选择一台服务器。</p>
    <fieldset
      v-else-if="draft"
      :disabled="saving || !!releasing"
      class="editor"
    >
      <section
        v-if="tab === 'summon'"
        id="boss-panel-summon"
        role="tabpanel"
        aria-labelledby="boss-tab-summon"
      >
        <div class="panel mode-panel">
          <div class="section-intro">
            <span class="section-kicker">全局规则</span>
            <h2>如何开放挑战</h2>
            <p>
              为跟随默认规则的 Boss<br class="desktop-break" />设置召唤条件。
            </p>
          </div>
          <div class="mode-content">
            <div class="mode-options" role="group" aria-label="默认召唤规则">
              <button
                v-for="mode in modes"
                :key="mode.value"
                type="button"
                :aria-label="mode.label"
                :aria-pressed="draft.bossLimitMode === mode.value"
                :class="{ selected: draft.bossLimitMode === mode.value }"
                @click="draft.bossLimitMode = mode.value"
              >
                <span class="mode-top"
                  ><BossIcon :name="modeIcons[mode.value]" /><span
                    class="mode-radio"
                    ><BossIcon
                      v-if="draft.bossLimitMode === mode.value"
                      name="check" /></span
                ></span>
                <strong>{{ mode.label }}</strong
                ><small>{{ modeDescriptions[mode.value] }}</small>
              </button>
            </div>
            <div class="mode-detail">
              <p><BossIcon name="info" />{{ modeHint }}</p>
              <label
                v-if="draft.bossLimitMode === 'playerlimit'"
                class="inline-number"
                >最低在线
                <span class="number-unit"
                  ><input
                    v-model.number="draft.bossLimitMinPlayers"
                    type="number"
                    min="1"
                    max="999"
                    aria-label="最低在线人数"
                  /><span>人</span></span
                ></label
              >
            </div>
          </div>
        </div>
        <div class="panel rules-panel">
          <div class="section-heading">
            <div>
              <h2>
                Boss 召唤许可
                <span class="count">{{ draft.summonRules.length }}</span>
              </h2>
              <p>为个别 Boss 指定例外，不影响其他挑战。</p>
            </div>
            <span class="override-badge"
              ><i></i
              >{{
                overrides ? overrides + " 项独立设置" : "全部跟随全局规则"
              }}</span
            >
          </div>
          <div class="filters">
            <div class="search-field">
              <BossIcon name="search" /><input
                v-model="query"
                type="search"
                aria-label="搜索 Boss"
                placeholder="搜索 Boss…"
              />
            </div>
            <select v-model="group" aria-label="Boss 分类">
              <option value="all">全部 Boss</option>
              <option value="main">主线 Boss</option>
              <option value="event">事件 Boss</option>
            </select>
            <select v-model="policy" aria-label="筛选召唤策略">
              <option value="all">全部策略</option>
              <option
                v-for="(label, value) in labels"
                :key="value"
                :value="value"
              >
                {{ label }}
              </option>
            </select>
          </div>
          <div class="bulk-row">
            <span>共 {{ filtered.length }} 位 Boss</span>
            <div>
              <span>批量设为</span
              ><button
                v-for="(label, value) in labels"
                :key="value"
                type="button"
                :disabled="!filtered.length"
                @click="bulk(value)"
              >
                {{ label }}
              </button>
            </div>
          </div>
          <div class="rules-table">
            <div
              v-for="rule in filtered"
              :key="rule.name"
              class="rule-row"
              :data-policy="rule.policy"
            >
              <div class="boss-name">
                <div class="boss-avatar">
                  <img
                    v-if="bossArt[rule.name] && !failedArt.has(rule.name)"
                    :src="
                      '/plugins/data-items/client/img/Boss/' +
                      bossArt[rule.name]
                    "
                    alt=""
                    loading="lazy"
                    @error="artFailed(rule.name)"
                  /><BossIcon v-else name="sword" />
                </div>
                <div>
                  <strong>{{ rule.name }}</strong>
                </div>
              </div>
              <div
                class="rule-policy"
                role="group"
                :aria-label="rule.name + '召唤策略'"
              >
                <button
                  v-for="(label, value) in labels"
                  :key="value"
                  type="button"
                  :aria-pressed="rule.policy === value"
                  :class="[value, { selected: rule.policy === value }]"
                  @click="rule.policy = value"
                >
                  {{ label }}
                </button>
              </div>
            </div>
            <p v-if="!filtered.length" class="empty">
              没有匹配的 Boss，试试其他名称或筛选条件。
            </p>
          </div>
          <div class="rules-footer">
            <p>
              <BossIcon
                name="info"
              />允许：跳过全部限制<span>·</span>禁止：同时阻止自然生成
            </p>
          </div>
        </div>
      </section>
      <section
        v-else-if="tab === 'time'"
        id="boss-panel-time"
        role="tabpanel"
        aria-labelledby="boss-tab-time"
      >
        <div class="panel time-overview">
          <div class="section-heading">
            <div class="feature-heading">
              <span class="feature-icon"><BossIcon name="clock" /></span>
              <div>
                <h2>按时间解锁</h2>
                <p>给首杀留一点期待，按开服日程逐步开放。</p>
              </div>
            </div>
            <label class="toggle"
              ><input
                v-model="draft.timeLockEnabled"
                type="checkbox"
                aria-label="按时间解锁"
              /><span>{{
                draft.timeLockEnabled ? "已开启" : "已关闭"
              }}</span></label
            >
          </div>
          <div class="time-settings">
            <label
              >开服时间<input
                v-model="draft.serverStartTime"
                type="datetime-local"
                step="1"
            /></label>
            <div class="world-info">
              <span>当前地图 ID</span
              ><strong>{{ runtime.worldId || "待记录" }}</strong>
            </div>
            <label class="check-line"
              ><input
                v-model="draft.blockLockedBossSpawn"
                type="checkbox"
              />阻止未解锁 Boss 召唤与自然生成</label
            >
          </div>
          <p class="helper">开服当天为第 1 天，更换地图后自动重置开服时间。</p>
          <p v-if="!draft.timeLockEnabled" class="hint">
            <BossIcon name="info" />时间锁未开启。计划会保留，开启后生效。
          </p>
        </div>
        <div class="panel schedule-panel">
          <div class="section-heading">
            <div>
              <h2>
                解锁日程
                <span class="count">{{ draft.timeSchedule.length }}</span>
              </h2>
              <p>每位 Boss 一条计划，按日期和时间开放。</p>
            </div>
          </div>
          <div class="schedule-list">
            <div
              v-for="(item, index) in draft.timeSchedule"
              :key="item.name"
              class="schedule-row"
            >
              <div class="schedule-name">
                <span class="schedule-number">{{
                  String(index + 1).padStart(2, "0")
                }}</span>
                <div>
                  <strong>{{ item.name }}</strong
                  ><small>{{ scheduleLabel(item.name) }}</small>
                </div>
              </div>
              <label
                >第
                <input
                  v-model.number="item.day"
                  type="number"
                  min="1"
                  max="3650"
                  :aria-label="item.name + '解锁天数'"
                />
                天</label
              >
              <input
                v-model="item.time"
                type="time"
                :aria-label="item.name + '解锁时间'"
              />
              <button
                class="remove-button"
                type="button"
                :aria-label="'删除' + item.name + '解锁计划'"
                @click="draft.timeSchedule.splice(index, 1)"
              >
                删除
              </button>
            </div>
            <p v-if="!draft.timeSchedule.length" class="empty">
              还没有解锁计划，从下方添加第一位 Boss。
            </p>
          </div>
          <div class="add-schedule">
            <select v-model="adding.name" aria-label="新增计划 Boss">
              <option v-for="name in bossNames" :key="name" :value="name">
                {{ name }}
              </option></select
            ><label
              >第
              <input
                v-model.number="adding.day"
                type="number"
                min="1"
                max="3650"
                aria-label="新增计划天数"
              />
              天</label
            ><input
              v-model="adding.time"
              type="time"
              aria-label="新增计划时间"
            /><button
              type="button"
              :disabled="draft.timeSchedule.length >= bossNames.length"
              @click="addSchedule"
            >
              <BossIcon name="plus" />添加计划
            </button>
          </div>
        </div>
      </section>
      <section
        v-else
        id="boss-panel-prevention"
        role="tabpanel"
        aria-labelledby="boss-tab-prevention"
      >
        <div class="prevention-grid">
          <div class="panel ghost-panel">
            <div class="section-heading">
              <div class="feature-heading">
                <span class="feature-icon"><BossIcon name="ghost" /></span>
                <div>
                  <h2>死亡幽灵</h2>
                  <p>让每次阵亡都有代价</p>
                </div>
              </div>
              <label class="toggle"
                ><input
                  v-model="draft.quitLimitEnabled"
                  type="checkbox"
                  :disabled="!runtime.sscEnabled && !draft.quitLimitEnabled"
                  aria-label="死亡幽灵模式"
                /><span>{{
                  draft.quitLimitEnabled ? "已开启" : "已关闭"
                }}</span></label
              >
            </div>
            <p class="feature-description">
              参战玩家阵亡后进入幽灵状态，退出重进也不会跳过等待。
            </p>
            <div class="respawn-block">
              <label class="respawn-setting"
                >幽灵复活倒计时<span class="number-unit"
                  ><input
                    v-model.number="draft.ghostRespawnSeconds"
                    type="number"
                    min="1"
                    max="3600"
                    aria-label="幽灵复活倒计时"
                  /><span>秒</span></span
                ></label
              >
              <p>默认 60 秒 · 可设置 1～3600 秒</p>
            </div>
            <p v-if="!runtime.sscEnabled" class="hint">
              <BossIcon name="info" />需要先在游戏服启用
              SSC（服务器端角色），才能开启死亡幽灵模式。
            </p>
            <p v-else class="helper">
              关闭并保存后，立即释放所有等待中的幽灵。
            </p>
          </div>
          <div class="panel compensation-panel">
            <div class="section-heading">
              <div class="feature-heading">
                <span class="feature-icon warm"><BossIcon name="users" /></span>
                <div>
                  <h2>晚入血量补偿</h2>
                  <p>保持多人战斗的挑战强度</p>
                </div>
              </div>
              <label class="toggle"
                ><input
                  v-model="draft.lateCompEnabled"
                  type="checkbox"
                  aria-label="晚入血量补偿"
                /><span>{{
                  draft.lateCompEnabled ? "已开启" : "已关闭"
                }}</span></label
              >
            </div>
            <p class="feature-description">
              Boss 出现后才进服的玩家，首次攻击时为 Boss 增加相应血量。
            </p>
            <div class="compensation-note">
              <BossIcon name="shield" />
              <div>
                <strong>每位玩家只补偿一次</strong>
                <p>同一场战斗中，重复攻击不会再次增加血量。</p>
              </div>
            </div>
          </div>
        </div>
        <div class="panel battle-panel">
          <div class="section-heading">
            <div>
              <h2>
                当前战斗 <span class="live-badge"><i></i>实时</span>
              </h2>
              <p>每 10 秒自动更新战斗状态</p>
            </div>
            <button class="quiet-button" type="button" @click="refreshStatus">
              <BossIcon name="refresh" />刷新状态
            </button>
          </div>
          <p v-if="statusError" class="error" role="alert">{{ statusError }}</p>
          <template v-if="battle">
            <div class="battle-stats">
              <div>
                <span>追踪 Boss</span
                ><strong>{{ battle.trackedBosses }}</strong>
              </div>
              <div>
                <span>参战玩家记录</span
                ><strong>{{ battle.trackedPlayers }}</strong>
              </div>
              <div>
                <span>等待复活</span><strong>{{ battle.ghosts.length }}</strong>
              </div>
            </div>
            <div
              v-for="ghost in battle.ghosts"
              :key="ghost.player"
              class="ghost-row"
            >
              <span class="ghost-avatar"><BossIcon name="ghost" /></span>
              <div>
                <strong>{{ ghost.player }}</strong
                ><small
                  >{{ ghost.bossName }} · 剩余
                  {{ ghost.remainSeconds }} 秒</small
                >
              </div>
              <button
                type="button"
                :disabled="!!releasing"
                @click="release(ghost.player)"
              >
                {{ releasing === ghost.player ? "解除中…" : "解除幽灵" }}
              </button>
            </div>
            <details v-if="battle.activeBosses.length">
              <summary>查看参战详情</summary>
              <div
                v-for="(boss, index) in battle.activeBosses"
                :key="index"
                class="battle-detail"
              >
                <strong>{{ boss.bossName }}</strong
                ><span>{{ boss.damagers.join("、") || "暂无攻击记录" }}</span>
              </div>
            </details>
            <div
              v-if="!battle.trackedBosses && !battle.ghosts.length"
              class="battle-empty"
            >
              <BossIcon name="sword" />
              <div>
                <strong>战场暂时平静</strong>
                <p>新的 Boss 战开始后，参战与复活状态会显示在这里。</p>
              </div>
            </div>
          </template>
          <p v-else-if="!statusError" class="empty">正在读取战斗状态…</p>
        </div>
      </section>
    </fieldset>
  </main>
</template>

<style scoped>
.boss-page {
  max-width: 1180px;
  margin: 0 auto;
  min-width: 0;
  color: var(--text);
  font-size: 13px;
  --boss-tint: color-mix(in srgb, var(--primary) 9%, var(--surface-solid));
}
.boss-page * {
  box-sizing: border-box;
}
.boss-page h1,
.boss-page h2,
.boss-page p {
  margin: 0;
}
.boss-page h1 {
  font-size: 24px;
  line-height: 1.35;
  font-weight: 650;
  letter-spacing: -0.6px;
  color: var(--text);
}
.boss-page h2 {
  font-size: 15px;
  line-height: 1.5;
  font-weight: 600;
  color: var(--text);
}
.boss-page button,
.boss-page input,
.boss-page select {
  font: inherit;
  color: var(--text);
}
.boss-page button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 36px;
  padding: 8px 13px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-solid);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  cursor: pointer;
  transition:
    background 0.16s,
    border-color 0.16s,
    color 0.16s;
}
.boss-page button:hover:not(:disabled) {
  background: var(--boss-tint);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}
.boss-page button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.boss-page button.primary {
  color: #fff;
  background: var(--primary);
  border-color: var(--primary);
  box-shadow: 0 2px 5px #00000012;
}
.boss-page button.primary:hover:not(:disabled) {
  background: var(--primary);
  filter: brightness(1.1);
}
.boss-page button.quiet-button {
  background: transparent;
  color: var(--muted);
  border-color: transparent;
}
.boss-page :is(button, input, select):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
.boss-page :is(input, select):not([type="checkbox"]) {
  min-height: 36px;
  min-width: 0;
  max-width: 100%;
  padding: 8px 11px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--input);
  font-size: 12px;
  line-height: 1.4;
}
.boss-page input[type="checkbox"] {
  accent-color: var(--primary);
}
.boss-page label {
  margin: 0;
}
.page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 3px 0 24px;
}
.page-identity {
  display: flex;
  align-items: center;
  gap: 13px;
}
.page-emblem {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, var(--primary) 23%, var(--border));
  border-radius: 13px;
  background: var(--boss-tint);
  color: var(--accent);
}
.page-emblem :deep(svg) {
  width: 24px;
  height: 24px;
}
.page-identity p {
  margin-top: 5px;
  font-size: 12px;
  color: var(--muted);
}
.save-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  flex-wrap: wrap;
}
.save-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  margin-right: 9px;
  color: var(--muted);
}
.save-state i,
.override-badge i,
.live-badge i {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  background: var(--subtle);
  border-radius: 50%;
}
.unsaved {
  color: var(--warn);
}
.unsaved i {
  background: var(--warn);
}
.saved {
  color: var(--ok);
}
.server-name {
  max-width: 155px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.server-name i {
  background: var(--ok);
}
.boss-tabs {
  display: flex;
  gap: 5px;
  width: max-content;
  max-width: 100%;
  padding: 4px;
  background: color-mix(in srgb, var(--surface-solid) 65%, var(--bg));
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-bottom: 22px;
}
.boss-tabs button {
  min-height: 35px;
  padding: 8px 17px;
  background: transparent;
  border-color: transparent;
  color: var(--muted);
  border-radius: 7px;
  white-space: nowrap;
}
.boss-tabs button.active {
  color: var(--text);
  background: var(--surface-raised);
  border-color: var(--border);
  box-shadow: 0 1px 4px #0000000a;
}
.boss-tabs button.active :deep(svg) {
  color: var(--accent);
}
.tab-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ok);
}
.editor {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  min-width: 0;
  margin-bottom: 18px;
  padding: 22px;
}
.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 19px;
}
.section-heading h2 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.section-heading p,
.section-intro p {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
  margin-top: 5px;
}
.section-kicker {
  display: block;
  font-size: 10px;
  letter-spacing: 1px;
  color: var(--subtle);
  margin-bottom: 7px;
}
.section-intro h2 {
  font-size: 16px;
}
.mode-panel {
  display: grid;
  grid-template-columns: 170px minmax(0, 1fr);
  gap: 22px;
  padding: 23px;
}
.section-intro {
  padding: 5px 0 0;
}
.mode-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.mode-options button {
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  flex-direction: column;
  text-align: left;
  gap: 6px;
  padding: 13px 14px;
  background: color-mix(in srgb, var(--input) 45%, transparent);
  border-radius: 9px;
  min-width: 0;
}
.mode-options button.selected {
  background: var(--boss-tint);
  border-color: color-mix(in srgb, var(--accent) 65%, transparent);
}
.mode-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  color: var(--muted);
  margin-bottom: 4px;
}
.selected .mode-top {
  color: var(--accent);
}
.mode-options strong {
  font-size: 13px;
  font-weight: 550;
  line-height: 1.5;
}
.mode-options small {
  font-size: 11px;
  color: var(--muted);
  font-weight: 400;
  line-height: 1.5;
}
.mode-radio {
  display: grid;
  place-items: center;
  width: 15px;
  height: 15px;
  border: 1px solid var(--border);
  border-radius: 50%;
}
.selected .mode-radio {
  background: var(--primary);
  border-color: var(--primary);
  color: #fff;
}
.mode-radio :deep(svg) {
  width: 10px;
  height: 10px;
  stroke-width: 2.5;
}
.mode-detail {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 13px;
  min-height: 33px;
}
.mode-detail > p {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--muted);
}
.mode-detail > p :deep(svg) {
  width: 13px;
  height: 13px;
  margin-top: 2px;
}
.boss-page .inline-number {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
  font-size: 11px;
}
.number-unit {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding-right: 9px;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 7px;
  color: var(--muted);
  font-size: 12px;
}
.boss-page .number-unit input {
  width: 58px;
  min-height: 32px;
  padding: 6px 8px;
  border: 0;
  background: transparent;
  border-radius: 7px;
  box-shadow: none;
}
.count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 21px;
  font-size: 11px;
  font-weight: 500;
  border-radius: 5px;
  background: var(--surface-raised);
  color: var(--muted);
  padding: 0 6px;
}
.override-badge {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}
.rules-panel {
  padding: 22px 22px 0;
}
.filters {
  display: flex;
  align-items: center;
  gap: 8px;
}
.search-field {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding-left: 10px;
  flex: 1;
  min-width: 120px;
}
.search-field :deep(svg) {
  width: 16px;
  height: 16px;
  color: var(--subtle);
}
.boss-page .search-field input {
  width: 100%;
  background: transparent;
  border: 0;
  padding-left: 0;
  box-shadow: none;
}
.search-field:focus-within {
  border-color: var(--accent);
}
.filters select {
  width: 132px;
  flex-shrink: 0;
}
.bulk-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--subtle);
  font-size: 11px;
  padding: 15px 0 11px;
}
.bulk-row > div {
  display: flex;
  align-items: center;
  gap: 4px;
}
.bulk-row > div > span {
  margin-right: 4px;
}
.bulk-row button {
  min-height: 26px;
  padding: 4px 8px;
  border-color: transparent;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
}
.rules-table {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 180px), 1fr));
  gap: 10px;
  padding: 4px 0 16px;
}
.rule-row {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 10px;
  background: var(--surface-solid);
}
.boss-name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.boss-name strong {
  display: block;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
}
.boss-avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  color: var(--subtle);
}
.boss-avatar img {
  width: 26px;
  height: 26px;
  object-fit: contain;
  image-rendering: pixelated;
}
.rule-policy {
  display: flex;
  align-items: center;
  gap: 2px;
  background: var(--input);
  border: 1px solid var(--border-light);
  padding: 3px;
  border-radius: 7px;
  flex-shrink: 0;
}
.rule-policy button {
  flex: 1;
  min-width: 0;
  min-height: 27px;
  padding: 5px 8px;
  border-color: transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--subtle);
  font-size: 11px;
  font-weight: 400;
  white-space: nowrap;
}
.rule-policy button.selected {
  background: var(--surface-raised);
  border-color: var(--border);
  color: var(--text);
  box-shadow: 0 1px 3px #0000000a;
}
.rule-policy button.allow.selected {
  background: color-mix(in srgb, var(--ok) 11%, var(--surface-solid));
  border-color: color-mix(in srgb, var(--ok) 20%, transparent);
  color: var(--ok);
}
.rule-policy button.deny.selected {
  background: color-mix(in srgb, var(--danger) 11%, var(--surface-solid));
  border-color: color-mix(in srgb, var(--danger) 20%, transparent);
  color: var(--danger);
}
.rules-table > .empty {
  grid-column: 1/-1;
}
.rules-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 15px;
  flex-wrap: wrap;
  border-top: 1px solid var(--border);
  padding: 14px 0;
}
.rules-footer > p {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  color: var(--subtle);
  font-size: 10px;
}
.rules-footer > p :deep(svg) {
  width: 13px;
  height: 13px;
}
.rules-footer > p > span {
  margin: 0 2px;
}
.feature-heading {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.feature-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  border-radius: 10px;
  background: var(--boss-tint);
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--primary) 15%, transparent);
}
.feature-icon.warm {
  background: color-mix(in srgb, var(--warn) 8%, transparent);
  color: var(--warn);
  border-color: color-mix(in srgb, var(--warn) 13%, transparent);
}
.boss-page .toggle {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.boss-page .toggle input {
  appearance: none;
  display: block;
  position: relative;
  width: 32px;
  height: 19px;
  min-height: 0;
  padding: 0;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface-raised);
  cursor: pointer;
  box-shadow: none;
}
.boss-page .toggle input::before {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 11px;
  height: 11px;
  background: var(--subtle);
  border-radius: 50%;
  transition:
    transform 0.16s,
    background 0.16s;
}
.boss-page .toggle input:checked {
  background: var(--primary);
  border-color: var(--primary);
}
.boss-page .toggle input:checked::before {
  background: #fff;
  transform: translateX(13px);
}
.boss-page .toggle input:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.boss-page .toggle:has(input:disabled) {
  cursor: default;
}
.time-settings {
  display: grid;
  grid-template-columns: minmax(200px, 1fr) minmax(140px, 1fr);
  gap: 20px 24px;
  padding-top: 3px;
}
.time-settings > label:first-child {
  display: grid;
  gap: 9px;
  font-size: 11px;
  color: var(--muted);
}
.time-settings > label:first-child input {
  width: 100%;
  max-width: 320px;
}
.world-info > span {
  display: block;
  color: var(--muted);
  font-size: 11px;
  margin-bottom: 10px;
}
.world-info strong {
  font-family: var(--mono);
  font-size: 13px;
  font-weight: 500;
}
.boss-page .check-line {
  grid-column: 1/-1;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text);
}
.helper {
  font-size: 11px;
  color: var(--subtle);
  line-height: 1.7;
}
.time-overview > .helper {
  margin-top: 14px;
}
.hint {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  background: color-mix(in srgb, var(--warn) 6%, transparent);
  border: 1px solid color-mix(in srgb, var(--warn) 15%, transparent);
  border-radius: 8px;
  color: var(--warn);
  padding: 11px 12px;
  font-size: 11px;
  line-height: 1.7;
}
.boss-page .hint {
  margin-top: 17px;
}
.hint :deep(svg) {
  width: 14px;
  height: 14px;
  margin-top: 2px;
}
.schedule-list {
  max-height: 370px;
  overflow: auto;
}
.schedule-row {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) 110px 110px 45px;
  gap: 18px;
  align-items: center;
  padding: 17px 0;
  border-top: 1px solid var(--border);
  font-size: 12px;
}
.schedule-name {
  display: flex;
  align-items: center;
  gap: 12px;
}
.schedule-number {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--input);
  font: 11px var(--mono);
  color: var(--subtle);
}
.schedule-name strong {
  font-size: 13px;
  font-weight: 500;
}
.schedule-row small {
  display: block;
  font-size: 11px;
  color: var(--subtle);
  margin-top: 3px;
}
.boss-page .schedule-row label,
.boss-page .add-schedule label {
  display: inline-flex;
  align-items: center;
  flex-direction: row;
  gap: 6px;
  white-space: nowrap;
  font-size: 12px;
  color: var(--muted);
}
.schedule-row input[type="number"],
.add-schedule input[type="number"] {
  width: 57px;
}
.boss-page .remove-button {
  border-color: transparent;
  color: var(--subtle);
  background: transparent;
  min-height: 30px;
  padding: 6px;
}
.boss-page .remove-button:hover {
  color: var(--danger);
}
.add-schedule {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 17px;
  border-top: 1px solid var(--border);
  font-size: 12px;
}
.add-schedule select {
  flex: 1;
  min-width: 140px;
}
.add-schedule > button {
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
  color: var(--accent);
  background: var(--boss-tint);
}
.prevention-grid {
  display: grid;
  grid-template-columns: 1.1fr 1fr;
  gap: 18px;
}
.prevention-grid .panel {
  padding: 22px;
}
.feature-description {
  font-size: 12px;
  line-height: 1.8;
  color: var(--muted);
}
.respawn-block {
  padding: 16px 0 0;
  margin-top: 17px;
  border-top: 1px solid var(--border);
}
.boss-page .respawn-setting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-direction: row;
  gap: 12px;
  font-size: 12px;
  color: var(--text);
}
.respawn-block > p {
  font-size: 10px;
  color: var(--subtle);
  margin-top: 7px;
}
.ghost-panel > .helper {
  margin-top: 14px;
}
.compensation-note {
  display: flex;
  gap: 11px;
  padding: 16px;
  border: 1px solid var(--border-light);
  border-radius: 9px;
  background: var(--input);
  margin-top: 20px;
  color: var(--subtle);
}
.compensation-note > :deep(svg) {
  color: var(--subtle);
  margin-top: 2px;
}
.compensation-note strong {
  font-size: 11px;
  font-weight: 500;
  color: var(--muted);
}
.compensation-note p {
  font-size: 11px;
  line-height: 1.7;
  margin-top: 5px;
}
.live-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 6px;
  border: 1px solid color-mix(in srgb, var(--ok) 18%, transparent);
  background: color-mix(in srgb, var(--ok) 6%, transparent);
  border-radius: 5px;
  font-size: 9px;
  color: var(--ok);
  font-weight: 400;
}
.live-badge i {
  background: var(--ok);
  width: 4px;
  height: 4px;
}
.battle-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-bottom: 15px;
}
.battle-stats > div {
  padding: 13px 16px;
  background: var(--input);
  border: 1px solid var(--border-light);
  border-radius: 9px;
}
.battle-stats span {
  display: block;
  font-size: 11px;
  color: var(--muted);
}
.battle-stats strong {
  display: block;
  margin-top: 5px;
  font: 500 23px var(--mono);
  color: var(--text);
}
.ghost-row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 14px 0;
  border-top: 1px solid var(--border);
}
.ghost-row > div {
  flex: 1;
  min-width: 0;
}
.ghost-row strong {
  font-weight: 500;
}
.ghost-row small {
  display: block;
  font-size: 11px;
  color: var(--subtle);
  margin-top: 4px;
}
.ghost-avatar {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--boss-tint);
  color: var(--accent);
}
.battle-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 13px;
  padding: 26px 10px 14px;
  color: var(--subtle);
}
.battle-empty > :deep(svg) {
  width: 27px;
  height: 27px;
}
.battle-empty strong {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}
.battle-empty p {
  font-size: 11px;
  margin-top: 5px;
  line-height: 1.7;
}
.battle-detail {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  padding: 8px 0;
}
.battle-detail span {
  color: var(--muted);
}
details summary {
  font-size: 11px;
  color: var(--muted);
  cursor: pointer;
  margin-top: 12px;
}
.empty {
  text-align: center;
  padding: 35px 10px;
  color: var(--subtle);
  font-size: 12px;
}
.error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--danger) 24%, transparent);
  border-radius: 9px;
  background: color-mix(in srgb, var(--danger) 6%, transparent);
  color: var(--danger);
  font-size: 12px;
  margin-bottom: 17px;
}
@media (max-width: 1100px) {
  .page-heading {
    align-items: flex-start;
  }
  .save-state.server-name {
    display: none;
  }
  .mode-panel {
    grid-template-columns: 135px minmax(0, 1fr);
    gap: 16px;
  }
}
@media (max-width: 900px) {
  .prevention-grid {
    grid-template-columns: 1fr;
  }
  .page-heading {
    flex-wrap: wrap;
    gap: 17px;
  }
  .save-actions {
    margin-left: auto;
  }
  .mode-panel {
    grid-template-columns: 1fr;
    gap: 15px;
  }
  .section-intro {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 0;
  }
  .section-kicker,
  .desktop-break {
    display: none;
  }
  .section-intro p {
    margin: 0;
  }
  .rules-footer {
    gap: 12px;
  }
  .rules-footer > p {
    width: 100%;
  }
  .schedule-row {
    grid-template-columns: minmax(120px, 1fr) 105px 105px 40px;
    gap: 10px;
  }
}
@media (max-width: 600px) {
  .rules-table {
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 145px), 1fr));
    gap: 8px;
  }
  .rule-row {
    padding: 9px 8px;
  }
  .boss-name strong {
    font-size: 12px;
  }
  .rule-policy {
    gap: 1px;
    padding: 2px;
  }
  .rule-policy button {
    padding: 5px 3px;
    font-size: 11px;
  }
  .boss-page h1 {
    font-size: 21px;
  }
  .page-heading {
    padding: 0 0 19px;
    gap: 17px;
  }
  .page-emblem {
    width: 41px;
    height: 41px;
    border-radius: 11px;
  }
  .page-identity {
    gap: 10px;
  }
  .page-identity p {
    font-size: 11px;
    line-height: 1.6;
  }
  .save-actions {
    width: 100%;
    gap: 5px;
  }
  .save-state {
    margin-right: auto;
    font-size: 10px;
    max-width: 130px;
  }
  .save-state.server-name {
    display: flex;
    max-width: 120px;
  }
  .save-actions button {
    padding: 8px 10px;
    font-size: 11px;
  }
  .quiet-button :deep(svg),
  .primary :deep(svg) {
    width: 15px;
    height: 15px;
  }
  .boss-tabs {
    width: 100%;
    margin-bottom: 17px;
    gap: 3px;
  }
  .boss-tabs button {
    flex: 1;
    gap: 6px;
    padding: 8px 5px;
    font-size: 12px;
  }
  .boss-tabs :deep(svg) {
    width: 16px;
    height: 16px;
  }
  .panel,
  .prevention-grid .panel {
    padding: 17px;
    margin-bottom: 14px;
  }
  .mode-panel {
    gap: 13px;
  }
  .section-intro {
    gap: 5px;
  }
  .section-intro h2 {
    font-size: 14px;
    width: 100%;
  }
  .section-intro p {
    font-size: 11px;
  }
  .mode-options {
    gap: 6px;
  }
  .mode-options button {
    padding: 11px 9px;
    gap: 5px;
  }
  .mode-options strong {
    font-size: 11px;
    white-space: nowrap;
  }
  .mode-options small {
    font-size: 10px;
    line-height: 1.6;
    min-height: 32px;
  }
  .mode-top {
    margin-bottom: 3px;
  }
  .mode-top > :deep(svg) {
    width: 16px;
    height: 16px;
  }
  .mode-radio {
    width: 13px;
    height: 13px;
  }
  .mode-detail {
    padding-top: 12px;
  }
  .mode-detail > p {
    font-size: 10px;
  }
  .section-heading {
    margin-bottom: 16px;
    gap: 10px;
    align-items: flex-start;
  }
  .section-heading h2 {
    font-size: 14px;
  }
  .section-heading p {
    font-size: 11px;
  }
  .rules-panel {
    padding: 17px 14px 0;
  }
  .rules-panel > .section-heading {
    flex-wrap: wrap;
    gap: 8px;
  }
  .override-badge {
    font-size: 10px;
  }
  .filters {
    flex-wrap: wrap;
    gap: 7px;
  }
  .search-field {
    flex-basis: 100%;
  }
  .filters select {
    flex: 1;
    width: auto;
  }
  .bulk-row {
    padding: 12px 0 8px;
    font-size: 10px;
  }
  .bulk-row > div {
    gap: 0;
  }
  .bulk-row > div > span {
    margin-right: 3px;
  }
  .bulk-row button {
    font-size: 10px;
    padding: 5px 6px;
  }
  .rules-footer {
    padding: 12px 0;
    gap: 11px;
  }
  .rules-footer > p {
    font-size: 9px;
    gap: 4px;
    line-height: 1.7;
  }
  .feature-heading {
    gap: 9px;
  }
  .feature-icon {
    width: 34px;
    height: 34px;
    border-radius: 9px;
  }
  .feature-heading h2 {
    font-size: 13px;
  }
  .feature-heading p {
    font-size: 10px;
  }
  .boss-page .toggle {
    gap: 6px;
    font-size: 10px;
  }
  .boss-page .toggle > span {
    display: none;
  }
  .prevention-grid {
    gap: 0;
  }
  .time-settings {
    grid-template-columns: 1fr;
    gap: 17px;
  }
  .time-settings > label:first-child input {
    max-width: 100%;
    width: 100%;
  }
  .world-info {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .world-info > span {
    margin: 0;
  }
  .world-info strong {
    font-size: 12px;
  }
  .boss-page .check-line {
    font-size: 11px;
  }
  .helper {
    font-size: 10px;
  }
  .boss-page .hint {
    font-size: 10px;
    padding: 9px 10px;
    margin-top: 14px;
  }
  .schedule-row {
    grid-template-columns: minmax(0, 1fr) 104px;
    gap: 10px;
    padding: 14px 0;
  }
  .schedule-name {
    grid-column: 1;
    grid-row: 1;
    gap: 8px;
  }
  .schedule-number {
    width: 25px;
    height: 27px;
    font-size: 10px;
  }
  .schedule-name strong {
    font-size: 12px;
  }
  .schedule-row small {
    font-size: 10px;
  }
  .schedule-row > label {
    grid-column: 1;
    grid-row: 2;
  }
  .schedule-row > input[type="time"] {
    grid-column: 2;
    grid-row: 2;
    width: 100%;
  }
  .schedule-row > .remove-button {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
    font-size: 11px;
  }
  .add-schedule {
    gap: 10px;
  }
  .add-schedule > select {
    flex-basis: 100%;
  }
  .add-schedule > input[type="time"] {
    flex: 1;
    min-width: 90px;
  }
  .add-schedule > button {
    width: 100%;
  }
  .feature-description {
    font-size: 11px;
  }
  .respawn-block {
    margin-top: 14px;
    padding-top: 14px;
  }
  .compensation-note {
    padding: 13px;
    margin-top: 17px;
  }
  .battle-stats {
    gap: 7px;
  }
  .battle-stats > div {
    padding: 11px 10px;
  }
  .battle-stats span {
    font-size: 9px;
  }
  .battle-stats strong {
    font-size: 21px;
  }
  .battle-empty {
    align-items: flex-start;
    padding: 23px 0 8px;
  }
  .battle-empty p {
    font-size: 10px;
  }
  .ghost-row {
    gap: 8px;
  }
  .ghost-row button {
    font-size: 10px;
    padding: 7px 9px;
  }
  .ghost-row small {
    font-size: 10px;
  }
  .save-state.saved :deep(svg) {
    width: 13px;
    height: 13px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .boss-page button,
  .boss-page .toggle input::before {
    transition: none;
  }
}
</style>
