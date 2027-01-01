<script setup>
import { computed, ref, onMounted, onUnmounted } from 'vue'
import { useHost, useDirtyGuard } from '@tsweb/client'
import Advanced from './Dimensions.vue'
import InstallPlan from './InstallPlan.vue'
import Icon from './DimensionIcon.vue'
import ConfirmationDialog from './ConfirmationDialog.vue'
const host = useHost()
const status = ref(),
  options = ref(),
  draft = ref(),
  bridges = ref([]),
  tab = ref('overview')
const needsPlan = ref(false)
const offline = ref(''),
  error = ref(''),
  success = ref(''),
  query = ref(''),
  target = ref({}),
  confirm = ref(),
  version = ref(''),
  pending = ref(false)
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(options.value?.policy))
useDirtyGuard(() => dirty.value)
const stale = computed(() => status.value?.epoch !== options.value?.epoch)
const locked = computed(
  () =>
    pending.value || !!offline.value || status.value?.updating || status.value?.task?.stage === 'recovery',
)
const labels = {
  prepare: '准备候选版本',
  drain: '等待登录、切服及写入完成',
  bridges: '更新子服桥接',
  transfer: '交接会话',
  retiring: '释放旧版',
  complete: '已完成',
  recovery: '等待节点恢复',
  aborted: '更新已中止',
}
const tabs = [
  ['overview', 'layers', '运行概览'],
  ['worlds', 'settings', '入口与分流'],
  ['players', 'people', '在线玩家'],
  ['accounts', 'people', '中心账号'],
  ['advanced', 'settings', '高级管理'],
]
const worlds = computed(
  () =>
    options.value?.targets.map((t) => ({
      ...t,
      ...options.value.policy.targets.find((r) => r.id === t.id),
      peer: bridges.value.find((p) => p.serverId === t.serverId),
      online: status.value.players.filter((p) => p.targetId === t.id).length,
    })) ?? [],
)
const players = computed(
  () =>
    status.value?.players.filter((p) => p.name.toLowerCase().includes(query.value.trim().toLowerCase())) ??
    [],
)
const entryPaused = computed(() => status.value?.paused || status.value?.enabled === false)
const updating = computed(() => status.value?.updating)
const stage = computed(() => labels[status.value?.task?.stage] ?? '尚未执行更新')
const controller = new AbortController()
const api = (op, json) =>
  host.api('/api/dimensions/' + op, { signal: controller.signal, ...(json ? { method: 'POST', json } : {}) })
const directory = ref({ accounts: [], locks: [] }),
  search = ref(''),
  edit = ref()
let listing = 0
async function lookup() {
  const id = ++listing
  try {
    const result = await api('accounts', { query: search.value })
    if (id === listing) directory.value = result
  } catch (e) {
    error.value = e.message || '中心不可用'
  }
}
async function startOffline() {
  pending.value = true
  try {
    error.value = success.value = ''
    await api('process/start', entryPaused.value && !offline.value ? { revision: status.value.epoch } : {})
    await refresh()
  } catch (e) {
    error.value = e.message
  } finally {
    pending.value = false
  }
}
function selectTab(id) {
  tab.value = id
  edit.value = null
  if (id === 'accounts') lookup()
}
async function saveAccount() {
  const { id, name, password, group } = edit.value
  pending.value = true
  error.value = success.value = ''
  try {
    await api('saveAccount', { id, name, group, password: password || undefined })
    edit.value = null
    success.value = '中心账号已保存'
    await lookup()
  } catch (e) {
    error.value = e.message || '无法保存，请检查中心账号'
  } finally {
    pending.value = false
  }
}
let timer,
  sequence = 0
async function refresh(reset = false) {
  const turn = ++sequence
  try {
    const s = await api('status')
    const updateOptions = reset || !options.value || (!dirty.value && s.epoch !== options.value.epoch)
    const o = updateOptions ? await api('options') : null
    const peers = await api('bridges').catch(() => [])
    if (sequence !== turn || controller.signal.aborted) return
    needsPlan.value = false
    status.value = s
    bridges.value = peers
    offline.value = ''
    if (o) {
      options.value = o
      draft.value = JSON.parse(JSON.stringify(o.policy))
      version.value = o.releases.find((r) => r !== o.version) ?? ''
    }
  } catch (e) {
    const state = await api('installation').catch(() => null)
    if (sequence === turn) needsPlan.value = state?.bundled === true && state.configured === false
    if (sequence === turn) offline.value = '无法连接独立服务，请检查网关配置和进程状态。'
  }
}
onMounted(() => {
  refresh()
  timer = setInterval(() => refresh(), 3000)
})
onUnmounted(() => {
  clearInterval(timer)
  controller.abort()
})
const ask = (method, title, text, data) => {
  confirm.value = { method, title, text, data, epoch: options.value.epoch }
}
async function submit() {
  const op = confirm.value
  confirm.value = null
  if (pending.value || !op) return
  pending.value = true
  success.value = error.value = ''
  try {
    const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    const result = await api(op.method, { ...op.data, expectedEpoch: op.epoch, operationId })
    if (result.stage === 'recovery') throw Error('已切换，节点状态仍需核对')
    if (result.result && result.result !== 'completed') throw Error('切服未完成，请核对玩家所在世界')
    success.value =
      op.method === 'reload'
        ? '已切换到 ' + result.version + '，入口暂停 ' + result.pauseMs + ' ms'
        : op.method === 'configure'
          ? '配置已生效，在线玩家保留原连接。'
          : op.title + '已完成'
    await refresh(['configure', 'reload', 'stage'].includes(op.method))
    if (op.method === 'stage' && result.version !== status.value.version) version.value = result.version
  } catch (e) {
    error.value = e.message || '请求失败，请核对任务状态'
    await refresh()
  } finally {
    pending.value = false
  }
}
const fields = [
  ['connectTimeoutMs', '切服超时（毫秒）', 3000, 60000],
  ['connectionLimit', '每个 IP 同时在线', 1, 100],
  ['connectionRate', '每个 IP 每 10 秒连接次数', 1, 1000],
  ['chatRate', '未验证玩家每分钟发言', 0, 120],
]
</script>
<template>
  <section class="dv">
    <header>
      <div>
        <h1>维度多服中转</h1>
        <p>{{ entryPaused ? '入口已暂停，独立服务运行中' : status?.entryReady === false ? '入口等待可用世界' : '独立运行' }} · {{ status?.version || '正在连接' }}</p>
      </div>
      <button v-if="entryPaused && !offline && tab !== 'advanced'" data-action="resume-entry" :disabled="locked || dirty || stale" @click="startOffline"><Icon name="start" /> 恢复入口</button>
      <button @click="refresh()"><Icon name="sync" /> 刷新</button>
    </header>
    <InstallPlan v-if="needsPlan" />
    <div role="status" class="alert warn" v-else-if="offline">
      {{ offline }}
      <button :disabled="pending" @click="startOffline">启动独立服务</button>
    </div>
    <div role="alert" class="alert warn" v-if="error">{{ error }}</div>
    <div role="status" class="alert" v-if="success">{{ success }}</div>
    <template v-if="status && draft">
      <nav>
        <button v-for="[id, icon, title] in tabs" :key="id" :aria-pressed="tab === id" @click="selectTab(id)">
          <Icon :name="icon" />{{ title }}<span v-if="id === 'worlds' && dirty"> •</span>
        </button>
      </nav>
      <div v-if="updating || status.task?.stage === 'recovery'" class="alert" role="status">
        {{ stage }} · {{ status.task.waitCount }} 人处理中 · {{ status.queued }} 人排队
      </div>
      <button
        v-if="status.task?.stage === 'recovery'"
        :disabled="pending || updating || !!offline"
        @click="
          ask('recover', '核对并恢复桥接', '按独立服务已提交的版本重新核对子服并恢复不一致的节点。', {})
        "
      >
        重试恢复
      </button>
      <template v-if="tab === 'overview'">
        <div v-if="status.replicas === 1" class="alert warn" role="alert">
          当前只有一个业务实例，连接仍在运行。正在等待安全交接并补充备用实例。
        </div>
        <div v-if="status.pendingDepartures" class="alert warn" role="alert">
          仍有 {{ status.pendingDepartures }} 份离线角色等待交档，请核对原服和未确认快照。
        </div>
        <div class="metrics">
          <div>
            <span>在线玩家</span><b>{{ status.players.length }}</b>
          </div>
          <div>
            <span>切服中 / 排队</span><b>{{ status.running }} / {{ status.queued }}</b>
          </div>
          <div>
            <span>子服版本一致</span
            ><b>{{ bridges.filter((p) => p.active === status.version).length }} / {{ worlds.length }}</b>
          </div>
          <div>
            <span>中心待写入</span><b>{{ status.dirty }}</b>
          </div>
        </div>
        <div class="box release">
          <div>
            <h2>整体热重载</h2>
            <p v-if="status.replicas">
              入口上限 {{ status.maxPlayers || '按子服准入' }} · 业务实例 {{ status.replicas }} / 2 · 本次启动后接管
              {{ status.failovers }} 次
            </p>
            <p>先完成正在进行的切服。新请求自动排队，更新结束后继续。</p>
            <p v-if="status.task">
              {{
                status.task.kind === 'repair'
                  ? '补充备用实例'
                  : status.task.kind === 'config'
                    ? '配置'
                    : '版本'
              }}
              · {{ stage }}
              <span v-if="status.task.pauseMs != null"> · 入口暂停 {{ status.task.pauseMs }} ms</span>
            </p>
          </div>
          <div class="buttons">
            <button
              v-if="options.installed"
              :disabled="locked || dirty"
              @click="
                ask(
                  'stage',
                  '检查安装包',
                  '核对常驻文件并将当前市场包中的业务版本准备到所有子服。不会切换在线版本。',
                  {},
                )
              "
            >
              准备安装包
            </button>
            <select v-model="version" aria-label="候选版本" :disabled="locked">
              <option value="" disabled>没有可用候选版本</option>
              <option v-for="v in options.releases.filter((v) => v !== status.version)" :key="v">
                {{ v }}
              </option>
            </select>
            <button
              class="primary"
              :disabled="locked || stale || dirty || !version || bridges.length !== worlds.length"
              @click="
                ask(
                  'reload',
                  '确认整体热重载',
                  '将代理、SSC 和 ' +
                    worlds.length +
                    ' 个子服桥接从 ' +
                    status.version +
                    ' 切换到 ' +
                    version +
                    '。',
                  { version },
                )
              "
            >
              热重载
            </button>
          </div>
          <p v-if="dirty">请先保存或撤销分流设置。</p>
        </div>
        <div class="box">
          <h2>世界与存档</h2>
          <div v-for="w in worlds" :key="w.id" class="row">
            <div class="grow">
              <strong>{{ w.name }}</strong>
              <p>
                /{{ w.command }} ·
                {{
                  w.archiveGroupId
                    ? '共享 SSC · ' + w.archiveGroupId
                    : w.sscMode === 'local'
                      ? '独立 SSC'
                      : '客户端角色'
                }}
              </p>
              <p v-if="w.peer?.errors">桥接异常 {{ w.peer.errors }} 次 · 最近一次 {{ w.peer.lastError }}</p>
              <p v-if="Object.keys(w.peer?.conflicts ?? {}).length">
                暂忙记录
                {{
                  Object.entries(w.peer.conflicts)
                    .map(([k, n]) => k + ' × ' + n)
                    .join('，')
                }}
              </p>
            </div>
            <span>{{ w.online }} 人</span
            ><span class="badge" :class="{ bad: w.peer?.active !== status.version || w.peer?.unconfirmed }">{{
              w.peer?.active ? w.peer.active + ' · 待确认 ' + (w.peer.unconfirmed ?? 0) : '桥接不可达'
            }}</span>
          </div>
        </div>
      </template>
      <form
        v-else-if="tab === 'worlds'"
        @submit.prevent="
          ask('configure', '应用入口配置', '保存后新路由立即生效，已在线玩家不会被重新分配。', {
            policy: draft,
          })
        "
      >
        <div v-if="stale" class="alert warn">服务版本已变化，请重新载入后编辑。</div>
        <fieldset :disabled="locked || stale">
          <div class="box">
            <h2>世界分流</h2>
            <div class="fields">
              <label
                >分配方式<select v-model="draft.routingMode">
                  <option value="fill">按顺序填充</option>
                  <option value="weight">按权重分配</option>
                </select></label
              >
              <label
                >备用大厅<select v-model="draft.fallbackId" required>
                  <option
                    v-for="w in draft.targets.filter((t) => worlds.find((w) => w.id === t.id)?.enabled)"
                    :key="w.id"
                    :value="w.id"
                  >
                    {{ w.name }}
                  </option>
                </select></label
              >
            </div>
            <p>
              {{
                draft.routingMode === 'weight'
                  ? '权重越高，分配的新玩家越多。'
                  : '按下方顺序优先填充，人数阈值不限制手动切服。'
              }}
              存档组和连接地址只读。
            </p>
            <div v-for="(w, i) in draft.targets" :key="w.id" class="row">
              <label class="grow"
                >/{{ worlds[i].command }} ·
                {{ worlds[i].archiveGroupId || (worlds[i].sscMode === 'local' ? '独立 SSC' : '客户端角色')
                }}<input required maxlength="40" v-model.trim="w.name" :aria-label="'世界名称 ' + w.id"
              /></label>
              <label class="check"
                ><input type="checkbox" v-model="w.entry" :disabled="!worlds[i].enabled" />默认入口</label
              >
              <label class="check"><input type="checkbox" v-model="w.hidden" />隐藏列表项</label>
              <label class="limit"
                >{{ draft.routingMode === 'weight' ? '分配权重' : '人数阈值'
                }}<input
                  type="number"
                  required
                  min="1"
                  max="1000"
                  v-model.number="w.distributionValue"
                  :disabled="!w.entry"
              /></label>
            </div>
          </div>
          <div class="box">
            <h2>连接与限速</h2>
            <div class="fields">
              <label v-for="[k, label, min, max] in fields" :key="k"
                >{{ label }}<input required type="number" :min="min" :max="max" v-model.number="draft[k]"
              /></label>
            </div>
          </div>
        </fieldset>
        <footer>
          <p>
            {{
              !draft.targets.some((t) => t.entry)
                ? '请至少选择一个默认入口'
                : dirty
                  ? '有尚未保存的更改'
                  : '已与独立服务同步'
            }}
          </p>
          <div class="buttons">
            <button type="button" :disabled="pending" @click="refresh(true)">重新载入</button
            ><button
              class="primary"
              :disabled="!dirty || locked || stale || !draft.targets.some((t) => t.entry)"
            >
              保存并应用
            </button>
          </div>
        </footer>
      </form>
      <div v-else-if="tab === 'accounts'" class="box">
        <header>
          <h2>中心账号</h2>
          <button class="primary" :disabled="locked" @click="edit = { name: '', group: 'default' }">
            新建账号
          </button>
        </header>
        <p v-for="lock in directory.locks" :key="lock.id" class="alert warn">
          存档组 {{ lock.groups.join('、') }} 正在维护 · {{ lock.phase }} · {{ lock.id }}
        </p>
        <form class="row" @submit.prevent="lookup">
          <input
            type="search"
            v-model.trim="search"
            placeholder="按角色名查询"
            aria-label="按角色名查询"
          /><button>查询</button><small>最多显示 100 个结果</small>
        </form>
        <form class="box" v-if="edit" @submit.prevent="saveAccount">
          <h2>{{ edit.id ? '编辑离线账号' : '创建中心账号' }}</h2>
          <div class="row">
            <label
              >角色名<input v-model.trim="edit.name" required maxlength="20" :disabled="!!edit.id"
            /></label>
            <label>权限组<input v-model.trim="edit.group" required maxlength="100" /></label>
            <label
              >新密码<input
                type="password"
                v-model="edit.password"
                autocomplete="new-password"
                minlength="6"
                :placeholder="edit.id ? '留空保持不变' : '至少 6 位'"
                :required="!edit.id"
            /></label>
            <button :disabled="locked" class="primary">保存账号</button>
            <button type="button" @click="edit = null">取消</button>
          </div>
        </form>
        <p v-if="!directory.accounts.length">未找到匹配的中心账号。</p>
        <div class="row" v-for="a in directory.accounts" :key="a.id">
          <div class="grow">
            <strong>{{ a.name }}</strong>
            <p>
              {{ a.group }} · {{ a.hasPassword ? '已设密码' : '未设密码' }} · {{ a.owners.length }} 个绑定
            </p>
          </div>
          <button :disabled="locked || a.online" @click="edit = { id: a.id, name: a.name, group: a.group }">
            {{ a.online ? '在线，暂不可改' : '修改' }}
          </button>
        </div>
      </div>
      <Advanced v-else-if="tab === 'advanced'" standalone />
      <div class="box" v-else>
        <header>
          <h2>在线玩家 · {{ players.length }}</h2>
          <input type="search" placeholder="查找玩家" aria-label="查找玩家" v-model="query" />
        </header>
        <p v-if="!players.length">没有匹配的在线玩家</p>
        <div class="row" v-for="p in players" :key="p.id">
          <div class="grow">
            <strong>{{ p.name }}</strong>
            <p>
              {{ worlds.find((w) => w.id === p.targetId)?.name }} ·
              {{ p.transfer?.result === 'completed' ? '已出生' : '连接中' }}
            </p>
          </div>
          <select v-model="target[p.id]" :aria-label="p.name + ' 的目标世界'">
            <option disabled :value="undefined">选择世界</option>
            <option
              v-for="w in worlds.filter((t) => t.enabled && p.targetId !== t.id)"
              :key="w.id"
              :value="w.id"
            >
              {{ w.name }}
            </option>
          </select>
          <button
            :disabled="pending || offline || !target[p.id]"
            @click="
              ask('switch', '切换世界', p.name + ' → ' + worlds.find((w) => w.id === target[p.id])?.name, {
                sessionId: p.id,
                targetId: target[p.id],
              })
            "
          >
            {{ updating ? '排队切服' : '切服' }}
          </button>
          <button
            class="danger"
            :disabled="locked"
            @click="ask('kick', '结束连接', '确认让 ' + p.name + ' 离开服务器？', { sessionId: p.id })"
          >
            断开
          </button>
        </div>
      </div>
      <ConfirmationDialog v-if="confirm" :confirmation="confirm" @cancel="confirm = null" @confirm="submit" />
    </template>
  </section>
</template>
<style scoped src="./standalone.css"></style>
