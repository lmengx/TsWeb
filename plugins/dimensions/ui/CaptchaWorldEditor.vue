<script setup>
import DimensionSelect from './DimensionSelect.vue'
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
const props = defineProps({ settings: Object, request: Function, disabled: Boolean, maintenance: Boolean, mainCity: Boolean })
const resource = computed(() => props.mainCity ? 'main-city-world' : props.maintenance ? 'maintenance-world' : 'captcha-world')
const field = name => (props.mainCity ? 'mainCityWorld' : props.maintenance ? 'maintenanceWorld' : 'captchaWorld') + name
const emit = defineEmits(['busy'])
const assets = ref([]), asset = ref(null), preview = ref(''), error = ref(''), busy = ref(false), confirmDelete = ref(false), input = ref(null)
let alive = true, generation = 0
const automatic = computed({ get: () => props.settings.spawnX === null, set: value => {
  props.settings.spawnX = value ? null : Math.max(1, asset.value?.spawnX ?? 1)
  props.settings.spawnY = value ? null : Math.max(3, asset.value?.spawnY ?? 3)
} })
const point = computed(() => automatic.value ? { x: asset.value?.spawnX, y: asset.value?.spawnY } : { x: props.settings.spawnX, y: props.settings.spawnY })
const pointStyle = computed(() => ({ left: ((point.value.x + .5) / asset.value.width * 100) + '%', top: ((point.value.y + .5) / asset.value.height * 100) + '%' }))
function setBusy(value) { busy.value = value; emit('busy', value) }
async function list() {
  try { const data = await props.request(resource.value + 's'); if (alive) assets.value = data.assets || [] }
  catch (err) { if (alive && err.name !== 'AbortError') error.value = err.message }
}
async function load(id = props.settings.assetId) {
  const current = ++generation; confirmDelete.value = false
  if (!id) { asset.value = null; preview.value = ''; return }
  error.value = ''
  try {
    const data = await props.request(resource.value + '?id=' + encodeURIComponent(id))
    if (alive && current === generation) { asset.value = data.asset; preview.value = data.preview }
  } catch (err) { if (alive && current === generation && err.name !== 'AbortError') { asset.value = null; preview.value = ''; error.value = err.message } }
}
function choose() { props.settings.spawnX = null; props.settings.spawnY = null }
async function upload(event) {
  const file = event.target.files?.[0]; event.target.value = ''
  if (!file || busy.value || props.disabled) return
  if (!(props.maintenance ? /\.(trb|tsb)$/i : /\.trb$/i).test(file.name)) { error.value = `无法导入「${file.name}」：只接受 ${props.maintenance ? '.tsb / .trb' : '.trb'} 建筑文件（tsweb-building v1 / raw14）。旧 .tsb 使用同一格式，可改为 .trb；其它格式仅改扩展名无效。`; return }
  if (!file.size) { error.value = `无法导入「${file.name}」：文件为空（0 字节），请重新导出建筑后上传。`; return }
  if (file.size > 32 * 1024 * 1024) { error.value = `无法导入「${file.name}」：文件大小 ${(file.size / 1024 / 1024).toFixed(2)} MiB（${file.size} 字节），超过 32 MiB 上限，请缩小建筑区域后重新导出。`; return }
  setBusy(true); error.value = ''; const current = ++generation
  try {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('浏览器无法读取本地文件，请确认文件存在且有读取权限后重新选择')); reader.onabort = () => reject(new Error('本地文件读取已中断，请重新选择文件')); reader.readAsDataURL(file)
    })
    if (!alive) return
    const response = await props.request(resource.value, { method: 'POST', json: { name: file.name, data } })
    if (!alive || current !== generation) return
    asset.value = response.asset; preview.value = response.preview
    assets.value = [response.asset, ...assets.value.filter(row => row.id !== response.asset.id)]
    props.settings.source = props.maintenance && /\.tsb$/i.test(file.name) ? 'tsb' : 'trb'; props.settings.assetId = response.asset.id; choose()
  } catch (err) { if (alive && err.name !== 'AbortError') error.value = err.message.startsWith('导入「') ? err.message : `导入「${file.name}」失败：${err.message}` }
  finally { if (alive) setBusy(false) }
}
async function remove() {
  if (busy.value || props.disabled || !props.settings.assetId) return
  const id = props.settings.assetId; setBusy(true); error.value = ''
  try {
    await props.request(resource.value + '?id=' + encodeURIComponent(id), { method: 'DELETE' })
    if (!alive) return
    assets.value = assets.value.filter(row => row.id !== id); props.settings.assetId = ''; choose(); confirmDelete.value = false
  } catch (err) { if (alive && err.name !== 'AbortError') error.value = err.message }
  finally { if (alive) setBusy(false) }
}
function selectPoint(event) {
  if (props.disabled || busy.value || !asset.value) return
  const bounds = event.currentTarget.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  props.settings.spawnX = Math.max(0, Math.min(asset.value.width - 1, Math.floor((event.clientX - bounds.left) / bounds.width * asset.value.width)))
  props.settings.spawnY = Math.max(0, Math.min(asset.value.height - 1, Math.floor((event.clientY - bounds.top) / bounds.height * asset.value.height)))
}
watch(() => props.settings.assetId, id => { if (asset.value?.id !== id) load(id) }, { immediate: true })
onMounted(list); onUnmounted(() => { alive = false; generation++ })
</script>
<template>
  <section class="captcha-world-editor" data-captcha-world>
    <div class="world-heading"><h3>{{ mainCity ? '主城世界内容' : maintenance ? '维护世界内容' : '验证码世界内容' }}</h3><span>由维度虚拟提供 · 每人独立</span></div>
    <label class="world-source">内容来源<DimensionSelect v-model="settings.source" :data-field="field('Source')" :disabled="disabled || busy"><option value="builtin">内置简易世界</option><option value="trb">{{ maintenance ? '自定义 TSB / TRB 建筑' : '自定义 TRB 建筑' }}</option><option v-if="maintenance && settings.source === 'tsb'" value="tsb">自定义 TSB 建筑</option></DimensionSelect></label>
    <template v-if="settings.source !== 'builtin'">
      <div class="file-actions"><DimensionSelect v-model="settings.assetId" :data-field="field('Asset')" :aria-label="mainCity ? '选择主城建筑' : maintenance ? '选择维护建筑' : '选择验证码建筑'" :disabled="disabled || busy" @change="choose"><option value="">选择已上传的建筑</option><option v-for="row in assets" :key="row.id" :value="row.id">{{ row.name }} · {{ row.width }}×{{ row.height }}</option></DimensionSelect><button type="button" data-action="upload-captcha-world" :disabled="disabled || busy" @click="input.click()">{{ busy ? '正在处理…' : maintenance ? '上传 .tsb / .trb' : '上传 .trb' }}</button><input ref="input" :data-field="field('File')" type="file" :accept="maintenance ? '.tsb,.trb' : '.trb'" hidden @change="upload" /></div>
      <p class="help">支持 tsweb-building v1（raw14，gzip 或 none）建筑。文件最多 32 MiB，宽、高最多各 1024 格。{{ mainCity ? '直接接受 .tsb / .trb；上传后需保存中心账号与主城配置才会应用。' : maintenance ? '直接接受 .tsb / .trb；上传后需保存子服维护配置才会应用。' : '旧 .tsb 内容兼容，可改扩展名后上传。上传后需保存验证码世界配置才会应用。' }}</p>
      <template v-if="asset && asset.id === settings.assetId">
        <div class="file-meta"><strong>{{ asset.name }}</strong><span>{{ asset.width }} × {{ asset.height }} 格</span><button type="button" data-action="remove-captcha-world" :disabled="disabled || busy" @click="confirmDelete = !confirmDelete">删除此文件</button></div>
        <div v-if="confirmDelete" class="delete-confirm"><span>删除未使用的文件？已保存配置引用的建筑不能删除。</span><button type="button" :disabled="disabled || busy" @click="remove">确认删除文件</button><button type="button" :disabled="busy" @click="confirmDelete = false">取消</button></div>
        <div v-if="preview" class="preview-scroll"><button type="button" class="preview-map" aria-label="点击建筑预览选择出生点" :disabled="disabled || busy" @click="selectPoint"><img :src="'data:image/png;base64,' + preview" alt="TRB 建筑图格概览" draggable="false" /><span v-if="point.y >= 0" class="spawn-marker" :style="pointStyle" aria-hidden="true">＋</span></button></div>
        <label class="automatic-spawn"><input v-model="automatic" :data-field="field('AutoSpawn')" type="checkbox" :disabled="disabled || busy" />自动选择出生点</label>
        <p v-if="automatic" class="help">{{ point.y < 0 ? '建筑内未找到足够的站立空间，将出生在建筑上方。' : `自动出生点：X ${point.x}，Y ${point.y}。` }}也可点击预览或手动填写坐标。</p>
        <div v-else class="spawn-fields"><label>出生点 X<input v-model.number="settings.spawnX" :data-field="field('SpawnX')" type="number" min="1" :max="asset.width - 2" :disabled="disabled || busy" required /></label><label>出生点 Y<input v-model.number="settings.spawnY" :data-field="field('SpawnY')" type="number" min="3" :max="asset.height - 2" :disabled="disabled || busy" required /></label></div>
        <p class="help">坐标相对建筑左上角，从 0 开始，出生点为脚部所在格。脚下需有支撑，周围至少留出 3×4 格无碰撞、无液体空间。预览为图格概览；保留建筑图格、墙、液体、线路、涂色、帧和标牌正文，箱子物品与实体逻辑不运行。</p>
      </template>
      <button v-else-if="settings.assetId && !error" type="button" :disabled="busy" @click="load()">正在读取建筑 / 点击重试</button>
    </template>
    <p v-else class="help">{{ mainCity ? '使用内置石质平台，不需要上传文件。每个连接独享主城，可走动并接入配置的聊天频道；完成账号验证后按去向设置进入世界。' : maintenance ? '使用内置石质平台，不需要上传文件。维护场景无需验证码，可使用切服命令离开，维护结束后自动返回原服。' : '使用内置石质平台，不需要上传文件。自定义建筑只改变验证场景，验证码规则与隔离方式保持一致。' }}</p>
    <p v-if="error" role="alert" class="asset-error">{{ error }}<button type="button" :disabled="busy" @click="list(); load()">重新读取</button></p>
  </section>
</template>
<style scoped>
.captcha-world-editor{margin:0 0 22px;border:1px solid var(--border);border-radius:10px;padding:16px;background:var(--surface)}.world-heading,.file-actions,.file-meta,.delete-confirm{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.world-heading{justify-content:space-between;margin-bottom:15px}.world-heading h3{font-size:13px;margin:0}.world-heading>span,.file-meta>span{font-size:11px;color:var(--muted)}.world-source{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:12px}.world-source select{flex:1}.file-actions{margin-top:14px}.file-actions select{flex:1;min-width:140px}.captcha-world-editor select,.captcha-world-editor input[type=number]{box-sizing:border-box;background:var(--input);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:9px 10px;font:inherit;min-width:0}.help{color:var(--muted);font-size:11px;line-height:1.8;margin:10px 0 0}.file-meta{margin:14px 0 10px;font-size:12px}.file-meta strong{overflow-wrap:anywhere}.file-meta button{margin-left:auto}.delete-confirm{font-size:11px;line-height:1.7;margin:10px 0;color:var(--muted)}.preview-scroll{max-height:320px;overflow:auto;border:1px solid var(--border);border-radius:8px;background:var(--input)}.captcha-world-editor button.preview-map{display:block;position:relative;border:0;border-radius:0;margin:0;padding:0;width:100%;cursor:crosshair;line-height:0;background:transparent}.preview-map img{display:block;width:100%;height:auto;image-rendering:pixelated}.spawn-marker{position:absolute;transform:translate(-50%,-50%);color:#fff;font-weight:700;font-size:22px;line-height:1;text-shadow:0 0 3px #000,0 0 3px #000;pointer-events:none}.automatic-spawn{display:flex;gap:8px;align-items:center;margin-top:14px;font-size:12px;color:var(--text)}.automatic-spawn input{accent-color:var(--accent)}.spawn-fields{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}.spawn-fields label{display:flex;flex-direction:column;gap:7px;color:var(--muted);font-size:12px}.asset-error{color:var(--danger);font-size:12px;line-height:1.8}.asset-error button{margin-left:8px}.captcha-world-editor :focus-visible{outline:2px solid var(--accent);outline-offset:2px}

.dimension-select{min-width:0}
 .world-source>.dimension-select,.file-actions>.dimension-select{flex:1}
</style>
