<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { UiModal } from "@tsweb/client";
import UiSelect from "../../../client/ui/UiSelect.vue";
import { encryptLoginPassword } from "../../../client/core/login-crypto.js";
import Glyph from "./AutomationIcon.vue";
import { modes, modeOf, uploadStatus } from "./backup-policy.js";

const props = defineProps({ server: String, request: Function, snapshot: String, canTransfer: Boolean });
const emit = defineEmits(["busy"]);
const state = ref(null), busy = ref(""), error = ref(""), message = ref("");
const removing = ref(false), rows = ref([]), loading = ref(false), listError = ref("");
const selected = ref(props.snapshot || "");
const form = reactive({ account: "", bucket: "tlry-backups", accessKeyId: "", secretAccessKey: "", mode: "off" });
const running = (job) => ["queued", "packing", "uploading"].includes(job.status);
const jobs = computed(() => state.value?.jobs || []);
const active = computed(() => jobs.value.some(running));
const changed = computed(() => state.value?.configured && Boolean(
  form.account !== state.value.account || form.bucket !== state.value.bucket ||
  form.accessKeyId || form.secretAccessKey || form.mode !== modeOf(state.value)
));
const time = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const snapshots = computed(() =>
  rows.value.filter(row => !row.unavailable && !row.failed).map(row => ({
    value: row.key,
    label: (row.world || row.key.slice(0, 8)) + " · " + time(row.created),
    detail: { backup: "整服备份", reset: "开档前", rollback: "恢复前" }[row.kind] || "本地备份",
    keywords: row.key,
  })),
);
const chosen = computed(() => snapshots.value.find(row => row.value === selected.value));
const pending = computed(() => !!busy.value || active.value);
let timer, disposed = false;
function reset() {
  Object.assign(form, {
    account: state.value?.account || "",
    bucket: state.value?.bucket || "tlry-backups",
    mode: modeOf(state.value),
    accessKeyId: "",
    secretAccessKey: "",
  });
  removing.value = false;
  error.value = message.value = "";
}
async function loadRows() {
  if (!props.canTransfer || loading.value) return;
  loading.value = true;
  listError.value = "";
  try {
    const data = await props.request("storage", { method: "POST", json: { action: "list" } });
    if (disposed) return;
    rows.value = data.items;
    if (!selected.value) selected.value = snapshots.value[0]?.value || "";
  } catch (e) {
    if (!disposed) listError.value = e.message;
  } finally {
    loading.value = false;
  }
}
async function send(action, key) {
  if (busy.value || (action === "upload" && !props.canTransfer)) return;
  clearTimeout(timer);
  busy.value = action;
  const interactive = action !== "status";
  if (interactive) {
    emit("busy", true);
    message.value = "";
  }
  error.value = "";
  try {
    const post = (json) => props.request("cloud", { method: "POST", json });
    const data = { action, key };
    if (action === "test" || action === "save") {
      const { account, bucket, accessKeyId, secretAccessKey, mode } = form;
      if (!account || !bucket) throw Error("请填写 Cloudflare 账户 ID 和存储桶名称");
      Object.assign(data, { account, bucket, automatic: mode !== "off", resetOnly: mode === "reset" });
      if (accessKeyId || secretAccessKey) {
        if (!accessKeyId || !secretAccessKey) throw Error("请同时填写 Access Key ID 和 Secret Access Key");
        const { publicKey, keyId } = await post({ action: "challenge" });
        if (disposed) return;
        data.keyId = keyId;
        data.encryptedKeys = await encryptLoginPassword(publicKey, JSON.stringify([accessKeyId, secretAccessKey]));
        if (disposed) return;
      } else if (!state.value.configured || state.value.account !== account || state.value.bucket !== bucket) {
        throw Error("首次配置或更换账户、存储桶时，请填写两项 R2 密钥");
      }
    }
    const result = await post(data);
    if (disposed) return;
    const first = !state.value;
    state.value = result;
    if (first || action === "save" || action === "clear") reset();
    if (action === "test") message.value = "存储桶可读写" + (changed.value || !result.configured ? "，尚未保存" : "");
    if (action === "save") message.value = "已保存「" + props.server + "」的 R2 设置";
    if (action === "clear") message.value = "已移除本服配置，云端文件已保留。";
  } catch (e) {
    if (!disposed) error.value = e.message;
  } finally {
    busy.value = "";
    if (!disposed && interactive) emit("busy", false);
    if (!disposed && active.value) timer = setTimeout(() => send("status"), 2200);
  }
}
onMounted(() => {
  send("status");
  loadRows();
});
onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(timer);
});
</script>
<template>
  <section class="workbench cloud" aria-label="Cloudflare R2">
    <div class="cloud-grid">
      <section class="panel config">
        <div class="line">
          <h2><Glyph name="cloud" />Cloudflare R2 配置</h2>
          <span v-if="state" class="indicator" :class="{ ready: state.configured && !changed }"><i />
            {{ changed ? "有未保存的修改" : state.configured ? "已配置" : "未配置" }}
          </span>
        </div>
        <div v-if="!state && !error" role="status">正在读取配置…</div>
        <fieldset v-if="state" :disabled="pending" @input="message = ''">
          <legend>自动上传</legend>
          <div class="policy">
            <label v-for="item in modes" :key="item.value">
              <input type="radio" name="automation-policy" :value="item.value" v-model="form.mode" />
              <span><strong>{{ item.value === 'off' ? '关闭' : item.value === 'reset' ? '仅开档前的旧档' : '所有新备份' }}</strong></span>
            </label>
          </div>
          <h3>存储桶与密钥</h3>
          <div class="fields">
            <label>账户 ID<input v-model.trim="form.account" autocomplete="off" placeholder="Cloudflare Account ID" spellcheck="false" /></label>
            <label>存储桶名称<input v-model.trim="form.bucket" autocomplete="off" placeholder="tlry-backups" spellcheck="false" /></label>
            <label>Access Key ID<input v-model.trim="form.accessKeyId" autocomplete="off" :placeholder="state.tail ? '已保存 ···· ' + state.tail : 'R2 访问密钥 ID'" spellcheck="false" /></label>
            <label>Secret Access Key<input v-model.trim="form.secretAccessKey" autocomplete="new-password" type="password" :placeholder="state.configured ? '已保存 · 留空沿用' : 'R2 机密访问密钥'" /></label>
          </div>
          <small v-if="!state.configured">需要此桶的 R2 对象读写密钥。</small>
          <small v-else-if="state.account !== form.account || state.bucket !== form.bucket">更换账户或存储桶后，请重新填写密钥。</small>
          <div class="line form-actions">
            <button v-if="state.configured" class="plain" @click="removing = true">移除配置</button>
            <button v-if="changed" @click="reset">撤销修改</button>
            <button @click="send('test')">{{ busy === "test" ? "测试中…" : "测试连接" }}</button>
            <button class="primary" @click="send('save')">{{ busy === "save" ? "正在验证…" : "验证并保存" }}</button>
          </div>
        </fieldset>
        <p v-if="active">有备份正在上传，完成后可修改配置。</p>
        <div v-if="error && !removing" role="alert" class="feedback err">{{ error }} <button v-if="!state" @click="send('status')">重新读取</button></div>
        <div v-if="message" role="status" class="feedback">{{ message }}</div>
      </section>
      <div class="transfer">
        <section v-if="canTransfer" class="panel manual">
          <div class="line">
            <h2><Glyph name="upload" />手动上传</h2>
            <a href="https://bak.tlry.me/" target="_blank" rel="noopener noreferrer">备份下载站<Glyph name="external" /></a>
          </div>
          <p v-if="state && !state.configured">请先保存 R2 配置。</p>
          <div v-if="listError" class="list-error"><p role="alert">无法读取本地备份 · {{ listError }}</p><button @click="loadRows">重试</button></div>
          <div v-else class="snapshot-field">
            <span>本地备份</span>
            <UiSelect v-model="selected" :options="snapshots" :disabled="pending || loading" label="本地快照"
              search-label="搜索世界、时间或编号" :placeholder="loading ? '正在读取…' : '暂无可用备份'" hide-detail />
          </div>
          <button class="primary submit" :disabled="!chosen || pending || changed || !state?.configured" @click="send('upload', selected)">
            <Glyph name="upload" />上传到 R2
          </button>
          <small v-if="changed">请先保存或撤销修改。</small>
        </section>
        <section class="panel transfers">
          <div class="line">
            <h2><Glyph name="restore" />上传记录</h2>
            <button :disabled="!!busy" @click="send('status')">刷新</button>
          </div>
          <div class="empty" v-if="!jobs.length">暂无上传记录</div>
          <div class="entries">
            <article v-for="job in jobs" :key="job.key">
              <div class="line">
                <strong :title="job.key">{{ rows.find(row => row.key === job.key)?.world || job.key.slice(0, 8) }}</strong>
                <span class="badge" :class="{ completed: job.status === 'done', err: job.error }">{{ uploadStatus(job) }}</span>
              </div>
              <small>{{ time(job.updated) }}<template v-if="job.bytes"> · {{ job.bytes < 104858 ? Math.ceil(job.bytes / 1024) + " KiB" : (job.bytes / 1048576).toFixed(1) + " MiB" }}</template></small>
              <progress v-if="running(job)" max="100" :value="job.status === 'uploading' ? job.percent : undefined" />
              <div v-if="job.error" class="line"><small class="err">{{ job.error }}</small>
                <button v-if="canTransfer" :disabled="pending || changed" @click="send('upload', job.key)">重试</button>
              </div>
            </article>
          </div>
        </section>
      </div>
    </div>
    <UiModal v-if="removing" title="移除 Cloudflare R2 配置" @close="!busy && (removing = false)">
      <div data-automation class="review">
        <p>停止{{ server }}的自动上传，删除面板保存的密钥和上传记录。已上传的云端文件会保留。</p>
        <p v-if="error" role="alert" class="err">{{ error }}</p>
        <div class="modal-actions">
          <button :disabled="!!busy" @click="removing = false">取消</button>
          <button :disabled="pending" class="err" @click="send('clear')">确认移除</button>
        </div>
      </div>
    </UiModal>
  </section>
</template>
<style scoped src="./workbench.css"></style>
<style scoped>
.cloud-grid { display:grid; grid-template-columns: minmax(0,1.4fr) minmax(330px,1fr); align-items:start; gap:20px; }
.cloud .panel { padding:22px 24px; }
.line, .manual a, .policy label, .list-error { display:flex; align-items:center; gap:10px; }
.line, .list-error { justify-content:space-between; flex-wrap:wrap; }
.manual a { color:var(--accent); text-decoration:none; font-size:13px; gap:5px; }
.manual a:hover { text-decoration:underline; }
.manual a .nav-icon { width:15px; }
.transfer, .policy, .snapshot-field, .fields label { display:grid; min-width:0; gap:8px; }
.cloud .transfer { gap:20px; }
.cloud h3, .cloud legend { font-size:14px; font-weight:620; margin:0 0 10px; padding:0; }
.cloud fieldset, .cloud h3 { margin-top:22px; }
.cloud label { margin:0; color:var(--text); font-size:13px; }
.policy { grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); }
.policy label { cursor:pointer; padding:11px 12px; border:1px solid var(--line); border-radius:11px; background:var(--surface-solid); }
.policy label:has(:checked) { border-color:var(--ok); background:var(--tint); }
.cloud .policy input[type=radio] { flex:none; width:16px; height:16px; margin:0; accent-color:#087457; }
.policy strong, article strong { font-weight:570; }
.policy small,.manual small { display:block; margin-top:3px; }
.fields { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:13px 15px; font-size:13px; margin-bottom:9px; }
.fields input, .cloud .snapshot-field button.ui-select { width:100%; min-width:0; color:var(--text); background:var(--input); border:1px solid var(--border); border-radius:9px; padding:10px 12px; font:inherit; justify-content:space-between; }
.fields input:focus { outline:2px solid var(--accent); outline-offset:1px; }
.cloud .form-actions { justify-content:flex-end; gap:8px; margin-top:20px; padding-top:18px; border-top:1px solid var(--line); }
.cloud .plain { background:none; border:none; margin-right:auto; color:var(--muted); padding-inline:0; }
.cloud .plain:hover { color:var(--danger); }
.cloud .feedback { margin-top:12px; }
.cloud p { font-size:13px; color:var(--muted); margin:12px 0; }
.snapshot-field { margin:18px 0 14px; font-size:13px; }
.cloud .submit, progress {width:100%; }
progress { accent-color:var(--accent); height:5px; display:block; margin-top:8px; }
.entries { max-height:390px; overflow:auto; }
.entries article { border-top:1px solid var(--line); padding:14px 0; }
.entries article:last-child { padding-bottom:0; }
.transfers > .line { margin-bottom:12px; }
.cloud .transfers button { padding:5px 10px; white-space:nowrap; }
.cloud .empty { padding:28px 6px; }
@container(max-width:850px) { .cloud-grid { grid-template-columns:1fr; } }
@container(max-width:530px) {
  .fields { grid-template-columns:1fr; }
  .cloud .panel { padding:16px; }
  .cloud .form-actions { gap:6px; }
  .cloud .form-actions button { padding:8px 10px; }
}
</style>
