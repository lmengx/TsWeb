<script setup>
import { ref, onMounted } from "vue";
import { UiModal } from "@tsweb/client";
import NavIcon from "../../../client/ui/NavIcon.vue";
import Glyph from "./AutomationIcon.vue";
const props = defineProps({ serverName: String, request: Function });
const emit = defineEmits(["close", "saved"]);
const config = ref(null),
  browse = ref(null),
  folder = ref(""),
  keep = ref(0),
  migrate = ref(false),
  capacity = ref(null),
  name = ref(""),
  busy = ref(""),
  error = ref("");
const space = (n) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(2) + " GiB"
    : (n / 1048576).toFixed(1) + " MiB";
async function run(action, path) {
  if (busy.value) return;
  busy.value =
    action === "inspect" || action === "capacity"
      ? "正在统计"
      : action === "browse"
        ? "读取目录"
        : migrate.value
          ? "正在校验迁移"
          : "正在保存";
  error.value = "";
  try {
    const result = await props.request("storage", {
      method: "POST",
      json: {
        action,
        folder: path,
        keep: keep.value,
        migrate: migrate.value,
        revision: config.value?.revision,
      },
    });
    if (action === "capacity") {
      capacity.value = result;
      return;
    }
    if (action === "save") {
      emit("saved", result.moved);
      return;
    }
    name.value = "";
    if (action === "browse") {
      browse.value = result;
      return;
    }
    if (!config.value) keep.value = result.keep;
    config.value = result;
    folder.value = result.folder;
    browse.value = null;
    migrate.value = false;
    capacity.value = null;
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = "";
  }
}
function toggleMigration(event) {
  capacity.value = null;
  migrate.value = event.target.checked;
  if (migrate.value) run("capacity", folder.value);
}
function choose() {
  const path = browse.value.path;
  const part = name.value.trim();
  if (/[\\/]/.test(part)) {
    error.value = "请填写单个文件夹名称";
    return;
  }
  run(
    "inspect",
    part
      ? path.replace(/[\\/]$/, "") + (path.includes("\\") ? "\\" : "/") + part
      : path,
  );
}
onMounted(() => run("inspect"));
</script>
<template>
  <UiModal
    :title="browse ? '选择备份目录' : '本地备份设置'"
    :close-on-backdrop="false"
    @close="!busy && emit('close')"
  >
    <div class="review storage-form" data-automation>
      <fieldset :disabled="!!busy">
        <template v-if="browse">
          <div class="drive-row">
            <button
              v-for="drive in browse.drives"
              :key="drive"
              @click="run('browse', drive)"
            >
              {{ drive }}
            </button>
            <small v-if="browse.free != null"
              >可用 {{ space(browse.free) }}</small
            >
          </div>
          <template v-if="browse.path">
            <div class="file-path">
              <button aria-label="上一级" @click="run('browse', browse.parent)">
                <Glyph name="up" /></button
              >{{ browse.path }}
            </div>
            <div class="directories">
              <button
                v-for="dir in browse.children"
                :key="dir"
                @click="run('browse', dir)"
              >
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.7"
                >
                  <path d="M3 5h7l2 3h9v12H3Z" />
                </svg>
                {{ dir.split(/[\\/]/).pop() }}
              </button>
              <small v-if="!browse.children.length">没有可选子目录</small>
              <small v-if="browse.truncated"
                >仅显示前 500 项，也可直接输入路径。</small
              >
            </div>
            <label class="date"
              >新建文件夹<input v-model="name" placeholder="可选，保存时创建"
            /></label>
          </template>
          <div class="modal-actions">
            <button
              @click="
                browse = null;
                error = '';
              "
            >
              返回
            </button>
            <button class="primary" :disabled="!browse.path" @click="choose">
              {{ busy || "选择此目录" }}
            </button>
          </div>
        </template>
        <template v-else>
          <div class="section-title">
            <h2><NavIcon name="server" />{{ serverName }}</h2>
            <button @click="run('browse', config?.nearby || '')">浏览磁盘</button>
          </div>
          <label class="date"
            >游戏机上的备份目录
            <span class="path-line"
              ><input
                v-model="folder"
                class="backup-path"
                :title="folder"
                placeholder="输入绝对路径"
                @keydown.enter.prevent="run('inspect', folder)"
              />
              <button :disabled="!folder" @click="run('inspect', folder)">
                检查
              </button></span
            >
          </label>
          <template v-if="config">
            <div class="disk-meta">
              <span>本服后续备份使用此目录</span
              ><button @click="run('inspect', config.default)">恢复默认</button>
            </div>
            <div v-if="config.folder === folder" class="disk-meter">
              <div class="section-title">
                <strong>可用 {{ space(config.free) }}</strong
                ><small>预计占用 {{ space(config.bytes) }}</small>
              </div>
              <div class="disk-track">
                <i
                  :style="{
                    width: 100 - (config.free / config.total) * 100 + '%',
                  }"
                /><b
                  :style="{
                    width:
                      (Math.min(config.bytes, config.free) / config.total) *
                        100 +
                      '%',
                  }"
                />
              </div>
              <details class="actual-path">
                <summary>实际保存位置</summary>
                <span>{{ config.path }}</span>
              </details>
              <small v-if="!config.enough" class="err"
                >空间不足，请更换目录</small
              >
            </div>
            <label class="timing"
              >保留最近<span
                ><input
                  type="number"
                  v-model.number="keep"
                  min="0"
                  max="999"
                />份</span
              ></label
            >
            <small>{{
              keep
                ? "现有 " + config.count + " 份。任务成功后清理超出数量的本地备份，跳过受保护项。"
                : "0 表示保留全部本地备份。"
            }}</small>
            <label
              v-if="config.outside && config.folder === folder"
              class="check"
            >
              <span>迁移其他目录的 {{ config.outside }} 份备份</span
              ><input type="checkbox" :checked="migrate" @change="toggleMigration" />
            </label>
            <small v-if="migrate && capacity && capacity.shortfall" class="err">迁移还缺 {{ space(capacity.shortfall) }}，请更换目录。</small>
            <small v-else-if="migrate && capacity">需复制 {{ space(capacity.migrationBytes) }}，校验后移除原副本。</small>
          </template>
          <div class="modal-actions">
            <button @click="emit('close')">取消</button>
            <button
              class="primary"
              :disabled="
                !config?.enough ||
                config.folder !== folder ||
                (migrate && (!capacity || capacity.shortfall > 0)) ||
                !Number.isInteger(keep) ||
                keep < 0 ||
                keep > 999
              "
              @click="run('save', folder)"
            >
              {{ busy || (migrate ? "保存并迁移" : "保存本地设置") }}
            </button>
          </div>
        </template>
        <p role="alert" class="err" v-if="error">{{ error }}</p>
      </fieldset>
    </div>
  </UiModal>
</template>

<style scoped src="./workbench.css"></style>
<style scoped>
.storage-form .section-title { margin:0; }
.actual-path { font-size:12px; color:var(--muted); margin-top:10px; }
.actual-path summary { cursor:pointer; }
.actual-path summary::after { content:""; display:inline-block; margin:0 5px 3px; width:6px; height:6px; border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:rotate(45deg); }
.actual-path[open] summary::after { transform:rotate(225deg); margin-bottom:0; }
.actual-path span { user-select:all; display:block; margin-top:6px; }
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.drive-row small {
  margin-left: auto;
}
.disk-meta button,
.directories svg {
  color: var(--accent);
}
.path-line,
.disk-meta,
.drive-row,
.file-path {
  display: flex;
  align-items: center;
  gap: 8px;
}
.path-line input {
  flex: 1;
}
.disk-meta {
  justify-content: space-between;
  margin: -6px 0 15px;
  color: var(--muted);
  font-size: 12px;
}
.disk-meta button {
  background: none;
  font-size: 12px;
  border: 0;
  padding: 2px;
}
.disk-meter {
  padding: 14px;
  background: var(--tint);
  border-radius: 11px;
  margin-bottom: 10px;
}
.disk-meter .section-title {
  flex-wrap: wrap;
}
.disk-track {
  margin-top: 11px;
  display: flex;
  border-radius: 6px;
  height: 6px;
  overflow: hidden;
  background: var(--border);
}
.disk-track i {
  background: var(--primary);
}
.disk-track b {
  min-width: 2px;
  background: var(--ok);
}
.drive-row {
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.file-path {
  font-size: 13px;
  line-height: 1.35;
}
.directories {
  overflow: auto;
  max-height: 205px;
  margin: 12px 0;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.directories button {
  display: flex;
  width: 100%;
  background: none;
  border: none;
  justify-content: flex-start;
  text-align: left;
}
.directories button:hover {
  background: var(--tint);
}
.directories svg {
  flex-shrink: 0;
}
.directories small {
  display: block;
  padding: 12px;
  text-align: center;
}
</style>
