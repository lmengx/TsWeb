<script setup>
import DimensionSelect from './DimensionSelect.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { UiModal } from '@tsweb/client'
const props = defineProps({ standalone:Boolean, emptyRegistry:Boolean, identityEnabled:Boolean, archiveGroups: Array, servers: Array, targets: Array, revision: Number, request: Function })
const emit = defineEmits(['close', 'complete'])
const row = ref({ serverId: '', name: '', command: '', host: '', port: 7777 })
const step = ref(1), job = ref(null), busy = ref(true), error = ref(''), password = ref(''), pendingJobs = ref([])
let timer, alive = true
onMounted(async () => {
  try { const result = await props.request('worlds/jobs'); if (alive) pendingJobs.value = result.jobs ?? [] }
  catch (err) { if (alive) error.value = err.message }
  finally { if (alive) busy.value = false }
})
onUnmounted(() => { alive = false; clearTimeout(timer); password.value = '' })
function resume(saved) {
  job.value = saved; row.value = { ...saved.target }; step.value = 3; password.value = ''; error.value = ''
  if (saved.phase === 'deploying' && !saved.expired && saved.revision === props.revision) timer = setTimeout(check, 500)
}
async function discard(saved) {
  busy.value = true; error.value = ''
  try { await props.request('worlds/cancel', { method: 'POST', json: { jobId: saved.id } }); pendingJobs.value = pendingJobs.value.filter(item => item.id !== saved.id) }
  catch (err) { error.value = err.message }
  finally { busy.value = false }
}
const choices = computed(() => props.servers.filter(s => s.enabled !== false && !props.targets.some(t => t.serverId === s.id) && !pendingJobs.value.some(job => job.target.serverId === s.id)))
function select() { const server = choices.value.find(s => s.id === row.value.serverId); if (server && props.standalone) Object.assign(row.value,{name:server.name,host:server.host||'使用登记地址',port:server.staged?server.port:7777,command:server.command||'',staged:!!server.staged,sscMode:'local',allowDirect:false,backupUsers:false,group:''})
  else if (server && !row.value.name) row.value.name = server.name }
async function prepare() {
  busy.value = true; error.value = ''
  try { const result = await props.request('worlds/prepare', { method: 'POST', json: { revision: props.revision, target: row.value } }); if (!alive) return; job.value = result; step.value = 3; timer = setTimeout(check, 500) }
  catch (err) { error.value = err.message }
  finally { busy.value = false }
}
async function check() {
  clearTimeout(timer)
  if (!alive || busy.value) return
  busy.value = true; error.value = ''
  try {
    job.value = await props.request('worlds/check', { method: 'POST', json: { jobId: job.value.id, password: password.value } })
    if (job.value.phase === 'complete') emit('complete', job.value)
    else if (job.value.phase === 'deploying') timer = setTimeout(check, 2000)
  } catch (err) { error.value = err.message }
  finally { password.value = ''; busy.value = false }
}
async function close() {
  if (busy.value) return
  clearTimeout(timer)
  if (job.value && job.value.phase !== 'complete') {
    busy.value = true; error.value = ''
    try { await props.request('worlds/cancel', { method: 'POST', json: { jobId: job.value.id } }) }
    catch (err) { error.value = err.message; busy.value = false; return }
    busy.value = false
  }
  emit('close')
}
</script>
<template>
  <UiModal title="添加世界" :close-on-backdrop="!busy" @close="close">
    <div class="dimensions-editor world-wizard">
      <ol class="wizard-steps"><li :class="{ current: step === 1 }">1 选择已有世界</li><li :class="{ current: step === 2 }">2 游戏连接</li><li :class="{ current: step === 3 }">3 部署与验证</li></ol>
      <p v-if="error" role="alert" class="wizard-error">{{ error }}</p>
      <form v-if="step === 1" @submit.prevent="step = 2">
        <div v-if="pendingJobs.length" class="pending-jobs">
          <p>发现未完成的添加任务，可继续验证或取消后重新添加。</p>
          <div v-for="saved in pendingJobs" :key="saved.id" class="pending-job">
            <span>{{ saved.target.name }} · {{ saved.message }}{{ saved.expired || saved.revision !== revision ? '（配置已变化或任务已过期，请取消后重新添加）' : '' }}</span>
            <button type="button" :disabled="busy" @click="resume(saved)">继续添加</button>
            <button type="button" :disabled="busy" @click="discard(saved)">取消任务</button>
          </div>
        </div>
        <p v-if="standalone">可选预装节点或登记在 TSWeb 的新子服。下发前请确认目标服无人、已启用文件管理，使用中心账号时，跨机部署需设置可达的中心回连地址或内网回调。验证通过后开放路由。</p>
        <p v-else>选择已在 TSWeb 登记的服务器。下发 DLL 和管理连接沿用该服务器，游戏连接地址在下一步独立填写。</p>
        <label>已有世界<DimensionSelect v-model="row.serverId" data-field="wizard-server" required @change="select"><option disabled value="">请选择</option><option v-for="server in choices" :key="server.id" :value="server.id">{{ server.name }}</option></DimensionSelect></label>
        <p v-if="!choices.length">{{ pendingJobs.length ? '没有其他可添加的服务器，可继续或取消上方任务。' : '没有可添加的服务器，请先在服务器管理中登记。' }}</p>
        <footer><button type="button" :disabled="busy" @click="close">取消</button><button type="submit" class="primary" :disabled="busy || !row.serverId">下一步</button></footer>
      </form>
      <form v-else-if="step === 2" @submit.prevent="prepare">
        <div class="wizard-fields"><label>世界名称<input v-model.trim="row.name" data-field="wizard-name" required maxlength="60" /></label><label>切服命令<input v-model.trim="row.command" data-field="wizard-command" required maxlength="128" pattern="[a-zA-Z][a-zA-Z0-9_\-]*(?:[ \t]+[a-zA-Z0-9_\-]+)*" placeholder="world build（不含 /）" /><small>支持带参数，游戏内输入 /world build。</small></label><label>游戏 IP / 域名<input v-model.trim="row.host" :readonly="standalone" data-field="wizard-host" required placeholder="独立填写游戏连接地址" /></label><label>游戏端口<input v-model.number="row.port" :readonly="standalone && row.staged" data-field="wizard-port" type="number" min="1" max="65535" required /></label></div>
        <template v-if="standalone && !row.staged">
          <p v-if="!identityEnabled">当前使用 TShock 原生身份与存档。中心账号策略将在启用后生效。</p>
          <label>角色存档<select v-model="row.sscMode" data-field="wizard-storage" @change="row.group=''"><option value="local">独立 SSC</option><option value="shared" :disabled="!archiveGroups?.length">已有共享组</option><option value="client">客户端角色</option></select></label>
          <label v-if="row.sscMode==='shared'">共享存档组<select v-model="row.group" data-field="wizard-group" required>
            <option value="" disabled>选择已有共享存档组</option>
            <option v-for="group in archiveGroups" :key="group.id" :value="group.id">{{ group.name }}</option>
          </select></label>
          <label><input type="checkbox" v-model="row.allowDirect" @change="row.allowDirect && (row.backupUsers=true)" />允许直连</label>
          <label><input type="checkbox" v-model="row.backupUsers" :disabled="row.allowDirect" />备份 Users</label>
        </template>
        <p>{{ (standalone ? emptyRegistry : !targets.length) ? '首个验证成功的世界将自动设为默认世界与故障回退大厅。' : '添加完成后可在入口配置中设为默认世界。' }}</p>
        <footer><button type="button" :disabled="busy" @click="step = 1">上一步</button><button type="submit" class="primary" :disabled="busy">{{ busy ? '正在请求下发…' : standalone && row.staged ? '核对桥接并继续' : '部署 DLL 并继续' }}</button></footer>
      </form>
      <div v-else>
        <ul class="checks"><li>{{ job.steps?.deploy ? '✓' : '○' }} DLL 文件与运行版本一致</li><li>{{ job.steps?.pairing ? '✓' : '○' }} 管理接口与签名配对</li><li>{{ job.steps?.protocol ? '✓' : '○' }} 游戏 IP / 端口签名握手</li></ul>
        <p role="status" :class="{ 'wizard-error': job.phase === 'error' }">{{ job.message }}</p>
        <label>验证用游戏密码（仅游戏服要求时填写）<input v-model="password" data-field="wizard-password" type="password" autocomplete="off" maxlength="256" /></label>
        <p>密码仅用于本次协议验证，不保存。游戏客户端连接时仍直接接收子服的密码请求。</p>
        <footer><button type="button" :disabled="busy" @click="close">取消添加</button><button type="button" class="primary" :disabled="busy" @click="check">{{ busy ? '正在验证…' : job.phase === 'error' ? '重新验证' : '验证并完成添加' }}</button></footer>
      </div>
    </div>
  </UiModal>
</template>
<style scoped>
.pending-jobs{margin-bottom:24px;padding:16px;border:1px solid var(--border);border-radius:8px;background:var(--surface-raised)}.pending-jobs p{margin-bottom:12px}.pending-job{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px}.pending-job span{flex:1 1 200px;line-height:1.7;color:var(--muted)}
.world-wizard{font-size:13px;color:var(--text)}p{color:var(--muted);line-height:1.8;margin:0 0 20px}.wizard-steps{display:flex;gap:14px;list-style:none;padding:0;margin:0 0 25px;color:var(--muted);flex-wrap:wrap}.current{color:var(--accent);font-weight:600}label{display:flex;flex-direction:column;gap:9px;color:var(--muted);margin:0 0 20px}input,select{box-sizing:border-box;width:100%;min-width:0;padding:11px 12px;border:1px solid var(--border);border-radius:8px;background:var(--input);color:var(--text);font:inherit}.wizard-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px}footer{display:flex;justify-content:flex-end;gap:10px;margin-top:24px;padding-top:18px;border-top:1px solid var(--border)}button{font:inherit;padding:9px 13px;border:1px solid var(--border);border-radius:8px;background:var(--surface-raised);color:var(--text);cursor:pointer}button.primary{background:var(--primary);color:white}button:disabled{opacity:.45;cursor:not-allowed}.wizard-error{color:var(--danger)}.checks{list-style:none;padding:0;margin:0 0 24px;display:grid;gap:14px;color:var(--muted)}@media(max-width:600px){.wizard-fields{grid-template-columns:1fr}.wizard-steps{font-size:12px;gap:8px}}

.dimension-select{min-width:0}
</style>
