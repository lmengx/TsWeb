<script setup>
import DimensionSelect from "./DimensionSelect.vue";
import ImportPreview from "./ImportPreview.vue";
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { UiModal, useDirtyGuard } from "@tsweb/client";
const props = defineProps({
  request: Function,
  targets: Array,
  disabled: Boolean,
});
const accounts = ref([]),
  mappings = ref([]),
  query = ref(""),
  groupFilter = ref(""),
  error = ref(""),
  message = ref(""),
  busy = ref(false),
  loaded = ref(false);
const preview = ref(null),
  source = ref(""),
  activeDialog = ref(""),
  discard = ref(false);
const createName = ref(""),
  createGroup = ref("default"),
  editing = ref(null),
  qq = ref(""),
  editBaseline = ref(""),
  archiveAccount = ref(""),
  archiveTarget = ref(""),
  replaceArchive = ref(false);
const page = ref(1),
  pageSize = 20;
let alive = true,
  generation = 0;
const filtered = computed(() =>
  accounts.value.filter(
    (a) =>
      a.name.toLocaleLowerCase().includes(query.value.toLocaleLowerCase()) &&
      (!groupFilter.value || a.group === groupFilter.value),
  ),
);
const accountGroups = computed(() =>
  [...new Set(accounts.value.map((a) => a.group))].sort(),
);
const pages = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / pageSize)),
);
const visibleAccounts = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize),
);
watch([query, groupFilter], () => {
  page.value = 1;
});
watch(pages, (value) => {
  page.value = Math.min(page.value, value);
});
const hasDraft = computed(() =>
  activeDialog.value === "create"
    ? !!createName.value || createGroup.value !== "default"
    : activeDialog.value === "edit"
      ? JSON.stringify(editing.value) !== editBaseline.value || !!qq.value
      : false,
);
useDirtyGuard(() => hasDraft.value);
const formatDate = (value) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "尚未访问";
const editedAccount = computed(() =>
  accounts.value.find((a) => a.id === editing.value?.id),
);
const localMappings = (id) => mappings.value.filter((m) => m.accountId === id);
const serverName = (id) =>
  props.targets.find((t) => t.serverId === id)?.name ?? id;
function open(kind, account) {
  error.value = "";
  preview.value = null;
  activeDialog.value = kind;
  if (account) {
    editing.value = {
      id: account.id,
      name: account.name,
      group: account.group,
      password: "",
    };
    editBaseline.value = JSON.stringify(editing.value);
    qq.value = "";
  }
}
function close(force = false) {
  if (busy.value) return;
  if (hasDraft.value && !force) {
    discard.value = true;
    return;
  }
  activeDialog.value = "";
  editing.value = null;
  createName.value = "";
  createGroup.value = "default";
  qq.value = "";
  preview.value = null;
  replaceArchive.value = false;
  error.value = "";
  discard.value = false;
}
async function run(action) {
  if (busy.value || props.disabled) return;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    await action();
  } catch (e) {
    if (alive && e.name !== "AbortError") error.value = e.message;
  } finally {
    if (alive) busy.value = false;
  }
}
async function load() {
  const current = ++generation;
  const r = await props.request("accounts");
  if (alive && current === generation) {
    accounts.value = r.accounts;
    mappings.value = r.mappings;
    loaded.value = true;
  }
}
async function create() {
  await run(async () => {
    await props.request("accounts", {
      method: "POST",
      json: { name: createName.value, group: createGroup.value },
    });
    if (alive) {
      activeDialog.value = "";
      createName.value = "";
      createGroup.value = "default";
      message.value = "中心账号已创建，无默认密码。";
    }
    await load();
  });
}
async function edit() {
  await run(async () => {
    const row = editing.value;
    await props.request("accounts", {
      method: "PUT",
      json: {
        id: row.id,
        name: row.name,
        group: row.group,
        ...(row.password ? { password: row.password } : {}),
      },
    });
    if (alive) {
      activeDialog.value = "";
      editing.value = null;
      message.value = "账号已保存，下次连接使用新的中心身份。";
    }
    await load();
  });
}
async function bind() {
  await run(async () => {
    await props.request("accounts/bind", {
      method: "POST",
      json: {
        id: editing.value.id,
        owner: { provider: "onebot", subject: qq.value },
      },
    });
    if (alive) {
      qq.value = "";
      message.value = "QQ 身份已绑定。";
    }
    await load();
  });
}
async function readImport() {
  await run(async () => {
    const r = await props.request("accounts/preview", {
      method: "POST",
      json: { targetId: source.value },
    });
    if (!alive) return;
    preview.value = r;
  });
}
async function importAccounts(selection) {
  await run(async () => {
    const r = await props.request("accounts/import", {
      method: "POST",
      json: { jobId: preview.value.jobId, ...selection },
    });
    if (alive) {
      preview.value = null;
      activeDialog.value = "";
      const rejected = r.results.filter((a) => a.result === "rejected").length;
      const uuidSkipped = r.results.filter(
        (a) => a.result === "uuid-skipped",
      ).length;
      message.value = `已处理 ${r.results.length - rejected - uuidSkipped} 个来源账号${rejected ? `，${rejected} 个用户名被拒绝并跳过` : ""}${uuidSkipped ? `，${uuidSkipped} 个 UUID 异常账号未选择导入` : ""}，原有中心 ID 和 QQ 关联保留。`;
    }
    await load();
  });
}
async function importArchive() {
  await run(async () => {
    await props.request("archives/import", {
      method: "POST",
      json: {
        accountId: archiveAccount.value,
        targetId: archiveTarget.value,
        revision: archiveRevision.value,
        replace: replaceArchive.value,
      },
    });
    if (alive) {
      message.value = "角色来源已导入中心存档。";
      replaceArchive.value = false;
      await readArchive();
    }
  });
}
const archiveRevision = ref(null),
  archiveInfo = ref(null);
let archiveGeneration = 0;
async function readArchive() {
  const current = ++archiveGeneration;
  archiveRevision.value = null;
  archiveInfo.value = null;
  if (!archiveAccount.value || !archiveTarget.value) return;
  try {
    const r = await props.request(
      "archives/info?" +
        new URLSearchParams({
          accountId: archiveAccount.value,
          targetId: archiveTarget.value,
        }),
    );
    if (alive && current === archiveGeneration) {
      archiveInfo.value = r;
      archiveRevision.value = r.revision;
    }
  } catch (e) {
    if (alive && current === archiveGeneration) error.value = e.message;
  }
}
watch([archiveAccount, archiveTarget], () => {
  replaceArchive.value = false;
  readArchive();
});
onMounted(() => run(load));
onUnmounted(() => {
  alive = false;
  generation++;
  archiveGeneration++;
});
</script>
<template>
  <section class="accounts-panel">
    <header class="accounts-heading">
      <div>
        <h2>
          中心账号 <span>{{ accounts.length }}</span>
        </h2>
        <p>统一登录与 QQ 关联，各服保留自己的本地 ID。</p>
      </div>
      <div class="toolbar-actions">
        <button
          :disabled="busy || disabled"
          data-account-action="archive"
          @click="open('archive')"
        >
          初始化角色</button
        ><button
          :disabled="busy || disabled"
          data-account-action="import"
          @click="open('import')"
        >
          从 TShock 导入</button
        ><button
          class="primary"
          :disabled="busy || disabled"
          data-account-action="create"
          @click="open('create')"
        >
          ＋ 创建账号
        </button>
      </div>
    </header>
    <p v-if="error && !activeDialog" role="alert" class="feedback error">
      {{ error }}<button @click="run(load)" :disabled="busy">重新读取</button>
    </p>
    <p v-if="message" role="status" class="feedback success">{{ message }}</p>
    <div class="account-summary">
      <div>
        <span class="summary-icon" aria-hidden="true">◎</span
        ><span
          >中心账号<strong>{{ accounts.length }}<small>个</small></strong></span
        >
      </div>
      <div>
        <span
          >已绑定 QQ<strong
            >{{ accounts.filter((a) => a.owners.length).length
            }}<small>个账号</small></strong
          ></span
        >
      </div>
      <div>
        <span
          >已设置密码<strong
            >{{ accounts.filter((a) => a.hasPassword).length
            }}<small>个账号</small></strong
          ></span
        >
      </div>
      <p>账号统一托管<br />房屋归属与历史 ID 保留</p>
    </div>
    <div class="account-list">
      <div class="list-toolbar">
        <label class="search-field"
          ><svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 4 4" /></svg
          ><input
            v-model="query"
            type="search"
            placeholder="搜索玩家名…"
            aria-label="搜索玩家" /></label
        ><DimensionSelect v-model="groupFilter" aria-label="筛选权限组">
          <option value="">全部权限组</option>
          <option v-for="group in accountGroups" :key="group" :value="group">
            {{ group }}
          </option></DimensionSelect
        ><span class="result-count">{{ filtered.length }} 个账号</span
        ><button
          class="refresh-button"
          :disabled="busy || disabled"
          @click="run(load)"
        >
          {{ busy ? "读取中…" : "刷新" }}
        </button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>玩家</th>
              <th>中心权限组</th>
              <th>登录凭据</th>
              <th>本地 ID 映射</th>
              <th>最后访问</th>
              <th class="manage-column">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in visibleAccounts" :key="a.id">
              <td>
                <div class="account-name">
                  <span class="avatar" aria-hidden="true">{{
                    a.name.slice(0, 1)
                  }}</span>
                  <div>
                    <strong>{{ a.name }}</strong
                    ><small
                      >注册于
                      {{ formatDate(a.registeredAt).split(" ")[0] }}</small
                    >
                  </div>
                </div>
              </td>
              <td>
                <span class="group-badge">{{ a.group }}</span>
              </td>
              <td data-label="登录凭据">
                <span class="credential"
                  ><i :class="{ good: a.hasPassword }" />{{
                    a.hasPassword ? "已设置密码" : "未设置密码"
                  }}</span
                ><small
                  >{{ a.uuids.length }} 个 UUID ·
                  {{ a.owners.length ? "QQ 已绑定" : "QQ 未绑定" }}</small
                >
              </td>
              <td data-label="本地 ID 映射">
                <span v-if="!localMappings(a.id).length" class="muted"
                  >暂无映射</span
                ><span
                  v-for="m in localMappings(a.id).slice(0, 2)"
                  :key="m.serverId"
                  class="mapping"
                  >{{ serverName(m.serverId) }}
                  <code>#{{ m.localId }}</code></span
                ><small v-if="localMappings(a.id).length > 2"
                  >另 {{ localMappings(a.id).length - 2 }} 个服务器</small
                >
              </td>
              <td class="date-column" data-label="最后访问">
                {{ formatDate(a.lastAccessedAt) }}
              </td>
              <td class="manage-column">
                <button
                  class="edit-button"
                  :aria-label="'管理账号 ' + a.name"
                  :disabled="busy || disabled"
                  @click="open('edit', a)"
                >
                  管理 <span aria-hidden="true">↗</span>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="!visibleAccounts.length" class="accounts-empty">
        <span aria-hidden="true">◎</span>
        <h3>
          {{
            !loaded
              ? "正在读取账号…"
              : query || groupFilter
                ? "没有匹配的账号"
                : "从第一个中心账号开始"
          }}
        </h3>
        <p>
          {{
            query || groupFilter
              ? "尝试其他玩家名，或清除权限组筛选。"
              : "已有 TShock 玩家可直接导入，新玩家也可以手动创建。"
          }}
        </p>
      </div>
      <footer class="list-footer">
        <span>第 {{ page }} / {{ pages }} 页 · 每页 {{ pageSize }} 个</span>
        <div>
          <button :disabled="page <= 1" aria-label="上一页账号" @click="page--">
            上一页</button
          ><button
            :disabled="page >= pages"
            aria-label="下一页账号"
            @click="page++"
          >
            下一页
          </button>
        </div>
      </footer>
    </div>
    <UiModal
      v-if="activeDialog"
      :title="
        {
          create: '创建中心账号',
          edit: '管理中心账号',
          import: '从 TShock 导入账号',
          archive: '初始化共享角色存档',
        }[activeDialog]
      "
      :close-on-backdrop="!busy"
      :contained="activeDialog === 'import' && !!preview"
      @close="close()"
    >
      <div
        class="dimensions-account-dialog"
        :class="{
          'import-dialog': activeDialog === 'import',
          'preview-open': activeDialog === 'import' && !!preview,
        }"
      >
        <p v-if="error" role="alert" class="feedback error">{{ error }}</p>
        <p
          v-if="
            message && (activeDialog === 'edit' || activeDialog === 'archive')
          "
          role="status"
          class="feedback success"
        >
          {{ message }}
        </p>
        <form v-if="activeDialog === 'create'" @submit.prevent="create">
          <p class="dialog-description">
            创建后由中心托管身份，QQ 可认领尚未绑定的账号。
          </p>
          <div class="form-grid">
            <label
              >玩家名<input
                v-model.trim="createName"
                minlength="1"
                maxlength="20"
                required
                placeholder="1–20 个字符"
                autofocus /></label
            ><label
              >中心权限组<input
                v-model.trim="createGroup"
                maxlength="100"
                required
            /></label>
          </div>
          <div class="dialog-note">
            新账号没有默认密码。绑定 QQ 后，玩家可在 QQ 端设置密码。
          </div>
          <footer class="dialog-actions">
            <button type="button" :disabled="busy" @click="close()">取消</button
            ><button class="primary" :disabled="busy || disabled">
              {{ busy ? "创建中…" : "创建账号" }}
            </button>
          </footer>
        </form>
        <form v-if="activeDialog === 'edit' && editing" @submit.prevent="edit">
          <div class="edit-identity">
            <span class="avatar large">{{ editing.name.slice(0, 1) }}</span>
            <div>
              <h3>{{ editing.name }}</h3>
              <small>中心账号 · {{ editing.id }}</small>
            </div>
          </div>
          <div class="form-grid">
            <label
              >玩家名<input
                v-model.trim="editing.name"
                minlength="1"
                maxlength="20"
                required /></label
            ><label
              >中心组名<input
                v-model.trim="editing.group"
                maxlength="100"
                required
            /></label>
          </div>
          <label
            >新密码 <span class="label-hint">留空保留当前密码</span
            ><input
              v-model="editing.password"
              type="password"
              autocomplete="new-password"
          /></label>
          <section class="edit-section">
            <h4>QQ 身份</h4>
            <p
              v-for="owner in accounts.find((a) => a.id === editing.id)
                ?.owners || []"
              :key="owner.provider + owner.subject"
              class="owner"
            >
              {{ owner.provider }} · {{ owner.subject }}
            </p>
            <div class="bind-row">
              <label
                >关联 QQ<input
                  v-model.trim="qq"
                  inputmode="numeric"
                  pattern="[0-9]+"
                  placeholder="输入 QQ 号" /></label
              ><button
                type="button"
                :disabled="busy || disabled || !qq"
                @click="bind"
              >
                关联 QQ
              </button>
            </div>
          </section>
          <section class="edit-section">
            <h4>本地 ID 映射</h4>
            <p class="dialog-description">
              各服 ID 永久独立，用于兼容房屋等历史数据。
            </p>
            <div
              v-for="m in localMappings(editing.id)"
              :key="m.serverId"
              class="mapping-detail"
            >
              <span>{{ serverName(m.serverId) }}</span
              ><code>#{{ m.localId }}</code>
            </div>
            <p
              v-if="!localMappings(editing.id).length"
              class="dialog-description"
            >
              暂无映射，首次对接时建立。
            </p>
          </section>
          <details class="login-records">
            <summary>查看登录记录与受信 UUID</summary>
            <div class="record-grid">
              <div>
                <h5>原注册时间</h5>
                <p>{{ formatDate(editedAccount?.registeredAt) }}</p>
              </div>
              <div>
                <h5>最后访问</h5>
                <p>{{ formatDate(editedAccount?.lastAccessedAt) }}</p>
              </div>
            </div>
            <h5>受信 UUID</h5>
            <p
              v-for="u in editedAccount?.uuids || []"
              :key="u.value"
              class="uuid-record"
            >
              <code>{{ u.value }}</code
              ><small>登记于 {{ formatDate(u.enrolledAt) }}</small>
            </p>
            <p v-if="!editedAccount?.uuids?.length">暂无受信 UUID</p>
            <h5>已知 IP</h5>
            <p class="ip-record">
              {{ editedAccount?.knownIPs?.join(" · ") || "暂无访问记录" }}
            </p>
          </details>
          <footer class="dialog-actions">
            <button type="button" :disabled="busy" @click="close()">取消</button
            ><button class="primary" :disabled="busy || disabled">
              {{ busy ? "保存中…" : "保存账号" }}
            </button>
          </footer>
        </form>
        <template v-if="activeDialog === 'import'"
          ><div class="import-steps">
            <span :class="{ current: !preview }"><b>1</b>选择来源</span
            ><i /><span :class="{ current: preview }"
              ><b>2</b>预览与冲突处理</span
            >
          </div>
          <template v-if="!preview"
            ><p class="dialog-description">
              首次导入选择一个来源服，继承原有密码哈希、UUID、组名和访问记录。
            </p>
            <label
              >来源服务器<DimensionSelect v-model="source" required>
                <option value="">选择来源服</option>
                <option
                  v-for="target in targets"
                  :key="target.id"
                  :value="target.id"
                >
                  {{ target.name }}
                </option>
              </DimensionSelect></label
            >
            <div class="dialog-note">
              已有中心账号时，可以跳过、替换或逐个选择。其他子服可仅建立本地 ID
              映射，不覆盖中心凭据。
            </div>
            <footer class="dialog-actions">
              <button :disabled="busy" @click="close()">取消</button
              ><button
                class="primary"
                :disabled="busy || disabled || !source"
                @click="readImport"
              >
                {{ busy ? "读取中…" : "读取导入预览 →" }}
              </button>
            </footer></template
          >
          <ImportPreview
            v-else
            :preview="preview"
            :source-name="targets.find((t) => t.id === source)?.name ?? source"
            :busy="busy"
            :disabled="disabled"
            @back="preview = null"
            @confirm="importAccounts"
          />
        </template>
        <template v-if="activeDialog === 'archive'"
          ><p class="dialog-description">
            将一个来源服的角色写入该账号所属的共享存档组。请先完成本地 ID 映射。
          </p>
          <div class="form-grid">
            <label
              >中心账号<DimensionSelect v-model="archiveAccount">
                <option value="">请选择账号</option>
                <option v-for="a in accounts" :key="a.id" :value="a.id">
                  {{ a.name }}
                </option>
              </DimensionSelect></label
            ><label
              >来源服务器<DimensionSelect v-model="archiveTarget">
                <option value="">请选择来源服</option>
                <option
                  v-for="target in targets.filter((t) => t.archiveGroupId)"
                  :key="target.id"
                  :value="target.id"
                >
                  {{ target.name }}
                </option>
              </DimensionSelect></label
            >
          </div>
          <p v-if="!targets.some((t) => t.archiveGroupId)" class="dialog-note">
            还没有加入共享存档的子服，请先在中心设置中配置存档组。
          </p>
          <div class="archive-version">
            <span>当前中心存档版本</span
            ><strong
              >{{ archiveRevision === null ? "尚未读取" : archiveRevision
              }}{{
                archiveInfo?.exists
                  ? "（已有存档）"
                  : archiveRevision !== null
                    ? "（尚无存档）"
                    : ""
              }}</strong
            >
          </div>
          <label class="check"
            ><input
              v-model="replaceArchive"
              type="checkbox"
            />确认覆盖该组中已有角色存档</label
          >
          <div class="dialog-note">
            覆盖会替换该账号在整组服务器中的角色，版本变化后需要重新读取。
          </div>
          <footer class="dialog-actions">
            <button :disabled="busy" @click="close()">完成</button
            ><button
              class="primary"
              :disabled="
                busy ||
                disabled ||
                !archiveAccount ||
                !archiveTarget ||
                archiveRevision === null ||
                (archiveInfo?.exists && !replaceArchive)
              "
              @click="importArchive"
            >
              {{ busy ? "导入中…" : "从来源服初始化角色" }}
            </button>
          </footer></template
        >
      </div>
    </UiModal>
    <UiModal v-if="discard" title="放弃账号修改？" @close="discard = false"
      ><div class="dimensions-account-dialog">
        <p class="dialog-description">
          尚未保存的内容会丢失。已完成的 QQ 绑定不受影响。
        </p>
        <footer class="dialog-actions">
          <button @click="discard = false">继续编辑</button
          ><button class="primary" @click="close(true)">放弃修改</button>
        </footer>
      </div></UiModal
    >
  </section>
</template>
<style scoped>
.accounts-panel {
  color: var(--text);
  min-width: 0;
}
.accounts-heading,
.toolbar-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.accounts-heading {
  margin: 7px 0 24px;
}
.accounts-heading h2 {
  font-size: 21px;
  margin: 0 0 8px;
}
.accounts-heading h2 > span {
  font: 12px var(--mono);
  color: var(--muted);
  vertical-align: middle;
  padding: 4px 8px;
  background: var(--surface-raised);
  border-radius: 6px;
  margin-left: 7px;
}
p,
small {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.8;
  margin: 0;
}
small {
  display: block;
  font-size: 10px;
}
button,
input,
select {
  font: inherit;
  font-size: 12px;
  box-sizing: border-box;
}
button {
  border: 1px solid var(--border);
  background: var(--surface-solid);
  color: var(--text);
  padding: 9px 13px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
}
button:hover:not(:disabled) {
  border-color: var(--accent);
}
button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
button.primary {
  background: var(--primary);
  color: #fff;
  border-color: transparent;
}
input,
select {
  padding: 10px 12px;
  border: 1px solid var(--border);
  background: var(--input);
  color: var(--text);
  border-radius: 7px;
  min-width: 0;
  width: 100%;
}
:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
.account-summary {
  display: grid;
  grid-template-columns: 1.1fr 1fr 1fr auto;
  gap: 24px;
  padding: 24px 28px;
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 12px;
  margin-bottom: 22px;
}
.account-summary > div {
  display: flex;
  align-items: center;
  gap: 15px;
}
.account-summary > div > span {
  font-size: 11px;
  color: var(--muted);
}
.account-summary strong {
  font: 600 27px var(--mono);
  display: block;
  color: var(--text);
  margin-top: 8px;
}
.account-summary strong small {
  display: inline;
  font: 11px sans-serif;
  margin-left: 8px;
  color: var(--muted);
}
.account-summary .summary-icon {
  display: grid;
  place-items: center;
  width: 45px;
  height: 45px;
  color: var(--accent);
  font-size: 27px;
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  border-radius: 12px;
}
.account-summary > p {
  font-size: 11px;
  border-left: 1px solid var(--border);
  padding-left: 26px;
  align-self: center;
}
.account-list {
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--surface-solid);
}
.list-toolbar {
  padding: 17px 20px;
  display: flex;
  gap: 12px;
  align-items: center;
}
.search-field {
  display: flex;
  gap: 9px;
  align-items: center;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 0 12px;
  width: min(290px, 45%);
}
.search-field svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.7;
  flex-shrink: 0;
}
.search-field input {
  border: 0;
  background: transparent;
  padding: 10px 0;
  outline: 0;
}
.search-field:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.list-toolbar > select {
  width: 145px;
}
.result-count {
  color: var(--muted);
  font-size: 11px;
  margin-left: auto;
}
.refresh-button {
  padding: 7px 11px;
}
.table-wrap {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-size: 12px;
}
th {
  background: var(--input);
  font-size: 11px;
  color: var(--muted);
  font-weight: 500;
  padding: 13px 20px;
  white-space: nowrap;
  border-block: 1px solid var(--border);
}
td {
  padding: 17px 20px;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
}
tbody tr:hover {
  background: color-mix(in srgb, var(--accent) 2%, transparent);
}
td strong {
  font-size: 13px;
}
td small {
  margin-top: 5px;
}
.account-name {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 130px;
}
.avatar {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent) 9%, var(--surface-solid));
  color: var(--accent);
  font-size: 13px;
  flex-shrink: 0;
}
.avatar.large {
  width: 48px;
  height: 48px;
  font-size: 20px;
}
.group-badge {
  display: inline-block;
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 4px 8px;
  font: 11px var(--mono);
}
.credential {
  font-size: 11px;
  white-space: nowrap;
}
.credential i {
  display: inline-block;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--muted);
  margin-right: 6px;
}
.credential i.good {
  background: var(--ok);
}
.mapping {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11px;
  line-height: 1.8;
  white-space: nowrap;
}
.mapping code {
  font: 10px var(--mono);
  color: var(--muted);
}
.muted,
.date-column {
  color: var(--muted);
  font-size: 11px;
}
.date-column {
  white-space: nowrap;
}
.manage-column {
  text-align: right;
}
.edit-button {
  padding: 7px 10px;
  border-color: transparent;
  background: transparent;
  color: var(--accent);
}
.edit-button span {
  margin-left: 8px;
}
.list-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 13px 20px;
  color: var(--muted);
  font-size: 11px;
}
.list-footer > div {
  display: flex;
  gap: 8px;
}
.list-footer button {
  font-size: 11px;
  padding: 6px 10px;
}
.accounts-empty {
  text-align: center;
  padding: 42px 20px;
}
.accounts-empty > span {
  font-size: 32px;
  color: var(--accent);
}
.accounts-empty h3 {
  font-size: 15px;
  margin: 14px 0 9px;
}
.feedback {
  font-size: 12px;
  padding: 12px 15px;
  border: 1px solid var(--border);
  border-radius: 8px;
  margin-bottom: 16px;
}
.error {
  color: var(--danger);
}
.success {
  color: var(--ok);
}
.feedback button {
  margin-left: 12px;
}
/* Modal content is teleported, so every control is styled through its own class. */
.dimensions-account-dialog {
  font-size: 13px;
  color: var(--text);
}
.dimensions-account-dialog label {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin: 18px 0;
  font-size: 12px;
}
.dimensions-account-dialog .check {
  flex-direction: row;
  align-items: center;
  line-height: 1.8;
}
.check input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  flex-shrink: 0;
}
.dialog-description {
  font-size: 12px;
  line-height: 1.9;
}
.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}
.dialog-note {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.9;
  padding: 13px 16px;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 8px;
  margin: 15px 0;
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 19px;
  border-top: 1px solid var(--border);
  margin-top: 24px;
}
.edit-identity {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 10px;
}
.edit-identity h3 {
  font-size: 18px;
  margin: 0 0 6px;
}
.edit-identity small {
  overflow-wrap: anywhere;
}
.edit-section {
  padding-top: 18px;
  margin-top: 22px;
  border-top: 1px solid var(--border);
}
.edit-section h4 {
  font-size: 13px;
  margin: 0 0 10px;
}
.label-hint {
  color: var(--muted);
  font-size: 10px;
}
.bind-row {
  display: flex;
  align-items: flex-end;
  gap: 12px;
}
.bind-row label {
  flex: 1;
  margin: 7px 0 0;
}
.bind-row button {
  margin-bottom: 0;
}
.mapping-detail {
  display: flex;
  justify-content: space-between;
  padding: 10px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}
.mapping-detail code {
  color: var(--accent);
}
.owner {
  font-size: 11px;
}
.import-steps {
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 4px 0 26px;
  color: var(--muted);
  font-size: 12px;
}
.import-steps span {
  display: flex;
  align-items: center;
  gap: 8px;
}
.import-steps b {
  display: grid;
  place-items: center;
  border-radius: 50%;
  width: 24px;
  height: 24px;
  font: 11px var(--mono);
  background: var(--surface-raised);
}
.import-steps .current {
  color: var(--accent);
}
.import-steps .current b {
  background: var(--primary);
  color: #fff;
}
.import-steps i {
  flex: 1;
  border-top: 1px solid var(--border);
}
.preview-open {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.preview-open .import-steps {
  flex-shrink: 0;
  margin-bottom: 14px;
}
.archive-version {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 16px;
  border-radius: 8px;
  background: var(--input);
  font-size: 12px;
  margin: 10px 0;
}
.archive-version > span {
  color: var(--muted);
}
@media (max-width: 850px) {
  .accounts-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 17px;
  }
  .account-summary {
    grid-template-columns: 1fr 1fr 1fr;
    padding: 20px;
    gap: 15px;
  }
  .account-summary > p {
    display: none;
  }
  .account-summary .summary-icon {
    display: none;
  }
  .account-summary strong {
    font-size: 23px;
  }
  .result-count {
    display: none;
  }
  .refresh-button {
    margin-left: auto;
  }
}
@media (max-width: 550px) {
  .toolbar-actions {
    width: 100%;
    flex-wrap: wrap;
    gap: 8px;
  }
  .toolbar-actions button {
    flex: 1;
    padding: 9px;
    font-size: 11px;
  }
  .list-toolbar {
    flex-wrap: wrap;
    padding: 14px;
    gap: 10px;
  }
  .search-field {
    width: 100%;
  }
  .list-toolbar > select {
    flex: 1;
  }
  .result-count {
    display: none;
  }
  .account-summary {
    gap: 10px;
    padding: 18px 14px;
  }
  .account-summary > div > span {
    font-size: 10px;
  }
  .account-summary strong small {
    display: block;
    margin: 6px 0 0;
    font-size: 10px;
  }
  .form-grid {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .form-grid label {
    margin: 12px 0;
  }
  .import-steps {
    gap: 10px;
    font-size: 11px;
  }
  .archive-version {
    flex-direction: column;
  }
  .edit-identity small {
    font-size: 9px;
  }
  .dialog-actions {
    gap: 8px;
  }
  .dialog-actions button {
    white-space: normal;
  }
  .list-footer {
    padding: 13px 14px;
  }
}
.login-records {
  border-top: 1px solid var(--border);
  margin-top: 22px;
  padding-top: 18px;
}
.login-records summary {
  font-size: 12px;
  cursor: pointer;
  color: var(--accent);
}
.login-records h5 {
  font-size: 11px;
  margin: 18px 0 7px;
}
.record-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 15px;
}
.uuid-record {
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.uuid-record code {
  font-size: 11px;
  overflow-wrap: anywhere;
}
.ip-record {
  overflow-wrap: anywhere;
}
@media (max-width: 650px) {
  .account-list .table-wrap {
    overflow: visible;
  }
  .account-list table,
  .account-list tbody {
    display: block;
  }
  .account-list thead {
    display: none;
  }
  .account-list tbody tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 18px;
    gap: 0;
    border-bottom: 1px solid var(--border);
  }
  .account-list td {
    border: 0;
    padding: 0;
    min-width: 0;
  }
  .account-list td:first-child {
    grid-column: 1;
    grid-row: 1;
  }
  .account-list td:nth-child(2) {
    grid-column: 1/-1;
    grid-row: 2;
    margin: 8px 0 0 46px;
  }
  .account-list td:nth-child(3) {
    grid-column: 1/-1;
    grid-row: 3;
    margin-top: 15px;
    padding-top: 13px;
    border-top: 1px solid var(--border);
  }
  .account-list td:nth-child(4) {
    grid-column: 1/-1;
    grid-row: 4;
    margin-top: 10px;
  }
  .account-list td:nth-child(5) {
    grid-column: 1/-1;
    grid-row: 5;
    margin-top: 10px;
  }
  .account-list .manage-column {
    grid-column: 2;
    grid-row: 1;
    align-self: start;
  }
  .account-list td[data-label] {
    display: grid;
    grid-template-columns: 85px minmax(0, 1fr);
    gap: 3px 8px;
    line-height: 1.8;
  }
  .account-list td[data-label]:before {
    content: attr(data-label);
    grid-column: 1;
    grid-row: 1;
    font-size: 10px;
    color: var(--muted);
  }
  .account-list td[data-label] > span,
  .account-list td[data-label] > small {
    grid-column: 2;
  }
  .account-list td small {
    margin-top: 0;
  }
  .account-list .mapping {
    justify-content: flex-start;
    font-size: 10px;
  }
  .account-list .edit-button {
    padding: 6px 0 6px 10px;
  }
  .account-list .date-column {
    font-size: 10px;
  }
  .account-list .account-name {
    min-width: 0;
  }
  .account-name strong {
    overflow-wrap: anywhere;
  }
  .account-list .account-name small {
    margin-top: 5px;
  }
}

.dimension-select {
  min-width: 0;
}
.list-toolbar > .dimension-select {
  width: 160px;
  flex-shrink: 0;
}
@media (max-width: 600px) {
  .list-toolbar > .dimension-select {
    width: 100%;
  }
}
</style>
