<script setup>
import NavIcon from "../../../client/ui/NavIcon.vue";
import { builtins, useResetPresets } from "./reset-presets.js";
import BackupLibrary from "./BackupLibrary.vue";
import BackupSettings from "./BackupSettings.vue";
import CloudBackup from "./CloudBackup.vue";
import { destination, uploadStatus } from "./backup-policy.js";
import Glyph from "./AutomationIcon.vue";
import PlanReview from "./PlanReview.vue";
import JobProgress from "./JobProgress.vue";
import { useJobProgress } from "./use-job-progress.js";
import WorldScene from "./WorldScene.vue";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useHost, UiModal } from "@tsweb/client";

const host = useHost(),
  server = computed(() => host.state.serverId);
const data = ref({ servers: [], actions: [], jobs: [] }),
  kind = ref("reset"),
  when = ref("now"),
  date = ref("");
const stage = ref(1), wizard = ref(null);
const peers = ref([]),
  backupNotice = ref(60),
  autoRestore = ref(false),
  file = ref(null),
  uploaded = ref("");
const plan = ref(null),
  busy = ref(""),
  error = ref(""),
  info = ref(""),
  drag = ref(false),
  confirm = ref(null);
const storageOpen = ref(false);
const { job: tracked, upload: transfer, syncError, open: track, close: stopTracking } = useJobProgress(request);
function submitted(job) {
  page.value = "history";
  if (job?.id) track(job, uploads.value.get(job.id));
  refresh();
}
function dismissProgress() {
  stopTracking();
  refresh();
}
function progressHistory() {
  stopTracking();
  showPage("history");
}
const page = ref("tasks"), library = ref(null), subpageBusy = ref(false), snapshot = ref("");
const locked = computed(() => !!busy.value || subpageBusy.value);
function showPage(next, key = "") {
  if (plan.value) back();
  page.value = next;
  snapshot.value = key;
  subpageBusy.value = false;
  if (next === "tasks" || next === "history") refresh();
}
function storageSaved(count) {
  storageOpen.value = false;
  const message = count ? "已校验并迁移 " + count + " 份备份" : "本地备份设置已保存";
  if (library.value) library.value.reload(message);
  else info.value = message;
}
const currentServer = computed(() => data.value.servers.find(s => s.id === server.value));
const permissions = computed(() => data.value.permissions || {
  reset: !!currentServer.value, backup: !!currentServer.value,
  cloud: !!data.value.canConnect, storage: !!data.value.canConnect,
});
const kinds = computed(() => ["reset", "backup"].filter(k => permissions.value[k]));
const canRun = computed(() => !!kinds.value.length);
const connected = computed(() => !!currentServer.value?.online);
const actionLabels = {
  "base.characters": "清空本服 SSC 角色",
  "dimensions.localCheckpoints": "同步清理维度本地角色校验记录",
  "base.logs": "清空运行日志",
  "base.backups": "清空 TShock 自动备份",
  "house.clear": "清空旧世界房屋",
  "anti-cheat.logs": "清空旧世界违规日志",
};
const effects = {
  "base.characters": "清除角色存档及维度本地校验记录，保留登录账号",
  "base.logs": "删除本服日志目录内的文件",
  "base.backups": "保留 TSWeb 备份库中的整服备份",
  "house.clear": "只删除换图前世界的房屋记录",
  "anti-cheat.logs": "保留其他世界的反作弊记录",
};
const actions = computed(() => {
  const order = [...builtins[0].actions, "base.logs", "base.backups"];
  const priority = (id) => order.includes(id) ? order.indexOf(id) : order.length;
  return data.value.actions.filter(a => a.id !== "base.world").sort((a,b) => priority(a.id) - priority(b.id));
});
const {
  selected, seconds, saved, active, customName, label: presetLabel, missing, unavailable, apply: applyPreset,
  reset: resetPresets, editor, name: presetName, existing, reserved, edit: editPreset, save: savePreset,
} = useResetPresets(data, actions, request, act, error, info);
const notice = computed({
  get: () => kind.value === "reset" ? seconds.value : backupNotice.value,
  set: n => { if (kind.value === "reset") seconds.value = n; else backupNotice.value = n; },
});
const invalidNotice = computed(() => !Number.isInteger(notice.value) || notice.value < 0 || notice.value > 1800);
const destinationName = computed(() => {
  const cloud = currentServer.value?.cloud;
  if (!cloud) return "本地";
  if (!cloud.automatic || !cloud.configured || (cloud.resetOnly && kind.value !== "reset")) return "仅本地";
  return "本地 + R2";
});
const underway = computed(() => data.value.jobs.filter(j =>
  !["completed","restored","failed","expired","cancelled"].includes(j.status)));
function changeStep(n) {
  stage.value = n;
  error.value = "";
  info.value = "";
  nextTick(() => {
    const heading = wizard.value;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    if (heading.getBoundingClientRect().top < 0) heading.scrollIntoView?.({ block: "start" });
  });
}
function back() {
  if (busy.value) return;
  plan.value = null;
  changeStep(Math.max(1, stage.value - 1));
}
function openLocal() {
  if (plan.value) back();
  storageOpen.value = true;
}
function redeploy() {
  return act("正在下发", async current => {
    await host.api("/api/plugins/automation/deploy", { method: "POST", json: {serverId: server.value} });
    if (current()) await refresh();
  });
}
let generation = 0,
  timer,
  pending = false;
let dismiss, initialized = false;
watch(info, message => {
  clearTimeout(dismiss);
  if (message) dismiss = setTimeout(() => { info.value = ""; }, 3500);
});
const names = computed(() =>
  Object.fromEntries(data.value.servers.map((s) => [s.id, s.name])),
);
const extras = computed(() =>
  data.value.servers.filter((s) => s.id !== server.value && s.configured && (!s.permissions || s.permissions[kind.value])),
);
const offlinePeers = computed(() => peers.value.filter(id => !extras.value.some(s => s.id === id)));
const labels = {
  scheduled: "已预约",
  running: "执行中",
  held: "需要处理",
  opening: "正在开放",
  recovering: "恢复中",
  reopening: "正在开放",
  completed: "已完成",
  expired: "已过期",
  restored: "已恢复",
  failed: "失败",
  cancelled: "已取消",
};
const fmt = (v) =>
  new Date(v).toLocaleString("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const title = (id) => actionLabels[id] || data.value.actions.find((a) => a.id === id)?.title || id;
const taskName = computed(() => kind.value === "reset" ? "开档" : "备份");
const previewLabel = computed(() => kind.value === "reset" && !uploaded.value ? "上传并预检" : "预检" + taskName.value);
const strategy = (id, type) => destination(data.value.servers.find(s => s.id === id)?.cloud, type);
const uploads = computed(() => new Map((currentServer.value?.cloud?.jobs || []).map(j => [j.key, j])));
const stepLabel = (step) => step?.split(" · ").map(s => names.value[s] || s).join(" · ");
const affected = (counts) => Object.entries(counts || {}).filter(([key]) => key !== "base.world")
  .map(([key, count]) => title(key) + " · " + count + (["base.logs", "base.backups"].includes(key) ? " 个文件" : " 条"));
function request(endpoint, options = {}, id = server.value) {
  const url = "/api/automation/" + endpoint;
  const headers = { ...options.headers, "x-server-id": id };
  if (!options.method) return host.api(url, { ...options, headers });
  if (options.body !== undefined) {
    return host.api(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      body: options.body,
    });
  }
  return host.api(url, { method: "POST", headers, json: options.json });
}
async function refresh() {
  const epoch = generation, previousPresets = data.value.presets;
  if (pending || !server.value) return;
  pending = true;
  try {
    const res = await request("workspace");
    if (epoch === generation) {
      // An earlier workspace poll may finish after a preset was saved or deleted.
      if (previousPresets !== data.value.presets) res.presets = data.value.presets;
      data.value = res;
      if (!initialized || (kind.value && !permissions.value[kind.value]) || (!kind.value && canRun.value)) {
        kind.value = kinds.value[0] || "";
        if (kind.value === "reset") resetPresets();
        stage.value = 1;
        peers.value = [];
        file.value = null;
        uploaded.value = "";
        when.value = "now";
        date.value = "";
        autoRestore.value = false;
        editor.value = "";
        plan.value = null;
        initialized = true;
      }
      if (!permissions.value.storage) storageOpen.value = false;
      if (permissions.value.cloud && !canRun.value) page.value = "cloud";
      else if ((page.value === "cloud" && !permissions.value.cloud) ||
               (page.value === "library" && !permissions.value.storage)) page.value = "tasks";
    }
  } catch (e) {
    if (epoch === generation) {
      if (e.status === 403) {
        data.value = { servers: [], actions: [], jobs: [] };
        page.value = "tasks";
        initialized = false;
        editor.value = "";
        plan.value = confirm.value = null;
        storageOpen.value = false;
        stopTracking();
      }
      error.value = e.message;
    }
  } finally {
    if (epoch === generation) pending = false;
  }
}
watch(
  server,
  () => {
    generation++;
    stopTracking();
    page.value = "tasks";
    subpageBusy.value = false;
    snapshot.value = "";
    storageOpen.value = false;
    pending = false;
    clearInterval(timer);
    data.value = { servers: [], actions: [], jobs: [] };
    kind.value = "reset";
    when.value = "now";
    date.value = "";
    initialized = false;
    stage.value = 1;
    backupNotice.value = 60;
    autoRestore.value = false;
    resetPresets();
    busy.value = "";
    file.value = null;
    uploaded.value = "";
    plan.value = null;
    confirm.value = null;
    peers.value = [];
    error.value = "";
    info.value = "";
    refresh();
    timer = setInterval(() => {
      if (!tracked.value) refresh();
    }, 4500);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  generation++;
  clearTimeout(dismiss);
  clearInterval(timer);
});
function pick(value) {
  if (busy.value || !value) return;
  if (!/\.wld$/i.test(value.name) || value.size > 256 * 1024 ** 2) {
    file.value = null;
    uploaded.value = "";
    error.value = "请选择 256 MiB 以内的 .wld 文件";
    return;
  }
  file.value = value;
  uploaded.value = "";
  plan.value = null;
  error.value = "";
}
async function act(label, operation) {
  if (busy.value) return;
  const epoch = generation;
  busy.value = label;
  error.value = "";
  info.value = "";
  try {
    await operation(() => epoch === generation);
  } catch (e) {
    if (epoch === generation) error.value = e.message;
  } finally {
    if (epoch === generation) busy.value = "";
  }
}
function preview() {
  return act("正在预检", async (current) => {
    const id = server.value;
    if (invalidNotice.value) throw Error("倒计时须为 0 至 1800 秒");
    if (stage.value !== 2 || !permissions.value[kind.value]) return;
    if (kind.value === "reset" && unavailable.value.length) throw Error("方案含停用或未授权的清理项，请重新选择");
    if (offlinePeers.value.length) throw Error("有参与服已离线，请核对参与服");
    const due = when.value === "schedule" ? new Date(date.value).getTime() : null;
    if (due !== null && !(due > Date.now())) throw Error("请选择将来的预约时间");
    if (due > Date.now() + 366 * 86400000) throw Error("预约时间不能超过 366 天");
    if (kind.value === "reset" && !uploaded.value) {
      if (!file.value) throw Error("请先选择世界文件");
      busy.value = "正在上传";
      const res = await request(
        "upload",
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: file.value,
        },
        id,
      );
      if (!current()) return;
      uploaded.value = res.sha;
    }
    busy.value = "正在预检";
    const res = await request(
      "preview",
      {
        method: "POST",
        json: {
          kind: kind.value,
          sha: kind.value === "reset" ? uploaded.value : "",
          actions: kind.value === "reset" ? selected.value : [],
          peers: peers.value,
          autoRestore: kind.value === "reset" && autoRestore.value,
          notice: notice.value,
        },
      },
      id,
    );
    if (current()) {
      plan.value = { ...res, kind: kind.value, notice: notice.value,
        preset: kind.value === "reset" ? presetLabel.value : "",
        restore: autoRestore.value, actions: [...selected.value], due };
      changeStep(3);
    }
  });
}
function submit() {
  if (!plan.value || (!plan.value.rollback && stage.value !== 3)) return;
  return act("提交中", async (current) => {
    if (plan.value.due && plan.value.due <= Date.now()) throw Error("预约时间已过，请返回修改");
    const res = await request("submit", {
      method: "POST",
      json: {
        token: plan.value.token,
        due: plan.value.due,
      },
    });
    if (current()) {
      if (!plan.value.rollback) {
        stage.value = 1;
        file.value = null;
        uploaded.value = "";
        peers.value = [];
        date.value = "";
        when.value = "now";
        autoRestore.value = false;
      }
      plan.value = null;
      submitted(res);
    }
  });
}
function historical(job) {
  return act("正在预检", async (current) => {
    const res = await request("preview", {
      method: "POST",
      json: { kind: "rollback", prior: job.id, notice: 60 },
    });
    if (current()) plan.value = { ...res, kind: "rollback", rollback: true, notice: 60, due: null };
  });
}
function control() {
  return act("提交中", async (current) => {
    const { job, method } = confirm.value;
    const res = await request(method, { method: "POST", json: { id: job.id } });
    if (current()) {
      confirm.value = null;
      if (method === "cancel") await refresh();
      else submitted(res);
    }
  });
}
</script>
<template>
  <main class="workbench studio">
    <header class="mast">
      <div>
        <h1>开档与备份</h1>
        <span class="server-name">{{ names[server] || "当前服务器" }}</span>
        <span v-if="currentServer && canRun" class="indicator" :class="{ ready: connected }" role="status">
          <i />{{ connected ? "服务就绪" : currentServer.detail || "等待游戏服" }}
        </span>
        <button v-if="data.canConnect && currentServer?.detail === '等待游戏服加载开档插件'"
          :disabled="locked" @click="redeploy"><NavIcon name="refresh" />重新下发</button>
      </div>
      <nav v-if="server && canRun" :class="{ 'workspace-tabs': permissions.storage }" aria-label="开档与备份">
        <button v-if="page !== 'tasks'" class="task-link" :disabled="locked" @click="showPage('tasks')">
          <NavIcon name="arrow-right" />返回向导
        </button>
        <button v-if="permissions.storage" class="library-link" :aria-pressed="page === 'library'" :disabled="locked" @click="showPage('library')">
          <NavIcon name="box" />备份库
        </button>
        <button :aria-pressed="page === 'history'" :disabled="locked" @click="showPage('history')">
          <NavIcon name="clock" />执行记录<span v-if="underway.length" class="count">{{ underway.length }}</span>
        </button>
        <button v-if="permissions.cloud && page !== 'tasks' && page !== 'cloud'" class="cloud-link" :aria-pressed="page === 'cloud'"
          :disabled="locked" @click="showPage('cloud')"><Glyph name="cloud" />Cloudflare R2 配置</button>
      </nav>
    </header>
    <p v-if="!server" class="feedback">请先在面板选择要操作的服务器。</p>
    <BackupSettings v-if="storageOpen && permissions.storage" :key="server" :server-name="names[server]" :request="request" @close="storageOpen = false" @saved="storageSaved" />
    <p v-if="info" class="feedback" role="status">{{ info }}</p>
    <BackupLibrary v-if="page === 'library' && permissions.storage" ref="library" :key="server" :names="names" :servers="data.servers"
      @tasks="showPage('tasks')" @submitted="submitted" @cloud="showPage('cloud', $event)" @busy="subpageBusy = $event" />
    <CloudBackup v-else-if="page === 'cloud' && permissions.cloud" :can-transfer="permissions.storage" :key="server" :server="names[server]" :request="request" :snapshot="snapshot"
      @busy="subpageBusy = $event" />
    <p v-else-if="server && !canRun" class="feedback" :class="{err:error}" role="status">{{ error || (currentServer ? '本服未授权开档或备份' : '正在读取服务器…') }}</p>
    <section v-else-if="server" aria-label="开档与任务">
      <p v-if="error && !plan && !confirm && !editor && (page !== 'tasks' || stage === 1)" class="feedback err" role="alert">{{ error }}</p>
      <div v-if="page === 'tasks'" class="columns">
        <section class="panel compose" ref="wizard" tabindex="-1">
          <ol aria-label="任务步骤" class="steps">
            <li v-for="(text, i) in ['选择任务', '本次参数', '核对并执行']" :key="text" :class="{ past: stage > i+1 }"
              :aria-current="stage === i+1 ? 'step' : undefined">
              <span><Glyph v-if="stage > i+1" name="check"/><template v-else>{{ i+1 }}</template></span>{{ text }}
            </li>
          </ol>
          <fieldset v-if="stage === 1" :disabled="!!busy">
            <div v-if="kinds.length > 1" class="tabs options">
              <button v-for="k in kinds" :key="k" :aria-pressed="kind === k" @click="if (kind !== k) { kind = k; peers = []; error = '' }">
                <NavIcon :name="k === 'reset' ? 'refresh' : 'box'" />
                <span>{{ k === "reset" ? "重新开档" : "整服备份" }}<small>{{ k === "reset" ? "备份后换图" : "原图重启" }}</small></span>
                <i />
              </button>
            </div>
            <div class="section-title">
              <h2>{{ kind === 'reset' ? (kinds.length === 1 ? '开新档 · 选择地图' : '新地图') : '整服备份' }}</h2>
              <small v-if="kind === 'reset'">.wld · 最大 256 MiB</small>
            </div>
            <label v-if="kind === 'reset'" class="drop" :class="{ drag }" @dragover.prevent="drag = true" @dragleave="drag = false"
              @drop.prevent="drag = false; pick($event.dataTransfer.files[0])">
              <WorldScene />
              <input type="file" accept=".wld" aria-label="选择世界文件" @change="pick($event.target.files[0]); $event.target.value = ''" />
              <span class="drop-copy">
                <strong :title="file?.name">{{ file?.name || "选择或拖入新地图" }}</strong>
                <small v-if="file">{{ (file.size / 1048576).toFixed(2) }} MiB</small>
                <span class="pick"><Glyph name="upload" />{{ file ? "更换地图" : "选择世界文件" }}</span>
              </span>
            </label>
            <div v-else class="drop backup-note">
              <WorldScene /><span class="drop-copy"><strong>{{ currentServer?.worldName || "当前服" }}</strong>
              <small>停服备份，原图重启</small></span>
            </div>
          </fieldset>

          <fieldset v-else-if="stage === 2" :disabled="!!busy">
            <template v-if="kind === 'reset'">
              <div class="section-title">
                <h2>开档方案<small v-if="!active" class="modified">本次已修改</small></h2>
                <div class="preset-actions">
                  <button class="link save-preset" @click="editPreset()" :disabled="invalidNotice || !!unavailable.length">
                    <Glyph name="save"/>{{ customName ? "另存为" : "保存为方案" }}
                  </button>
                  <button v-if="customName && !active" class="link" @click="editPreset('', true)" :disabled="invalidNotice || !!unavailable.length">更新方案</button>
                </div>
              </div>
              <div class="options presets">
                <button v-for="p in builtins" :key="p.name" @click="applyPreset(p)"
                  :disabled="!!missing(p.actions).length" :aria-pressed="!active?.custom && active?.name === p.name">
                  <NavIcon v-if="p.actions.length" name="refresh" /><Glyph v-else name="world" />
                  <span>{{ p.name }}<small>{{ p.actions.length ? "清理 3 项" : "保留全部" }} · 广播 {{ p.notice }} 秒</small></span>
                  <i />
                </button>
              </div>
              <p v-if="missing(builtins[0].actions).length" class="unavailable">
                标准重开不可用。「{{ missing(builtins[0].actions).map(title).join("、") }}」未启用或未授权。
              </p>
              <div v-if="saved.length" class="saved">
                <div v-for="p in saved" :key="p.name" class="saved-item">
                  <button class="use-saved" :disabled="!!missing(p.actions).length"
                    :aria-pressed="!!active?.custom && active.name === p.name" @click="applyPreset(p, true)">
                    <span>{{ p.name }}<small>{{ missing(p.actions).length ? '部分动作不可用' : '清理 ' + p.actions.length + ' 项 · 广播 ' + p.notice + ' 秒' }}</small></span>
                  </button>
                  <button class="trash" :aria-label="'删除方案 ' + p.name" @click="editPreset(p.name)"><Glyph name="trash"/></button>
                </div>
              </div>
              <div class="section-title">
                <h2>清空数据<small>{{ selected.length }} / {{ actions.length }}</small></h2>
                <button class="link" @click="selected = []">全部保留</button>
              </div>
              <div class="checks">
                <label v-for="a in actions" :key="a.id" class="check" :title="effects[a.id]">
                  <input type="checkbox" v-model="selected" :value="a.id" />
                  <span>{{ title(a.id).replace(/^清空/, '') }}</span>
                </label>
              </div>
              <p v-if="unavailable.length" class="err">已选项中「{{ unavailable.map(title).join('、') }}」已不可用，请重新选方案或点「全部保留」。</p>
            </template>
            <label class="timing">停服前广播<span><input type="number" v-model.number="notice" min="0" max="1800" />秒</span></label>
            <p v-if="invalidNotice" class="err">请输入 0 至 1800 的整数秒数。</p>
            <div class="section-title execution-time">
              <h2>执行时间</h2>
              <div class="segment">
                <button v-for="option in ['now', 'schedule']" :key="option" :aria-pressed="when === option" @click="when = option">
                  {{ option === 'now' ? '确认后开始' : '单次预约' }}
                </button>
              </div>
            </div>
            <label class="date" v-if="when === 'schedule'">开始时间（本地时间）<input type="datetime-local" v-model="date" /></label>
            <label v-if="kind === 'reset'" class="check rollback-option">
              <input type="checkbox" v-model="autoRestore" /><span>启动核验失败时恢复旧服</span>
            </label>
            <details v-if="extras.length || peers.length" class="peers">
              <summary><NavIcon name="layers" />联动服务器 <small>{{ peers.length ? "共 " + (peers.length + 1) + " 台" : "仅当前服" }}</small><Glyph name="down" /></summary>
              <p v-if="kind === 'reset'">所有选中服将安装同一张地图。</p>
              <label v-for="s in extras" :key="s.id" class="check">
                <span>{{ s.name }}</span><input type="checkbox" v-model="peers" :value="s.id" />
              </label>
              <label v-for="id in offlinePeers" :key="id" class="check err">
                <span>{{ names[id] || id }} · 已不可用，请取消勾选</span><input type="checkbox" v-model="peers" :value="id" />
              </label>
            </details>
            <p v-if="error && !editor" class="feedback err" role="alert">{{ error }}</p>
          </fieldset>

          <div v-else-if="plan" class="review">
            <h2 class="passed"><Glyph name="verify"/>预检通过 <small>{{ plan.targets.length }} 台服务器</small></h2>
            <PlanReview :plan="plan" :start-time="plan.due ? fmt(plan.due) : ''" :names="names" :strategy="currentServer?.cloud ? strategy : null" :affected="affected" />
            <p v-if="error" class="err" role="alert">{{ error }}</p>
          </div>
          <footer class="nav-actions">
            <button v-if="stage !== 1" class="link back" :disabled="!!busy" @click="back"><NavIcon name="arrow-right" />上一步</button>
            <button v-if="stage === 1" class="primary next" :disabled="!!busy || !currentServer || (kind === 'reset' && !file)" @click="changeStep(2)">下一步<NavIcon name="arrow-right" /></button>
            <button v-else-if="stage === 2" class="primary preview" :disabled="!!busy || !connected || invalidNotice || (kind === 'reset' && !!unavailable.length)" @click="preview">
              {{ busy || previewLabel }}<NavIcon name="arrow-right" />
            </button>
            <button v-else-if="plan" class="primary submit" :disabled="!!busy" @click="submit">{{ busy || (plan.due ? '确认预约' : '确认' + taskName) }}</button>
          </footer>
        </section>
        <div class="aside">
          <section v-if="permissions.storage || permissions.cloud" class="panel fixed" :class="{single: !permissions.storage || !permissions.cloud}">
            <h2><Glyph name="settings" />服务器设置</h2>
            <button v-if="permissions.storage" class="storage-trigger" :disabled="locked || !connected"
              :title="connected ? '备份目录和保留份数' : '服务就绪后可修改'" @click="openLocal">
              <Glyph name="folder"/><span>本地备份设置</span><Glyph name="down"/>
            </button>
            <button v-if="permissions.cloud" class="cloud-link" :disabled="locked" @click="showPage('cloud')">
              <Glyph name="cloud"/><span>Cloudflare R2 配置</span><Glyph name="down"/>
            </button>
          </section>
          <section v-if="stage < 3" class="destinations">
            <h2><Glyph name="verify"/>本次{{ taskName }}</h2>
            <dl>
              <dt>当前世界</dt><dd>{{ currentServer?.worldName || '未读取' }}</dd>
              <template v-if="kind === 'reset'">
                <dt>新地图</dt><dd>{{ file?.name || "待选择" }}</dd>
              </template>
              <dt>备份到</dt><dd>{{ destinationName }}</dd>
              <template v-if="destinationName === '本地 + R2' && currentServer?.cloud?.bucket">
                <dt>存储桶</dt><dd>{{ currentServer.cloud.bucket }}</dd>
              </template>
              <template v-if="peers.length"><dt>联动服</dt><dd>{{ peers.map(id => names[id] || id).join('、') }}</dd></template>
            </dl>
          </section>
          <button v-if="underway.length" class="ongoing" @click="track(underway[0], uploads.get(underway[0].id))" :disabled="locked">
            <NavIcon name="activity"/>{{ labels[underway[0].status] }} · {{ stepLabel(underway[0].step) || fmt(underway[0].due) }}<NavIcon name="arrow-right"/>
          </button>
        </div>
      </div>
      <section v-else class="panel ledger">
        <div class="panel-title">
          <h2><NavIcon name="activity" />执行记录</h2>
          <span class="count">{{ data.jobs.length }}</span>
        </div>
        <div v-if="!data.jobs.length" class="empty">
          <NavIcon name="layers" /><span>暂无执行记录</span>
        </div>
        <div v-for="j in data.jobs" :key="j.id" class="job-row">
        <details class="job">
          <summary>
            <span class="job-icon"><NavIcon :name="j.kind === 'reset' ? 'refresh' : j.kind === 'rollback' ? 'clock' : 'box'"/></span>
            <span
              ><strong>{{
                {
                  backup: "整服备份",
                  reset: "重新开档",
                  rollback: "恢复历史备份",
                }[j.kind]
              }}</strong
              ><small>{{ fmt(j.due) }} · {{ j.targets.find(t => t.id === server)?.world || j.targets.length + " 台" }}</small>
              <small v-if="uploads.has(j.id)" class="job-cloud" :class="{err:uploads.get(j.id).status==='failed'}"><Glyph name="cloud" />R2 {{ uploadStatus(uploads.get(j.id)) }}</small></span
            ><span class="badge" :class="j.status">{{ labels[j.status] }}</span>
            <Glyph name="down" />
          </summary>
          <p v-if="!['completed','restored','cancelled','expired','failed'].includes(j.status)" role="status">{{ stepLabel(j.step) }}</p>
          <div class="results">
            <div v-for="t in j.targets" :key="t.id">
              <span>{{ names[t.id] || t.id }} · {{ t.old === t.world ? t.world : t.old + " → " + t.world }}</span
              ><small v-if="t.removed">已清理</small><small v-else-if="t.backup"
                >{{ (t.backup.bytes / 1048576).toFixed(1) }} MiB 备份</small
              >
            </div>
          </div>
          <p v-if="j.error" class="err">{{ j.error }}</p>
          <button
            v-if="permissions.storage && j.status === 'completed' && !j.targets.some(t => t.removed)"
            :disabled="!!busy"
            @click="historical(j)"
          >
            恢复执行前备份
          </button>
          <ul v-if="j.history?.length">
            <li v-for="(row, i) in [...j.history].reverse()" :key="i">
              <time>{{ new Date(row.at).toLocaleTimeString("zh-CN", {hour12:false}) }}</time
              >{{ stepLabel(row.step) }}
            </li>
          </ul>
          <div class="job-actions">
            <button
              v-if="j.status === 'scheduled'"
              @click="confirm = { job: j, method: 'cancel' }"
            >
              取消预约</button
            ><template v-if="j.status === 'held'"
              ><button @click="confirm = { job: j, method: 'resume' }">
                继续执行</button
              ><button
                v-if="!j.decision"
                @click="confirm = { job: j, method: 'restore' }"
              >
                恢复旧服
              </button></template
            >
          </div>
        </details>
        <button class="view-progress" :disabled="locked" @click="track(j, uploads.get(j.id))">查看进度</button>
        </div>
      </section>

    <UiModal v-if="plan?.rollback" title="确认恢复旧服" :close-on-backdrop="false" @close="!busy && (plan = null)">
      <div data-automation class="review">
        <PlanReview :plan="plan" :names="names" :strategy="currentServer?.cloud ? strategy : null" :affected="affected" />
        <p v-if="error" class="err" role="alert">{{ error }}</p>
        <div class="modal-actions">
          <button :disabled="!!busy" @click="plan = null">返回</button>
          <button class="primary" :disabled="!!busy" @click="submit">确认恢复</button>
        </div>
      </div>
    </UiModal>
    <UiModal v-if="editor" :title="editor === 'delete' ? '删除方案' : '保存开档方案'" @close="!busy && (editor = '')">
      <div data-automation class="review preset-editor">
        <p v-if="editor === 'delete'">删除「{{ presetName }}」后无法再载入。本次参数保持不变。</p>
        <template v-else>
          <label class="date">方案名称<input maxlength="40" v-model.trim="presetName" placeholder="例如 周末开荒" :disabled="!!busy" /></label>
          <p>清理范围　{{ selected.length ? selected.map(title).join("、") : "全部保留" }}</p>
          <p>停服前广播　{{ notice }} 秒</p>
          <p v-if="reserved" class="err">此名称已用于内置方案，请换一个名称。</p>
          <p v-else-if="existing" class="unavailable">将覆盖本服已有的自定义方案「{{ presetName }}」。</p>
          <p v-else-if="saved.length >= 20" class="err">本服已保存 20 份方案，请先删除一份。</p>
        </template>
        <p v-if="error" class="err" role="alert">{{ error }}</p>
        <div class="modal-actions">
          <button :disabled="!!busy" @click="editor = ''">取消</button>
          <button class="primary" :disabled="!!busy || !presetName || (editor !== 'delete' && (reserved || !!unavailable.length || (!existing && saved.length >= 20)))"
            @click="savePreset">{{ editor === "delete" ? "确认删除" : existing ? "确认覆盖" : "保存方案" }}</button>
        </div>
      </div>
    </UiModal>
    <UiModal v-if="confirm" title="确认操作" @close="!busy && (confirm = null)"
      ><div data-automation class="review">
        <p>
          {{
            {
              restore: "从本次备份恢复全部参与服。",
              resume: "从上次回执继续执行。",
              cancel: "取消本次预约。",
            }[confirm.method]
          }}
        </p>
        <p v-if="error" class="err">{{ error }}</p>
        <div class="modal-actions">
          <button @click="confirm = null" :disabled="!!busy">返回</button
          ><button class="primary" @click="control" :disabled="!!busy">
            确认
          </button>
        </div>
      </div></UiModal
    >
    </section>
    <JobProgress v-if="tracked" :job="tracked" :names="names" :upload="transfer" :server="server"
      :sync-error="syncError" @close="dismissProgress" @history="progressHistory" />
  </main>
</template>
<style scoped src="./workbench.css"></style>
