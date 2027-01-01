<script setup>
import { reactive, ref } from 'vue'
const plan = reactive({
  listenPort: 7777,
  controlPort: 7878,
  maxPlayers: 0,
  centerBaseUrl: '',
  identity: { enabled: true },
  publicGame: false,
  automaticUpdate: false,
  worlds: [],
})
const fallback = ref(0),
  error = ref('')
function remove(i) {
  plan.worlds.splice(i, 1)
  fallback.value = 0
}
function add() {
  const n = plan.worlds.length
  plan.worlds.push({
    id: n ? 'world' + n : 'hall',
    name: n ? '世界 ' + n : '主城',
    directory: '',
    game: 7781 + n,
    rest: 7881 + n,
    group: '',
    serverId: '',
    sscMode: 'client',
    allowDirect: false,
    backupUsers: false,
  })
}
add()
function setTunnel(w, i, enabled) {
  w.tunnel = enabled ? { game: 17781 + i, rest: 17881 + i, callback: 17878 } : undefined
  w.stopped = false
}
function save() {
  error.value = ''
  if (plan.centerBaseUrl) {
    try {
      const address = new URL(plan.centerBaseUrl)
      if (
        !['https:', 'http:'].includes(address.protocol) ||
        !address.hostname ||
        address.username ||
        address.password ||
        /[?#]/.test(plan.centerBaseUrl)
      )
        throw Error()
      plan.centerBaseUrl = address.href.replace(/\/+$/, '')
    } catch {
      error.value = '中心回连地址须为不含凭据、查询或片段的 HTTP 或 HTTPS 地址'
      return
    }
  }
  const ports = [
    plan.listenPort,
    plan.controlPort,
    ...plan.worlds
      .filter((w) => !w.managed)
      .flatMap((w) => (w.tunnel ? [w.tunnel.game, w.tunnel.rest] : [w.game, w.rest])),
  ]
  if (ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535) || new Set(ports).size !== ports.length) {
    error.value = '所有端口须有效且互不重复'
    return
  }
  for (const field of ['name', 'id', 'directory'])
    if (
      new Set(
        plan.worlds.filter((w) => field !== 'directory' || !w.managed).map((w) => w[field].toLowerCase()),
      ).size !== plan.worlds.filter((w) => field !== 'directory' || !w.managed).length
    ) {
      error.value = '请核对重复的世界名、标识或目录'
      return
    }
  const serverIds = plan.worlds.map((w) => w.serverId || w.id)
  if (new Set(serverIds).size !== serverIds.length) {
    error.value = 'TSWeb 服务器 ID 不可重复'
    return
  }
  plan.worlds[fallback.value].staged = false
  for (const w of plan.worlds) {
    if (w.managed && !w.serverId) {
      error.value = '通过面板下发需要填写 TSWeb 服务器 ID'
      return
    }
    if (w.tunnel && (!w.stopped || new Set([w.game, w.rest, w.tunnel.callback]).size !== 3)) {
      error.value = '请确认远端子服停机，检查该机器的游戏、REST 和回调端口是否重复'
      return
    }
  }
  const data = {
    ...plan,
    callbackHost: plan.callbackHost || undefined,
    fallbackId: plan.worlds[fallback.value].id,
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.download = 'install.json'
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
</script>
<template>
  <form class="plan" @submit.prevent="save">
    <h2>配置独立维度服务</h2>
    <p>
      本机或挂载目录部署前先停止目标子服。通过登记子服下发时保持目标服运行并确认无人。保留原有 1.x
      安装和存档，不要覆盖旧目录。
    </p>
    <div class="fields">
      <label>游戏端口<input type="number" required v-model.number="plan.listenPort" /></label>
      <label>本机控制端口<input type="number" required v-model.number="plan.controlPort" /></label>
      <label
        >入口总上限（0 沿用子服准入）<input type="number" min="0" required v-model.number="plan.maxPlayers"
      /></label>
      <label
        >入口主机内网 IP（跨机回调）<input v-model.trim="plan.callbackHost" placeholder="同机可留空"
      /></label>
      <label
        >中心回连地址（可选）<input
          type="url"
          maxlength="2048"
          v-model.trim="plan.centerBaseUrl"
          placeholder="https://panel.example.com"
      /></label>
      <label
        >游戏监听<select v-model="plan.publicGame">
          <option :value="false">仅本机</option>
          <option :value="true">全部 IPv4 地址</option>
        </select></label
      >
    </div>
    <label><input type="checkbox" v-model="plan.identity.enabled" /> 启用中心账号</label>
    <p v-if="!plan.identity.enabled">关闭后由各服 TShock 处理登录。请使用客户端角色或独立 SSC。</p>
    <p v-if="plan.centerBaseUrl">
      子服通过此地址访问 TSWeb，支持反向代理路径前缀。请确保面板可用，保留授权请求头。
    </p>
    <p v-else>中心回连地址留空时，子服直接回调独立服务。跨机直连需要填写入口主机内网 IP。</p>
    <fieldset v-for="(w, i) in plan.worlds" :key="i">
      <legend>子服 {{ i + 1 }}</legend>
      <div class="fields">
        <label>世界名<input v-model.trim="w.name" maxlength="60" required /></label>
        <label>切服命令 / 标识<input v-model.trim="w.id" required pattern="[a-z][a-z0-9_\-]{0,31}" /></label>
        <label>游戏端口<input v-model.number="w.game" type="number" required /></label>
        <label>REST 端口<input v-model.number="w.rest" type="number" required /></label>
        <label
          >TSWeb 服务器 ID<input
            v-model.trim="w.serverId"
            placeholder="留空时使用世界标识"
            pattern="[A-Za-z0-9_\-]{1,80}"
        /></label>
        <label
          >角色存档<select v-model="w.sscMode" @change="w.group = ''">
            <option value="client">客户端角色（关闭 SSC）</option>
            <option value="local">独立 SSC（本服数据库）</option>
            <option value="shared">共享 SSC（中心存档）</option>
          </select></label
        >
        <label v-if="w.sscMode === 'shared'"
          >SSC 存档组<input
            required
            v-model.trim="w.group"
            pattern="[a-z][a-z0-9_\-]{0,31}"
            placeholder="同组共用一个角色"
        /></label>
        <label v-if="!w.managed"
          >子服根目录<input v-model.trim="w.directory" placeholder="含 ServerPlugins 的绝对路径" required
        /></label>
      </div>
      <div class="tools">
        <label v-if="fallback !== i"
          ><input type="checkbox" v-model="w.staged" /> 预装后暂不开放，稍后在高级管理验证启用</label
        >
        <label
          ><input type="checkbox" v-model="w.allowDirect" @change="w.allowDirect && (w.backupUsers = true)" />
          允许子服直连</label
        >
        <label
          ><input type="checkbox" :disabled="w.allowDirect" v-model="w.backupUsers" /> 备份到本服 Users</label
        >
        <label
          ><input
            type="checkbox"
            :disabled="w.managed"
            :checked="!!w.tunnel"
            @change="setTunnel(w, i, $event.target.checked)"
          />
          使用挂载与隧道</label
        >
        <label
          ><input type="checkbox" v-model="w.managed" @change="w.managed && setTunnel(w, i, false)" />
          通过已登记的 TSWeb 子服下发 Loader</label
        >
      </div>
      <p v-if="w.managed">
        从登记信息读取内网 IP。子服须已启用文件管理、无人且 REST 端口正确。下发后正常重启目标子服。
      </p>
      <div v-if="w.tunnel" class="fields">
        <p>
          根目录填写本机可读写的远端挂载路径。两个本机端口分别转发到远端游戏和
          REST，远端回调转回本机控制端口。所有转发仅监听回环。
        </p>
        <label
          >本机游戏转发端口<input required type="number" min="1" max="65535" v-model.number="w.tunnel.game"
        /></label>
        <label
          >本机 REST 转发端口<input required type="number" min="1" max="65535" v-model.number="w.tunnel.rest"
        /></label>
        <label
          >远端回调端口<input required type="number" min="1" max="65535" v-model.number="w.tunnel.callback"
        /></label>
        <label><input type="checkbox" required v-model="w.stopped" /> 已确认远端子服停止</label>
      </div>
      <div class="tools">
        <label><input type="radio" v-model="fallback" :value="i" /> 作为默认入口与备用大厅</label>
        <button type="button" v-if="plan.worlds.length > 1" @click="remove(i)">移除</button>
      </div>
    </fieldset>
    <button type="button" @click="add">添加子服</button>
    <label
      ><input type="checkbox" v-model="plan.automaticUpdate" />
      市场升级时自动切换兼容的业务版本（关闭时仅准备候选版）</label
    >
    <p>
      独立 SSC 保留本服存档。共享 SSC 使用中心角色，不自动导入已有角色。已有服务器请填写原 TSWeb 服务器
      ID，世界标识仅用作切服命令。子服现有游戏端口和 SSC 开关须与上方一致。
    </p>
    <p>
      下载后放入 TSWeb 数据目录的 dimensions-v2
      文件夹，重新启用本插件，再启动子服。配置文件仅在本地生成，不包含密钥。
    </p>
    <p role="alert" v-if="error">{{ error }}</p>
    <button class="primary">下载 install.json</button>
  </form>
</template>
<style scoped>
.plan {
  display: grid;
  gap: 18px;
  padding: 20px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 14px;
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 14px;
}
.fields label {
  display: grid;
  gap: 5px;
}
.tools {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-top: 12px;
}
input,
select,
button {
  border: 1px solid var(--line);
  padding: 9px;
  color: inherit;
  background: var(--card);
  border-radius: 8px;
}
button {
  width: max-content;
  cursor: pointer;
}
.primary {
  background: var(--accent);
  color: var(--card);
}
fieldset {
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 16px;
}
p,
h2 {
  margin: 0;
}
</style>
