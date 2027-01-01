<script setup>
import { policySections as sections } from './policy-sections.js'
import DimensionToggle from './DimensionToggle.vue'
import DimensionSelect from "./DimensionSelect.vue";
import { computed, onMounted, onUnmounted, ref } from "vue";
import ChatAffixEditor from "./ChatAffixEditor.vue";
import TerrariaText from "./TerrariaText.vue";
import { randomId } from "../../../client/core/ids.js";
const props = defineProps({
  config: Object,
  standalone: Boolean,
  request: Function,
  disabled: Boolean,
  initialSection: { type: String, default: "accounts" },
});
const emit = defineEmits(["busy", "main-city"]);
const policy = computed(() => props.config.identity);
const section = ref(props.initialSection),
  assetBusy = ref(false);
const needsMainCity = computed(
  () =>
    policy.value.enabled &&
    !policy.value.mainCity.enabled &&
    (policy.value.unregistered === "qq" ||
      policy.value.loginLocation === "mainCity" ||
      policy.value.verifiedDestination === "mainCity"),
);
const current = computed(() => sections.find((s) => s.id === section.value));
const members = computed(() => [
  { id: "$mainCity", name: "虚拟主城" },
  ...props.config.targets.map((t) => ({ id: t.id, name: t.name })),
]);
const groups = ref([]),
  groupError = ref("");
let alive = true;
onMounted(async () => {
  try {
    const r = await props.request("qq-groups");
    if (alive) groups.value = r.groups;
  } catch (error) {
    if (alive) groupError.value = error.message;
  }
});
onUnmounted(() => {
  alive = false;
});
function addArchive() {
  policy.value.archiveGroups.push({
    id: randomId(),
    name: "新共享存档",
  });
}
function addChannel() {
  policy.value.channels.push({
    id: randomId(),
    name: "新聊天频道",
    members: [],
  });
}
function removeChannel(index) {
  const channel = policy.value.channels[index];
  policy.value.channels.splice(index, 1);
  policy.value.unverifiedChannels = policy.value.unverifiedChannels.filter(
    (id) => id !== channel.id,
  );
}
function removeArchive(index) {
  const id = policy.value.archiveGroups[index].id;
  if (!props.config.targets.some((t) => t.archiveGroupId === id))
    policy.value.archiveGroups.splice(index, 1);
}
function member(channel, targetId, checked) {
  if (checked && !channel.members.some((m) => m.targetId === targetId))
    channel.members.push({ targetId, prefix: "", suffix: "" });
  else if (!checked)
    channel.members = channel.members.filter((m) => m.targetId !== targetId);
}
function worldBusy(value) {
  assetBusy.value = value;
  emit("busy", value);
}
</script>
<template>
  <div class="identity-editor">
    <nav class="policy-nav" aria-label="策略分类">
      <span class="nav-caption">中心设置</span>
      <button
        v-for="(item, i) in sections"
        :key="item.id"
        type="button"
        :data-policy-tab="item.id"
        :aria-current="section === item.id ? 'page' : undefined"
        :class="{ selected: section === item.id }"
        :disabled="assetBusy || disabled"
        @click="section = item.id"
      >
        <span class="nav-number">{{ String(i + 1).padStart(2, "0") }}</span
        ><span
          ><strong>{{ item.title }}</strong
          ><small>{{ item.note }}</small></span
        ><span class="nav-arrow" aria-hidden="true">›</span>
      </button>
      <div class="policy-nav-note">
        <span class="status-dot" :class="{ enabled: policy.enabled }" />{{
          policy.enabled ? "中心账号已启用" : "中心账号未启用"
        }}
        <p>所有分类共用一份草稿，最后统一保存。</p>
      </div>
    </nav>
    <div class="policy-content" :key="section">
      <header class="policy-heading">
        <span class="section-kicker"
          >{{ String(sections.indexOf(current) + 1).padStart(2, "0") }} /
          {{ sections.length }}</span
        >
        <h3>{{ current.title }}</h3>
        <p>
          {{
            {
              accounts: "统一管理玩家身份，保留各服原有的本地 ID。",
              login: "明确每类玩家如何验证，以及验证后的去向。",
              archives: "按需共享角色数据，不加入的子服继续使用本地存档。",
              channels: "按频道组织跨服聊天，每个成员单独设置消息格式。",
            }[section]
          }}
        </p>
      </header>
      <div
        v-if="needsMainCity"
        class="policy-warning"
        role="status"
      >
        <span>当前玩家去向需要主城，请先启用主城世界。</span
        ><button
          type="button"
          :disabled="disabled || assetBusy"
          @click="$emit('main-city')"
        >
          配置主城 →
        </button>
      </div>
      <fieldset :disabled="disabled || assetBusy">
        <template v-if="section === 'accounts'">
          <div class="setting-card">
            <label>中心回连地址<input v-model.trim="config.centerBaseUrl" data-field="centerBaseUrl" type="url" maxlength="2048" placeholder="https://panel.example.com" /><small>填写所有子服都能访问的面板 HTTP/HTTPS 地址。跨机部署请使用可达地址。{{ standalone ? '留空使用子服登记的内网回调。暂停游戏入口后仍可同步。' : '留空使用宿主默认地址。保存后即使入口停止也会同步。' }}</small></label>
          </div>
          <div class="setting-card">
            <label class="setting-switch"
              ><span
                ><strong>启用维度中心账号</strong
                ><small
                  >代理仅认可中心身份；各服保留历史 ID 与权限定义。</small
                ></span
              ><DimensionToggle v-model="policy.enabled" data-field="identityEnabled"
            /></label>
          </div>
          <div v-if="standalone" class="callout" role="status">
            <strong>{{ policy.enabled ? '使用维度中心账号' : '使用 TShock 原生账号' }}</strong>
            <p v-if="!policy.enabled">玩家在各子服注册和登录，角色由各服原生存档机制处理。中心账号策略在重新启用后生效。</p>
            <p>请在所有相关子服无人、交档完成后切换身份模式。切换不会自动迁移账号或角色。</p>
          </div>
          <div v-if="!standalone || policy.enabled" class="callout">
            <strong>已有玩家？先完成导入</strong>
            <p>
              在「中心账号 → 从 TShock 导入」选择一个来源服。其他服仅建立本地 ID
              映射，房屋归属无需迁改。
            </p>
          </div>
          <section class="setting-card">
            <h4>未注册玩家</h4>
            <label
              >处理方案<DimensionSelect v-model="policy.unregistered">
                <option value="auto">自动创建中心账号并立即登录</option>
                <option value="qq">验证 QQ 后注册账号</option>
                <option value="kick">拒绝进入，仅允许白名单</option>
              </DimensionSelect></label
            >
            <div v-if="policy.unregistered === 'auto'" class="grid">
              <label
                >自动注册权限组<input
                  v-model.trim="policy.registrationGroup"
                  maxlength="100"
                  required
                /><small>中心统一组名，各服自行定义该组权限。</small></label
              >
              <div class="field-note">
                首次 UUID 自动受信任，注册后立即登录。账号没有默认密码，绑定 QQ
                后可设置。
              </div>
            </div>
            <p v-if="policy.unregistered === 'qq'" class="inline-note">先以访客进入主城，验证 QQ 后注册并放行。访客权限与聊天接入在主城卡片中设置。</p>
            <label v-if="policy.unregistered === 'kick'"
              >踢出提示<textarea
                v-model="policy.whitelistMessage"
                rows="3"
                maxlength="500"
                required
              />
            </label>
          </section>
          <div class="callout subtle">
            <strong>一个名字，对应一个中心账号</strong>
            <p>
              密码、UUID、QQ 关联由中心托管；本地 Users
              备份和角色存档可以分别选择。
            </p>
          </div>
        </template>
        <template v-if="section === 'login'">
          <section class="setting-card">
            <h4>已验证 UUID 的玩家</h4>
            <div class="grid">
              <label
                >同一玩家 UUID 记录上限<input
                  v-model.number="policy.uuidLimit"
                  type="number"
                  min="1"
                  max="100"
                  required
                /><small>默认 1；名额已满时替换最早登记的 UUID。</small></label
              ><label
                >已验证玩家去向<DimensionSelect
                  v-model="policy.verifiedDestination"
                >
                  <option value="last">上次成功进入的世界</option>
                  <option value="mainCity">返回主城</option>
                </DimensionSelect></label
              >
            </div>
          </section>
          <section class="setting-card">
            <h4>未验证 UUID 的已有账号</h4>
            <div class="grid">
              <label
                >验证位置<DimensionSelect v-model="policy.loginLocation">
                  <option value="before">进服前登录</option>
                  <option value="mainCity">
                    进入主城后登录
                  </option></DimensionSelect
                ><small
                  >进服前更安全；进入主城体验更好，需要配置主城。</small
                ></label
              ><label
                >验证方式<DimensionSelect v-model="policy.loginMethod">
                  <option value="password">密码登录</option>
                  <option value="qq">QQ 消息确认登录</option>
                </DimensionSelect></label
              >
            </div>
            <div class="flow-preview">
              <span class="flow-label">玩家体验</span>
              <p
                v-if="
                  policy.loginMethod === 'password' &&
                  policy.loginLocation === 'before'
                "
              >
                连接入口 → 输入密码 → 正确后进入世界；失败则踢出。
              </p>
              <p v-else-if="policy.loginMethod === 'password'">
                进入主城 → 使用 /login 密码 → 验证后放行，失败可以重试。
              </p>
              <p v-else-if="policy.loginLocation === 'before'">
                记录请求并踢出 → QQ 确认「允许登录」→ 重新进入。
              </p>
              <p v-else>
                进入主城等待 → QQ 确认「允许登录」→ 收到验证成功提示。
              </p>
            </div>
            <template v-if="policy.loginMethod === 'password'"
              ><label
                >密码错误提示<textarea
                  v-model="policy.passwordFailure"
                  data-field="passwordFailure"
                  rows="3"
                  maxlength="500"
                  required /></label
              ><small>密码命令会先被截获，不会转发到聊天频道。</small></template
            >
            <template v-else
              ><h5>QQ 登录确认通知群</h5>
              <p v-if="groupError" role="status" class="error">
                {{ groupError }}
              </p>
              <div class="check-list">
                <label v-for="group in groups" :key="group.id" class="check"
                  ><input
                    v-model="policy.notificationGroups"
                    type="checkbox"
                    :value="group.id"
                  />{{ group.name }}</label
                >
              </div>
              <p v-if="!groups.length" class="inline-note">
                暂无可用群，请先在 QQ 服务中启用目标群。
              </p>
              <small
                >请求 5
                分钟过期，仅账号绑定者可确认一次。官方机器人无法主动发送时，可在群中发送「允许登录」。</small
              ></template
            >
          </section>
          <div class="callout subtle">
            <strong>同一中心用户名只保留一个认证会话</strong>
            <p>
              主城同名访客验证成功后挤掉旧会话；中心离线期间的直连会话在恢复后核对。
            </p>
          </div>
        </template>
        <template v-if="section === 'archives'">
          <div class="workspace-stats" aria-label="存档配置概况">
            <div>
              <span>共享存档组</span
              ><strong
                >{{ policy.archiveGroups.length }}<small>组</small></strong
              >
            </div>
            <div>
              <span>共享角色的子服</span
              ><strong
                >{{ config.targets.filter((t) => t.archiveGroupId).length
                }}<small>个</small></strong
              >
            </div>
            <div>
              <span>保留本地角色</span
              ><strong
                >{{ config.targets.filter((t) => !t.archiveGroupId).length
                }}<small>个</small></strong
              >
            </div>
          </div>
          <section class="setting-card archive-groups-card">
            <div class="card-heading">
              <div>
                <h4>存档组</h4>
                <p>同组共享角色进度，一个子服仅加入一组。</p>
              </div>
              <button type="button" class="secondary" @click="addArchive">
                ＋ 新建存档组
              </button>
            </div>
            <div v-if="!policy.archiveGroups.length" class="compact-empty">
              暂无共享存档组。所有子服使用各自的 tsCharacter。
            </div>
            <div class="archive-group-list">
              <article
                v-for="(group, index) in policy.archiveGroups"
                :key="group.id"
                class="archive-row"
              >
                <div class="archive-group-top">
                  <span class="resource-symbol" aria-hidden="true"
                    ><svg viewBox="0 0 24 24">
                      <ellipse cx="12" cy="5" rx="8" ry="3" />
                      <path
                        d="M4 5v7c0 4 16 4 16 0V5M4 12v7c0 4 16 4 16 0v-7"
                      /></svg></span
                  ><label
                    >存档组名称<input
                      v-model.trim="group.name"
                      maxlength="60"
                      required /></label
                  ><button
                    type="button"
                    class="text-danger"
                    :disabled="
                      config.targets.some((t) => t.archiveGroupId === group.id)
                    "
                    :title="
                      config.targets.some((t) => t.archiveGroupId === group.id)
                        ? '先将子服移出该存档组'
                        : '移除存档组'
                    "
                    @click="removeArchive(index)"
                  >
                    移除
                  </button>
                </div>
                <div class="archive-group-members">
                  <span class="resource-caption"
                    >已接入
                    {{
                      config.targets.filter(
                        (t) => t.archiveGroupId === group.id,
                      ).length
                    }}
                    个子服</span
                  ><span
                    v-for="target in config.targets.filter(
                      (t) => t.archiveGroupId === group.id,
                    )"
                    :key="target.id"
                    class="server-chip"
                    ><i />{{ target.name }}</span
                  ><span
                    v-if="
                      !config.targets.some((t) => t.archiveGroupId === group.id)
                    "
                    class="resource-hint"
                    >在下方选择子服的角色来源即可接入</span
                  >
                </div>
              </article>
            </div>
          </section>
          <section class="setting-card target-access-card">
            <div class="card-heading">
              <div>
                <h4>子服接入</h4>
                <p>角色来源与账号凭据备份分别设置。</p>
              </div>
              <span class="count-badge"
                >{{ config.targets.length }} 个子服</span
              >
            </div>
            <div v-if="!config.targets.length" class="compact-empty">
              请先在世界总览中添加子服。
            </div>
            <article
              v-for="target in config.targets"
              :key="target.id"
              class="target-policy"
            >
              <div class="target-policy-title">
                <div class="server-title">
                  <span class="server-avatar" aria-hidden="true">{{
                    target.name.slice(0, 1)
                  }}</span>
                  <div>
                    <strong>{{ target.name }}</strong
                    ><small>{{
                      target.archiveGroupId
                        ? "中心共享角色存档"
                        : "独立本地角色存档"
                    }}</small>
                  </div>
                </div>
                <span
                  class="connection-badge"
                  :class="{ direct: target.allowDirect }"
                  >{{ target.allowDirect ? "允许直连" : "仅维度入口" }}</span
                >
              </div>
              <label class="archive-source"
                >角色来源<DimensionSelect v-model="target.archiveGroupId"
                  ><option value="">本服 tsCharacter（不共享）</option>
                  <option
                    v-for="group in policy.archiveGroups"
                    :key="group.id"
                    :value="group.id"
                  >
                    {{ group.name }}
                  </option></DimensionSelect
                ></label
              >
              <div class="access-options">
                <label class="check access-option"
                  ><DimensionToggle
                    v-model="target.allowDirect"
                    @change="target.allowDirect && (target.backupUsers = true)"
                  /><span
                    ><strong>允许跳过维度直连</strong
                    ><small>使用本地凭据验证，仍受同名会话限制。</small></span
                  ></label
                ><label class="check access-option"
                  ><DimensionToggle
                    v-model="target.backupUsers"
                    :disabled="target.allowDirect"
                  /><span
                    ><strong>同时在维度和 TShock 保存玩家数据</strong
                    ><small>{{
                      target.allowDirect
                        ? "已自动保留 Users 备份，供直连验证使用。"
                        : "备份 Users 凭据，保留本地玩家 ID。"
                    }}</small></span
                  ></label
                >
              </div>
            </article>
          </section>
          <div class="callout">
            <strong>存档切换不会自动覆盖历史角色</strong>
            <p>
              在「中心账号 →
              初始化角色」选择来源服导入。中心不可达时，共享存档服暂停登录与写入；本地存档服可凭备份直连。
            </p>
          </div>
        </template>
        <template v-if="section === 'channels'">
          <div class="channel-toolbar">
            <div>
              <strong>{{ policy.channels.length }} 个聊天频道</strong>
              <p>一个子服可加入多个频道，消息按发送服格式展示。</p>
            </div>
            <button type="button" class="secondary" @click="addChannel">
              ＋ 新建频道
            </button>
          </div>
          <div v-if="!policy.channels.length" class="empty-state">
            <span aria-hidden="true">◎</span>
            <h4>创建第一个聊天频道</h4>
            <p>让指定子服和虚拟主城互通消息。一个服务器可以加入多个频道。</p>
          </div>
          <section
            v-for="(channel, index) in policy.channels"
            :key="channel.id"
            class="setting-card channel-card"
          >
            <div class="card-heading channel-title">
              <span class="resource-symbol channel-symbol" aria-hidden="true"
                >#</span
              ><label
                >频道名称<input
                  v-model.trim="channel.name"
                  maxlength="60"
                  required /></label
              ><button
                type="button"
                class="text-danger"
                @click="removeChannel(index)"
              >
                移除频道
              </button>
            </div>
            <div class="channel-meta">
              <span class="count-badge"
                >{{ channel.members.length }} 个成员</span
              ><span
                v-if="
                  policy.unverifiedChat &&
                  policy.unverifiedChannels.includes(channel.id)
                "
                class="guest-badge"
                >访客聊天已接入</span
              ><span v-else class="resource-hint">独立消息通道</span>
            </div>
            <div class="member-heading">
              <h5>频道成员与格式</h5>
              <span>勾选加入 · 取消退出</span>
            </div>
            <div class="channel-members">
              <article
                v-for="target in members"
                :key="target.id"
                class="membership"
                :class="{
                  joined: channel.members.some((m) => m.targetId === target.id),
                }"
              >
                <div class="member-top">
                  <label class="check"
                    ><input
                      type="checkbox"
                      :checked="
                        channel.members.some((m) => m.targetId === target.id)
                      "
                      @change="
                        member(channel, target.id, $event.target.checked)
                      "
                    /><span
                      ><strong>{{ target.name }}</strong
                      ><small>{{
                        target.id === "$mainCity" ? "独立虚拟场景" : "子服"
                      }}</small></span
                    ></label
                  ><span class="member-state">{{
                    channel.members.some((m) => m.targetId === target.id)
                      ? "已加入"
                      : "未加入"
                  }}</span>
                </div>
                <template
                  v-for="m in channel.members.filter(
                    (m) => m.targetId === target.id,
                  )"
                  :key="m.targetId"
                  ><div class="member-fields">
                    <ChatAffixEditor
                      v-model="m.prefix"
                      label="消息前缀"
                      description="显示在玩家名称前"
                      :aria-label="target.name + ' 前缀'"
                      :disabled="disabled || assetBusy"
                      placeholder="例如 [生存]，可插入物品或选中文字上色"
                    />
                    <ChatAffixEditor
                      v-model="m.suffix"
                      label="消息后缀"
                      description="显示在消息末尾"
                      :aria-label="target.name + ' 后缀'"
                      :disabled="disabled || assetBusy"
                      placeholder="可留空，也可插入图标和彩色文字"
                    />
                  </div>
                  <div class="member-message-preview message-preview">
                    <span>消息效果</span
                    ><TerrariaText :text="m.prefix + '玩家名: 你好，世界' + m.suffix" />
                  </div></template
                >
              </article>
            </div>
            <div v-if="!channel.members.length" class="message-preview channel-preview">
              <span>等待加入成员</span>
              <p>勾选服务器或虚拟主城，即可配置消息格式。</p>
            </div>
          </section>
          <div class="callout subtle">
            <strong>多个频道重叠，消息只送达一次</strong>
            <p>每条消息使用发送服在对应频道设置的前缀与后缀。</p>
          </div>
        </template>
      </fieldset>
    </div>
  </div>
</template>
<style scoped>
.identity-editor {
  display: grid;
  grid-template-columns: 205px minmax(0, 1fr);
  min-height: 0;
  flex: 1;
  color: var(--text);
  font-size: 13px;
  overflow: hidden;
}
.policy-nav {
  padding: 22px 16px;
  background: var(--input);
  border-right: 1px solid var(--border);
}
.nav-caption {
  display: block;
  font-size: 11px;
  color: var(--muted);
  padding: 0 12px 16px;
}
.policy-nav button {
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  width: 100%;
  padding: 13px 11px;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 9px;
  color: var(--muted);
  cursor: pointer;
  margin-bottom: 5px;
  white-space: normal;
}
.nav-number {
  font: 11px var(--mono);
  opacity: 0.7;
}
.policy-nav button strong {
  display: block;
  font-size: 13px;
  font-weight: 600;
}
.policy-nav button small {
  font-size: 10px;
  margin-top: 5px;
}
.nav-arrow {
  margin-left: auto;
  font-size: 18px;
}
.policy-nav button.selected {
  background: var(--surface-solid);
  border-color: var(--border);
  color: var(--accent);
  box-shadow: 0 2px 5px #00000004;
}
.policy-nav button:hover:not(:disabled) {
  background: var(--surface-solid);
}
.policy-nav-note {
  margin: 27px 11px 0;
  padding-top: 18px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  color: var(--muted);
  line-height: 1.8;
}
.policy-nav-note p {
  font-size: 11px;
  margin-top: 8px;
}
.status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  background: var(--muted);
  border-radius: 50%;
  margin-right: 7px;
}
.status-dot.enabled {
  background: var(--ok);
}
.policy-content {
  padding: 28px 32px 32px;
  overflow: auto;
  overscroll-behavior: contain;
  min-width: 0;
  scrollbar-gutter: stable;
}
.section-kicker {
  font: 10px var(--mono);
  letter-spacing: 1px;
  color: var(--accent);
}
.policy-heading {
  margin-bottom: 24px;
}
.policy-heading h3 {
  font-size: 22px;
  letter-spacing: -0.4px;
  margin: 8px 0 9px;
}
.policy-heading p {
  font-size: 12px;
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
h4 {
  font-size: 14px;
  margin: 0 0 16px;
}
h5 {
  font-size: 12px;
  margin: 20px 0 10px;
}
p,
small {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.8;
  margin: 0;
}
small {
  display: block;
}
label {
  display: flex;
  flex-direction: column;
  gap: 9px;
  font-size: 12px;
  margin: 15px 0;
  min-width: 0;
}
.setting-card {
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--surface-solid);
  margin-bottom: 16px;
}
.setting-card > label:first-child {
  margin-top: 0;
}
.setting-card > label:last-child {
  margin-bottom: 0;
}
.setting-switch {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin: 0;
}
.setting-switch strong {
  display: block;
  font-size: 13px;
}
.setting-switch small {
  margin-top: 6px;
}
.callout {
  border-left: 3px solid var(--accent);
  padding: 13px 17px;
  background: color-mix(in srgb, var(--accent) 5%, var(--surface-solid));
  border-radius: 0 8px 8px 0;
  margin: 0 0 18px;
}
.callout strong {
  font-size: 12px;
}
.callout p {
  margin-top: 6px;
}
.callout.subtle {
  border-left-color: var(--border);
  background: var(--input);
}
.grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}
.grid > div {
  margin-top: 15px;
}
.field-note {
  font-size: 11px;
  line-height: 1.9;
  color: var(--muted);
  padding-top: 22px;
}
.field-label {
  font-size: 12px;
  display: block;
  margin-bottom: 10px;
}
.inline-note {
  font-size: 11px;
  line-height: 1.9;
}
.check {
  flex-direction: row;
  align-items: center;
  gap: 9px;
  line-height: 1.6;
}
.check input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  flex-shrink: 0;
}
.check-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 18px;
}
.check-list label {
  margin: 6px 0;
}
.flow-preview {
  padding: 13px 15px;
  background: var(--input);
  border-radius: 8px;
  margin: 0 0 18px;
}
.flow-label,
.message-preview > span {
  font-size: 10px;
  color: var(--accent);
  display: block;
  margin-bottom: 6px;
}
.flow-preview p {
  color: var(--text);
  font-size: 12px;
}
.section-divider {
  border-top: 1px solid var(--border);
  margin: 20px 0;
}
.card-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}
.card-heading h4 {
  margin-bottom: 6px;
}
.card-heading label {
  flex: 1;
  margin: 0;
  max-width: 350px;
}
.archive-row {
  display: flex;
  align-items: center;
  gap: 14px;
  border-top: 1px solid var(--border);
  padding-top: 8px;
}
.archive-row label {
  flex: 1;
}
.archive-symbol {
  color: var(--accent);
  font-size: 22px;
}
.archive-row button {
  margin-top: 20px;
}
.compact-empty {
  font-size: 12px;
  color: var(--muted);
  padding: 20px 0 8px;
}
.target-policy {
  border-top: 1px solid var(--border);
  padding-top: 18px;
  margin-top: 20px;
}
.target-policy-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.target-policy-title > span {
  font-size: 10px;
  color: var(--muted);
  padding: 4px 7px;
  border-radius: 5px;
  background: var(--input);
}
.empty-state {
  text-align: center;
  border: 1px dashed var(--border);
  border-radius: 11px;
  padding: 35px 24px;
  margin-bottom: 18px;
}
.empty-state > span {
  font-size: 32px;
  color: var(--accent);
  display: block;
  margin-bottom: 13px;
}
.empty-state h4 {
  margin-bottom: 10px;
}
.membership,
.member-header {
  display: grid;
  grid-template-columns: 1.1fr 1fr 1fr;
  align-items: center;
  gap: 14px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}
.member-header {
  font-size: 10px;
  color: var(--muted);
  padding: 14px 0 9px;
}
.membership label {
  margin: 0;
}
.member-format > span {
  display: none;
}
.not-joined {
  grid-column: 2/-1;
  color: var(--muted);
  font-size: 11px;
}
.message-preview {
  margin-top: 18px;
  padding: 13px;
  background: var(--input);
  border-radius: 7px;
}
.message-preview code {
  font: 11px var(--mono);
  overflow-wrap: anywhere;
}
.channel-heading {
  margin-bottom: 18px;
}
.count-label {
  color: var(--muted);
  font-size: 12px;
}
input:not([type="checkbox"]),
select,
textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--input);
  color: var(--text);
  font: inherit;
  line-height: 1.5;
}
textarea {
  resize: vertical;
}
button {
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.secondary {
  padding: 9px 13px;
  color: var(--accent);
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 7px;
  white-space: nowrap;
}
.text-danger {
  border: 0;
  background: transparent;
  color: var(--danger);
  padding: 8px 0;
  white-space: nowrap;
}
.error {
  color: var(--danger);
}
button:disabled,
input:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
@media (max-width: 740px) {
  .identity-editor {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .policy-nav {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 2px;
    padding: 8px 5px;
    border-right: 0;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .nav-caption,
  .nav-number,
  .nav-arrow,
  .policy-nav-note,
  .policy-nav button small {
    display: none;
  }
  .policy-nav button {
    width: auto;
    flex-shrink: 0;
    margin: 0;
    justify-content: center;
    padding: 10px 0;
    white-space: nowrap;
  }
  .policy-nav button strong {
    font-size: 12px;
  }
  .policy-content {
    padding: 22px 18px;
  }
  .grid {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .field-note {
    padding-top: 0;
  }
  .grid > div {
    margin: 0 0 12px;
  }
  .setting-card {
    padding: 17px;
  }
  .card-heading {
    align-items: flex-start;
  }
  .membership {
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .membership > .check {
    grid-column: 1/-1;
  }
  .member-header {
    display: none;
  }
  .member-format > span {
    display: block;
    font-size: 10px;
    color: var(--muted);
  }
  .not-joined {
    grid-column: 1/-1;
  }
  .policy-heading h3 {
    font-size: 20px;
  }
  .target-policy-title {
    align-items: flex-start;
  }
  .channel-card .card-heading {
    flex-wrap: wrap;
  }
}
@media (prefers-reduced-motion: reduce) {
  .setting-switch input,
  .setting-switch input:after {
    transition: none;
  }
}
.policy-warning {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 15px;
  margin-bottom: 18px;
  background: color-mix(in srgb, var(--warn) 7%, var(--surface-solid));
  border: 1px solid color-mix(in srgb, var(--warn) 30%, var(--border));
  border-radius: 8px;
  color: var(--warn);
  font-size: 11px;
  line-height: 1.8;
}
.policy-warning button {
  border: 0;
  background: transparent;
  color: var(--warn);
  padding: 0;
  white-space: nowrap;
  font-size: 11px;
}
@media (max-width: 550px) {
  .policy-warning {
    align-items: flex-start;
    flex-direction: column;
    gap: 6px;
  }
}

.dimension-select {
  min-width: 0;
}

.workspace-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 20px;
}
.workspace-stats > div {
  padding: 15px 17px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--input);
  min-width: 0;
}
.workspace-stats > div > span {
  font-size: 11px;
  color: var(--muted);
}
.workspace-stats strong {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 25px;
  line-height: 1.3;
  margin-top: 9px;
  font-weight: 600;
  letter-spacing: -0.6px;
}
.workspace-stats small {
  font-size: 10px;
  font-weight: 400;
  color: var(--muted);
  letter-spacing: 0;
}
.archive-group-list {
  display: grid;
  gap: 10px;
}
.archive-row {
  display: block;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--input);
}
.archive-group-top {
  display: flex;
  align-items: center;
  gap: 13px;
  min-width: 0;
}
.resource-symbol {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--accent) 9%, var(--surface-solid));
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--accent) 17%, var(--border));
  border-radius: 10px;
}
.resource-symbol svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
}
.archive-group-top label {
  margin: 0;
  gap: 6px;
  font-size: 10px;
  color: var(--muted);
  flex: 1;
}
.archive-group-top input {
  background: var(--surface-solid);
  font-size: 13px;
}
.archive-row button {
  margin: 17px 0 0;
  padding: 7px;
}
.archive-group-members {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 14px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.resource-caption,
.resource-hint {
  color: var(--muted);
  font-size: 10px;
  line-height: 1.7;
}
.resource-caption {
  margin-right: 4px;
}
.server-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border: 1px solid var(--border);
  background: var(--surface-solid);
  border-radius: 5px;
  font-size: 10px;
}
.server-chip i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
}
.count-badge {
  font-size: 10px;
  white-space: nowrap;
  padding: 4px 8px;
  color: var(--muted);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--input);
}
.target-policy {
  padding: 18px;
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-top: 12px;
  background: var(--surface-solid);
}
.server-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.server-title > div {
  min-width: 0;
}
.server-title strong {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.server-title small {
  font-size: 10px;
  margin-top: 3px;
}
.server-avatar {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--input);
  font-size: 13px;
  color: var(--muted);
  flex-shrink: 0;
}
.target-policy-title > .connection-badge {
  border: 1px solid var(--border);
  background: var(--input);
  padding: 4px 8px;
  border-radius: 5px;
  white-space: nowrap;
}
.target-policy-title > .connection-badge.direct {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 25%, var(--border));
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}
.archive-source {
  margin: 18px 0 14px;
  color: var(--muted);
  font-size: 11px;
  gap: 7px;
}
.access-options {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.access-option {
  margin: 0;
  padding: 12px;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 8px;
  align-items: flex-start;
  gap: 9px;
}
.access-option input {
  margin: 2px 0 0;
}
.access-option strong {
  display: block;
  font-size: 11px;
  font-weight: 500;
}
.access-option small {
  font-size: 10px;
  margin-top: 4px;
  line-height: 1.7;
}
.target-access-card {
  padding-bottom: 20px;
}
.channel-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  margin: 0 0 20px;
}
.channel-toolbar strong {
  font-size: 13px;
}
.channel-toolbar p {
  margin-top: 5px;
}
.channel-card {
  padding: 0;
  overflow: visible;
  margin-bottom: 20px;
}
.channel-title {
  padding: 20px 20px 0;
  margin-bottom: 12px;
  align-items: center;
  gap: 12px;
}
.channel-title label {
  font-size: 10px;
  color: var(--muted);
  gap: 6px;
  max-width: none;
}
.channel-title input {
  font-size: 14px;
  background: var(--surface-solid);
  padding: 8px 10px;
}
.channel-symbol {
  font: 500 24px var(--mono);
}
.channel-title .text-danger {
  font-size: 11px;
  align-self: center;
  margin-top: 19px;
}
.channel-meta {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 0 20px 18px;
  border-bottom: 1px solid var(--border);
}
.guest-badge {
  font-size: 10px;
  color: var(--accent);
}
.member-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 18px 20px 12px;
}
.member-heading h5 {
  margin: 0;
  font-size: 12px;
}
.member-heading > span {
  font-size: 10px;
  color: var(--muted);
}
.channel-members {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 0 20px 20px;
}
.channel-members > .membership {
  display: block;
  padding: 13px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--input);
  min-width: 0;
}
.channel-members > .membership.joined {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  gap: 0;
  grid-column: 1 / -1;
  background: var(--surface-solid);
  border-color: color-mix(in srgb, var(--accent) 25%, var(--border));
}
.member-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.member-top .check {
  margin: 0;
  min-width: 0;
  align-items: center;
}
.member-top .check > span {
  min-width: 0;
}
.member-top strong {
  font-size: 12px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.member-top small {
  font-size: 10px;
}
.member-state {
  font-size: 9px;
  color: var(--muted);
  white-space: nowrap;
}
.joined .member-state {
  color: var(--accent);
}
.member-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  order: 2;
  gap: 0;
  margin-top: 12px;
}
.member-fields > .chat-affix-editor {
  padding: 16px 0;
  border-bottom: 1px solid var(--border);
}
.member-fields .member-format {
  margin: 0;
  gap: 6px;
}
.member-fields .member-format > span {
  display: block;
  font-size: 10px;
  color: var(--muted);
}
.member-fields input {
  padding: 8px 9px;
  font-size: 11px;
  background: var(--input);
}
.member-message-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  margin-top: 16px;
  padding: 0;
  min-width: 0;
  order: 3;
  border: 0;
  background: transparent;
}
.member-message-preview > span {
  flex-shrink: 0;
  margin: 0;
  color: #a8b8ce;
  font-size: 11px;
}
.member-message-preview > .terraria-text {
  display: block;
  padding: 12px 14px;
  border-radius: 5px;
  background: #132232;
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: #fff;
}
.member-message-preview code {
  font: 10px/1.7 var(--mono);
  color: var(--muted);
  overflow-wrap: anywhere;
}
.channel-preview {
  margin: 0;
  padding: 16px 20px;
  background: var(--input);
  border-top: 1px solid var(--border);
  border-radius: 0;
}
.channel-preview > span {
  font-size: 10px;
  color: var(--muted);
  margin-bottom: 10px;
}
.channel-preview > div {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.chat-avatar {
  display: grid;
  place-items: center;
  width: 31px;
  height: 31px;
  background: color-mix(in srgb, var(--accent) 13%, var(--surface-solid));
  border: 1px solid color-mix(in srgb, var(--accent) 18%, var(--border));
  color: var(--accent);
  font-size: 12px;
  border-radius: 9px;
  flex-shrink: 0;
}
.channel-preview > div > div {
  min-width: 0;
  flex: 1;
}
.channel-preview :deep(.terraria-text) {
  display: block;
  padding: 12px;
  border: 1px solid #34435b;
  border-radius: 7px;
  background: #172338;
}
.channel-preview small {
  font-size: 9px;
  margin-bottom: 3px;
}
.channel-preview code {
  font-size: 12px;
  color: var(--text);
}
@media (max-width: 1000px) {
  .channel-members {
    grid-template-columns: 1fr;
  }
  .access-options {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 740px) {
  .channel-members {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .member-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 550px) {
  .workspace-stats {
    gap: 6px;
  }
  .workspace-stats > div {
    padding: 11px 9px;
  }
  .workspace-stats > div > span {
    font-size: 9px;
  }
  .workspace-stats strong {
    font-size: 22px;
  }
  .archive-groups-card > .card-heading {
    flex-wrap: wrap;
    gap: 12px;
  }
  .archive-row {
    padding: 12px;
  }
  .archive-group-top {
    gap: 8px;
  }
  .archive-group-top > .resource-symbol {
    display: none;
  }
  .target-policy {
    padding: 13px;
  }
  .target-policy-title {
    align-items: center;
  }
  .connection-badge {
    font-size: 9px !important;
  }
  .channel-toolbar {
    align-items: flex-start;
  }
  .channel-toolbar p {
    font-size: 10px;
  }
  .channel-members {
    grid-template-columns: 1fr;
    padding: 0 14px 16px;
  }
  .channel-title {
    padding: 16px 14px 0;
    gap: 8px;
    flex-wrap: nowrap !important;
  }
  .channel-symbol {
    width: 29px;
    height: 34px;
  }
  .channel-title .text-danger {
    font-size: 10px;
    white-space: nowrap;
  }
  .channel-meta {
    padding: 0 14px 14px;
  }
  .member-heading {
    padding: 15px 14px 12px;
  }
  .channel-preview {
    padding: 14px;
  }
  .channel-title input {
    padding: 8px;
    font-size: 12px;
  }
  .channel-title label {
    min-width: 0;
  }
  .setting-card.target-access-card {
    padding: 14px;
  }
}
</style>
