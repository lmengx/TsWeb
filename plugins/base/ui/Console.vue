<script setup>
import { computed, ref, watch, onMounted, onUnmounted, nextTick } from "vue";
import { useHost } from "@tsweb/client";
import WorldStart from './WorldStart.vue'
const props = defineProps({ compact: Boolean, createLineWriter: Function });
const connected = ref(false);
const worldUnselected = ref(false)
// Console.ForegroundColor describes a terminal on a dark background. Resolve
// it through host tokens so existing lines also follow a theme change.
const colorMap = {
  Black: 'var(--text-primary)',
  White: 'var(--text-primary)',
  Gray: 'var(--text-primary)',
  DarkGray: 'var(--text-secondary)',
  Blue: 'var(--accent-hover)',
  DarkBlue: 'var(--accent-hover)',
  Green: 'var(--accent-secondary)',
  DarkGreen: 'var(--accent-secondary)',
  Cyan: 'var(--accent-cyan)',
  DarkCyan: 'var(--accent-cyan)',
  Red: 'var(--accent-error)',
  DarkRed: 'var(--accent-error)',
  Magenta: 'color-mix(in srgb, var(--accent-hover), var(--accent-error))',
  DarkMagenta: 'color-mix(in srgb, var(--accent-hover), var(--accent-error))',
  Yellow: 'var(--accent-warning)',
  DarkYellow: 'var(--accent-warning)',
};
let lineSequence = 0;
const host = useHost(),
  lines = ref([]),
  command = ref(""),
  busy = ref(false),
  error = ref(""),
  commandError = ref(""),
  output = ref(null);
const input = ref(null);
const canConsole = computed(() => !props.compact || host.canFeature("base:terminal"));
const chatSelected = ref(false);
const chatOnly = computed(() => !canConsole.value || chatSelected.value);
const previewText = ref("");
const inputText = computed({
  get: () => command.value || previewText.value,
  set: value => { command.value = value; },
});
let pollTimer,
  controller,
  sequence = 0;
let append = renderLine;
function renderLine(line) {
  let parsed = line;
  if (typeof line === "string") {
    try { parsed = JSON.parse(line); } catch {}
  }
  const segments = Array.isArray(parsed) ? parsed
    : Array.isArray(parsed?.segments) ? parsed.segments
    : [{ t: typeof parsed === "string" ? parsed : parsed?.message || parsed?.text || parsed?.line || JSON.stringify(parsed), c: null }];
  const date = parsed?.time ? new Date(parsed.time) : new Date();
  lines.value.push({
    id: ++lineSequence,
    time: Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("zh-CN", { hour12: false }),
    segments,
  });
  if (lines.value.length > 2000) lines.value.splice(0, lines.value.length - 2000);
  nextTick(() => {
    if (output.value) output.value.scrollTop = output.value.scrollHeight;
  });
}
async function connect() {
  const current = ++sequence;
  clearTimeout(pollTimer);
  controller?.abort();
  const abort = new AbortController();
  controller = abort;
  const serverId = host.state.serverId;
  const chat = chatOnly.value;
  lines.value = [];
  worldUnselected.value = false;
  connected.value = false;
  error.value = "";
  commandError.value = "";
  if (!serverId) return;
  append = chat ? renderLine : props.createLineWriter?.(renderLine, output.value, abort.signal, {
    input: input.value,
    previewText,
    lines,
  }) ?? renderLine;
  if (!chat && host.canAction?.("base.get.base.worlds") !== false) {
    try {
      const d = await host.api('/api/base/worlds', { headers: { 'x-server-id': serverId }, signal: abort.signal });
      if (current !== sequence) return;
      if (d?.session && d.ready === false) { worldUnselected.value = true; return; }
    } catch (err) { if (current !== sequence || err.name === 'AbortError') return; }
  }
  const endpoint = chat ? "/api/base/chat" : `/api/servers/${encodeURIComponent(serverId)}/console/logs`;
  let epoch = "", cursor = 0;
  async function poll() {
    if (current !== sequence) return;
    let delay = 1000;
    try {
      const result = await host.api(
        `${endpoint}?epoch=${encodeURIComponent(epoch)}&after=${cursor}`,
        { headers: { 'x-server-id': serverId }, signal: abort.signal },
      );
      if (current !== sequence) return;
      if (chat) {
        if (epoch && epoch !== result.epoch) lines.value = [];
        for (const { time, text } of result.messages) append({ time, text });
      } else {
        if (epoch && epoch !== result.epoch) append({ text: "游戏服日志会话已重置（重启或重新加载 Base）。" });
        else if (result.dropped) append({ text: "日志缓冲已滚动，部分旧日志已丢失。" });
        for (const line of result.logs || []) append(line);
      }
      epoch = result.epoch;
      cursor = result.cursor;
      connected.value = true;
      error.value = "";
      if (result.hasMore) delay = 50;
    } catch (err) {
      if (current !== sequence || err.name === "AbortError") return;
      connected.value = false;
      error.value = err.message;
      delay = 3000;
    }
    if (current === sequence) pollTimer = setTimeout(poll, delay);
  }
  await poll();
}

async function send() {
  if (chatOnly.value || busy.value || !host.state.serverId || !command.value.trim()) return;
  const current = sequence;
  const submitted = command.value;
  const serverId = host.state.serverId;
  busy.value = true;
  commandError.value = "";
  try {
    const result = await host.api(
      `/api/servers/${encodeURIComponent(serverId)}/command`,
      { method: "POST", json: { cmd: submitted } },
    );
    if (current !== sequence || serverId !== host.state.serverId) return;
    if (result?.error || result?.ok === false || result?.success === false || Number(result?.status) >= 400) {
      throw new Error(result.error || result.message || String(result.response || "命令执行失败"));
    }
    append(`❯ ${submitted}`);
    const response = result?.response;
    const outputLines = (Array.isArray(response) ? response : [response])
      .filter((line) => line != null).flatMap((line) => String(line).split(/\r?\n/)).filter(Boolean);
    if (outputLines.length) outputLines.forEach((line) => append({ text: line }));
    else append({ text: "命令请求成功，服务器未返回输出。" });
    if (command.value === submitted) command.value = "";
  } catch (err) {
    if (current === sequence && serverId === host.state.serverId) commandError.value = err.message;
  } finally {
    busy.value = false;
  }
}
watch([() => host.state.serverId, chatOnly], connect);
onMounted(connect);
onUnmounted(() => {
  sequence++;
  clearTimeout(pollTimer);
  controller?.abort();
});
</script>
<template>
  <section class="terminal-card" :class="{ compact, starting: worldUnselected }" :aria-label="chatOnly ? '玩家聊天' : '服务器控制台'">
    <div v-if="compact || !worldUnselected" class="terminal-header">
      <span class="terminal-title">
        <span class="status-dot" :class="{ connected }"></span>
        <span v-if="compact && canConsole" class="terminal-modes" role="group" aria-label="显示内容">
          <button type="button" :aria-pressed="!chatOnly" @click="chatSelected = false">控制台</button>
          <button type="button" :aria-pressed="chatOnly" @click="chatSelected = true">聊天</button>
        </span>
        <template v-else>{{ chatOnly ? '玩家聊天' : '服务器控制台' }}</template>
      </span>
      <span v-if="!worldUnselected" class="log-count">{{ lines.length }} 条</span>
    </div>
    <WorldStart v-if="worldUnselected" :key="host.state.serverId" @ready="connect" />
    <div v-else class="terminal-body" ref="output" aria-live="off">
      <p v-if="error" class="terminal-error" role="alert">{{ error }}</p>
      <p v-if="commandError" class="terminal-error" role="alert">{{ commandError }}</p>
      <div v-if="lines.length === 0 && !error && !commandError" class="terminal-empty">
        {{ !connected ? '未连接' : chatOnly ? '等待玩家聊天' : '已连接到面板，等待服务器日志' }}
      </div>
      <div v-for="line in lines" :key="line.id" class="terminal-line">
        <span class="line-time">{{ line.time }}</span>
        <span class="line-text">
          <span v-for="(segment, index) in line.segments" :key="index"
            :style="segment.c ? { color: colorMap[segment.c] || segment.c } : undefined">{{ segment.t }}</span>
        </span>
      </div>
    </div>
    <form v-if="!chatOnly && !worldUnselected" class="terminal-input-row" @submit.prevent="send">
      <span class="input-prefix" aria-hidden="true">❯</span>
      <input ref="input" v-model="inputText" class="terminal-input" aria-label="服务器命令"
        placeholder="输入命令..." :disabled="!host.state.serverId || busy" autocomplete="off" />
      <button class="terminal-send-btn" :disabled="busy || !host.state.serverId || !command.trim()">发送</button>
    </form>
  </section>
</template>

<style scoped>
.terminal-card {
  display: flex; flex-direction: column;
  background: var(--bg-card); border: 1px solid var(--border-light); border-radius: 14px;
  overflow: hidden;
  height: max(320px, calc(100dvh - 205px));
  min-width: 0;
}

.terminal-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-light);
  flex-shrink: 0;
}

.terminal-title {
  font-size: 0.9rem; font-weight: 700; color: var(--text-primary);
  display: flex; align-items: center; gap: 7px;
}

.status-dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: #ef4444;
  transition: background 0.3s;
}
.status-dot.connected { background: #22c55e; box-shadow: 0 0 6px rgba(34, 197, 94, 0.5); }

.terminal-modes {
  display: inline-flex; gap: 2px; padding: 3px; border-radius: 9px;
  background: var(--surface-raised);
}
.terminal-modes button {
  padding: 5px 12px; border: 0; border-radius: 6px; cursor: pointer;
  background: transparent; font: inherit; font-size: .82rem; color: var(--text-secondary);
}
.terminal-modes button:hover { color: var(--text-primary); }
.terminal-header .terminal-modes button[aria-pressed="true"] {
  background: var(--primary); color: #fff;
  box-shadow: 0 1px 3px rgb(0 0 0 / 12%);
}

.log-count { font-size: 0.72rem; color: var(--text-muted); }

.terminal-body {
  flex: 1; overflow-y: auto; overflow-x: hidden; padding: 6px 10px;
  font-family: 'Cascadia Code', 'Fira Code', 'JetBrains Mono', 'Consolas', monospace;
  font-size: 0.75rem;
  line-height: 1.6;
  background: var(--bg-secondary);
  min-height: 0; min-width: 0;
}

.terminal-empty {
  color: var(--text-muted); text-align: center; padding: 20px 0;
  font-family: inherit;
}

.terminal-line {
  display: flex; gap: 8px;
  padding: 1px 0;
  min-width: 0;
}

.line-time { color: var(--text-muted); flex-shrink: 0; opacity: 0.6; font-size: 0.7rem; min-width: 70px; }
.line-text { color: var(--text-primary); overflow-wrap: break-word; word-break: break-all; white-space: pre-wrap; min-width: 0; }

/* ── 命令块样式（非 SSE 模式） ── */
.cmd-block {
  margin: 4px 0;
  border: 1px solid rgba(99, 102, 241, 0.25);
  border-radius: 8px;
  overflow: hidden;
  background: rgba(99, 102, 241, 0.04);
}

.cmd-header {
  display: flex; align-items: center; gap: 6px;
  padding: 6px 10px;
  background: rgba(99, 102, 241, 0.08);
  border-bottom: 1px solid rgba(99, 102, 241, 0.12);
  font-size: 0.78rem;
}

.cmd-time { color: var(--text-muted); font-size: 0.7rem; opacity: 0.6; min-width: 70px; }
.cmd-prompt { color: #22c55e; font-weight: 700; }
.cmd-text { color: #e2e8f0; font-weight: 600; }

.cmd-output {
  padding: 8px 10px;
  color: #cbd5e1;
  font-size: 0.72rem;
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.5;
}

.cmd-output.cmd-loading {
  color: var(--text-muted);
  font-style: italic;
}

.terminal-input-row {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--border-light);
  background: var(--bg-tertiary);
  flex-shrink: 0;
}

.input-prefix { color: var(--accent-primary); font-weight: 700; font-size: 0.9rem; }

.terminal-input {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border: 1px solid var(--border-light); border-radius: 6px;
  background: var(--bg-input); color: var(--text-primary);
  font-family: 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
  font-size: 0.82rem;
  outline: none;
  transition: border-color 0.2s;
}
.terminal-input:focus { border-color: var(--accent-primary); }

.terminal-send-btn {
  padding: 6px 14px;
  border: 1px solid var(--accent-primary); border-radius: 6px;
  background: var(--accent-primary); color: #fff;
  font-size: 0.78rem; font-weight: 600;
  cursor: pointer; transition: all 0.15s;
  white-space: nowrap;
}
.terminal-send-btn:hover:not(:disabled) { opacity: 0.85; }
.terminal-send-btn:disabled { opacity: 0.4; cursor: default; }
.terminal-card.compact { height: 280px; }
.terminal-card.starting { height: auto; }
.terminal-error { color: var(--accent-error); margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 480px) {
  .terminal-header { padding: 12px; }
  .terminal-input-row { padding: 8px; gap: 6px; }
}
</style>
