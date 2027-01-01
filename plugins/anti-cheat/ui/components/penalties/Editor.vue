<script setup>
import { ref, computed, onMounted, watch, nextTick } from "vue";
import { useDirtyGuard } from "@tsweb/client";
import { randomId } from "../../../../../client/core/ids.js";
import { gatedRequest } from "../../utils/api.js";
import Icon from "../../components/plans/Icon.js";
import {
  level,
  policy,
  builtins,
  types,
  minutes,
  duration,
  periods,
  range,
  validate,
  policyNameError,
  summary,
  markStyle,
  levelColor,
} from "./model.js";
import Notifications from "./Notifications.vue";
import Appearance from "./Appearance.vue";
import Counts from "./Counts.vue";
const appearance = ref();
const confiscate = ref(false);
defineProps({ preview: Boolean });
const isPlayers = ref(false);

const url = "/api/anticheat/penalties";
const list = ref([]),
  saved = ref(""),
  version = ref(),
  refs = ref([]),
  id = ref("item"),
  problem = ref(""),
  saving = ref(false),
  done = ref(false);
const mode = ref(""),
  modal = ref(),
  entry = ref(""),
  source = ref(""),
  advanced = ref(false);
const current = computed(
  () => list.value.find((p) => p.id === id.value) || list.value[0],
);
const dirty = computed(
  () => !!saved.value && JSON.stringify(list.value) !== saved.value,
);
const error = computed(() => {
  for (const p of list.value) {
    const msg = validate(p, list.value);
    if (msg) return p.name + " · " + msg;
  }
  return "";
});
const used = computed(() => {
  const map = new Map();
  for (const r of refs.value.filter((r) => r.id === current.value.id)) {
    const key = r.kind + ":" + r.name;
    if (!map.has(key)) map.set(key, { ...r, n: 0 });
    map.get(key).n++;
  }
  return Array.from(map.values());
});
const count = computed(() => used.value.reduce((n, r) => n + r.n, 0));

const groups = computed(() =>
  ["item", "proj"]
    .map((kind) => {
      const rows = used.value.filter((r) => r.kind === kind);
      return { kind, rows, total: rows.reduce((n, r) => n + r.n, 0) };
    })
    .filter((g) => g.rows.length),
);
const p = current;
const names = {
  new: "新建策略",
  copy: "复制策略",
  refs: "引用此策略的方案",
  remove: "删除策略",
  reset: "恢复内置策略",
  discard: "放弃未保存的修改",
};
const parts = [
  ["内置策略", true],
  ["自定义策略", false],
];
const custom = ref(new WeakSet());

function setData(data) {
  list.value = data.policies;
  saved.value = JSON.stringify(list.value);
  version.value = data.revision;
  refs.value = data.refs;
  confiscate.value = !!data.confiscate;
}
onMounted(async () => {
  try {
    setData(await gatedRequest(url));
  } catch (e) {
    problem.value = e.message;
  }
});
useDirtyGuard(() => dirty.value || saving.value);
watch(dirty, (v) => {
  if (v) done.value = false;
});
watch(id, () => {
  advanced.value = false;
});
async function save() {
  if (error.value || saving.value) return;
  saving.value = true;
  problem.value = "";
  try {
    const [res] = await Promise.all([
      gatedRequest(url, {
        method: "POST",
        json: { revision: version.value, policies: list.value },
      }),
      new Promise((r) => setTimeout(r, 360)),
    ]);
    setData(res);
    done.value = true;
  } catch (e) {
    problem.value = e.message;
  } finally {
    saving.value = false;
  }
}
function show(kind) {
  mode.value = kind;
  source.value = kind === "copy" ? p.value.id : "";
  entry.value = kind === "copy" ? p.value.name.slice(0, 16) + " 副本" : "";
  modal.value.showModal();
  nextTick(() => modal.value.querySelector("input")?.select());
}
function close() {
  modal.value.close();
  mode.value = "";
}
const invalidName = computed(() => policyNameError(entry.value, list.value));
function accept() {
  const i = list.value.indexOf(p.value);
  if (["new", "copy"].includes(mode.value)) {
    if (invalidName.value) return;
    const template = list.value.find((o) => o.id === source.value);
    const item = template
      ? JSON.parse(JSON.stringify(template))
      : policy("", "", "layers", [level()]);
    Object.assign(item, {
      id: randomId(),
      builtin: false,
      name: entry.value.trim(),
      group: "",
    });
    list.value.push(item);
    id.value = item.id;
  } else if (mode.value === "reset") {
    list.value[i] = builtins().find((o) => o.id === id.value);
  } else if (mode.value === "remove" && !count.value) {
    list.value.splice(i, 1);
    id.value = list.value[0].id;
  } else if (mode.value === "discard") {
    list.value = JSON.parse(saved.value);
    id.value = list.value[0].id;
    problem.value = "";
  }
  close();
}
function add() {
  const levels = p.value.levels,
    last = levels.at(-1);
  if (last.action === "永久封禁") {
    const at = last.start;
    if (levels.length > 1 && levels.at(-2).start + 1 < at)
      levels.splice(-1, 0, level(at - 1, "警告", 60, last.loot));
    else {
      last.start++;
      levels.splice(-1, 0, level(at, "封禁", 10080, last.loot));
    }
  } else levels.push(level(last.start + 1, "封禁", 60, last.loot));
}
function setTime(row, value) {
  if (value === "custom") custom.value.add(row);
  else {
    custom.value.delete(row);
    row.time = +value;
  }
}
function changed(o) {
  const before = JSON.parse(saved.value || "[]").find((x) => x.id === o.id);
  return JSON.stringify(before) !== JSON.stringify(o);
}
</script>
<template>
  <div class="ac-plans gp gp-editor">
    <div class="gp-bar">
      <h1><Icon name="layers" />分级处罚</h1>
      <div class="gp-view" aria-label="分级处罚视图">
        <button :aria-pressed="!isPlayers" @click="isPlayers = false">
          处罚策略
        </button>
        <button
          :aria-pressed="isPlayers"
          :disabled="saving"
          @click="isPlayers = true"
        >
          <Icon name="users" />玩家次数
        </button>
      </div>
      <span
        v-if="preview"
        class="gp-preview"
        title="演示数据仅保存在本机预览进程内，不会执行处罚"
        >本地预览</span
      >
      <div class="gp-fill"></div>
      <template v-if="!isPlayers">
        <button v-if="dirty" @click="show('discard')" class="gp-quiet">
          <Icon name="undo" />撤销修改
        </button>
        <button
          class="gp-primary"
          :class="{ saved: done }"
          :disabled="!dirty || saving || !!error"
          @click="save"
        >
          <i v-if="saving" class="gp-spinner"></i
          ><Icon v-else :name="done ? 'check' : 'save'" />{{
            saving ? "保存中…" : done ? "已保存" : "保存配置"
          }}
        </button>
      </template>
      <small v-else-if="dirty">按已保存策略显示，编辑中的策略已保留</small>
    </div>
    <Counts v-if="isPlayers" @adjusted="preview && (version = $event)" />
    <div v-if="!isPlayers && (problem || error)" class="gp-alert" role="alert">
      {{ problem || error }}
    </div>
    <div v-if="p" v-show="!isPlayers" class="gp-layout" :inert="saving">
      <aside class="gp-panel gp-list">
        <div class="gp-flex gp-head">
          <strong>处罚策略</strong
          ><button class="gp-link" @click="show('new')">
            <Icon name="plus" />新建
          </button>
        </div>
        <template v-for="[label, builtin] in parts" :key="label">
          <div class="gp-label">{{ label }}</div>
          <button
            v-for="item in list.filter((o) => o.builtin === builtin)"
            :key="item.id"
            class="gp-card"
            :aria-pressed="item.id === p.id"
            @click="id = item.id"
            :title="summary(item)"
          >
            <span class="gp-glyph" :style="markStyle(item)"
              ><Icon :name="item.icon"
            /></span>
            <span
              ><b>{{ item.name }}</b
              ><small
                >{{ item.levels.length }} 个等级 ·
                {{ refs.filter((r) => r.id === item.id).length }} 条引用</small
              ></span
            >
            <i v-if="changed(item)" class="gp-dot"></i>
            <Icon v-else-if="item.id === p.id" name="right" />
          </button>
          <small v-if="!builtin && !list.some((o) => !o.builtin)"
            >可从内置策略复制</small
          >
        </template>
      </aside>
      <main class="gp-panel gp-main" :key="p.id">
        <div class="gp-heading gp-flex">
          <h2>
            <button
              class="gp-design"
              title="编辑策略名称、图标与颜色"
              :aria-label="'编辑策略 · ' + p.name"
              aria-haspopup="dialog"
              @click="appearance.show()"
            >
              <span class="gp-glyph" :style="markStyle(p)"
                ><Icon :name="p.icon"
              /></span>
              <span class="gp-policy-title" :title="p.name">{{ p.name }}</span>
              <Icon name="edit" />
            </button>
          </h2>
          <button class="gp-refs" @click="show('refs')">
            查看引用 · {{ count }} 条 <Icon name="right" />
          </button>
          <div class="gp-fill"></div>
          <button @click="show('copy')" class="gp-quiet">
            <Icon name="layers" />复制
          </button>
          <button v-if="p.builtin" class="gp-quiet" @click="show('reset')">
            <Icon name="undo" />恢复默认
          </button>
          <button
            v-else
            class="gp-icon"
            title="删除策略"
            @click="show('remove')"
          >
            <Icon name="trash" />
          </button>
        </div>
        <div class="gp-settings gp-flex">
          <label
            ><Icon name="globe" />累计范围<select v-model="p.scope">
              <option>当前世界</option>
              <option>当前服务器</option>
            </select></label
          >
          <label
            ><Icon name="clock" />累计周期<select v-model="p.period">
              <option v-for="t in periods" :key="t">{{ t }}</option>
            </select></label
          >
          <label v-if="periods.indexOf(p.period) > 3"
            ><input
              type="number"
              aria-label="累计天数"
              min="1"
              v-model.number="p.days"
            />
            天</label
          >
          <div class="gp-fill"></div>
          <button
            @click="advanced = !advanced"
            class="gp-quiet"
            :aria-expanded="advanced"
          >
            高级设置<Icon name="down" />
          </button>
        </div>
        <div v-if="advanced" class="gp-advanced">
          <label
            >累计组<input
              v-model.trim="p.group"
              placeholder="留空时按当前策略累计"
              maxlength="32"
              list="gp-groups"
          /></label>
          <datalist id="gp-groups">
            <option v-for="o in list.filter((o) => o.group)" :key="o.id">
              {{ o.group }}
            </option>
          </datalist>
          <label
            >事件合并<input
              type="number"
              v-model.number="p.merge"
              min="0"
              max="3600"
            />
            秒</label
          >
          <label
            >策略 ID<input
              readonly
              :value="p.id"
              aria-label="策略 ID"
              @click="$event.target.select()"
              :title="p.id"
          /></label>
          <small
            >同名累计组共享次数。物品处理只对可没收的物品有效。合并时间用于连续弹幕和插件上报，持续持有同一批物品只计一次。</small
          >
        </div>
        <section class="gp-ladder">
          <div class="gp-flex">
            <h3>处罚阶梯</h3>
            <span class="gp-muted">点击等级标记，单独设置该级图标与颜色</span>
            <div class="gp-fill"></div>
            <button class="gp-link" @click="add">
              <Icon name="plus" />添加等级
            </button>
          </div>
          <div class="gp-table">
            <div class="gp-row gp-thead">
              <span>等级</span><span>起始次数</span><span>生效范围</span
              ><span>处理方式</span><span title="仅物品检测生效">物品处理</span
              ><span>私聊</span><span>公告</span>
            </div>
            <div
              v-for="(l, i) in p.levels"
              :key="i"
              class="gp-tier"
              :style="{ '--ac-mark': l.color || levelColor(l.action) }"
            >
              <div class="gp-row">
                <div class="gp-index">
                  <button
                    :title="'修改第 ' + (i + 1) + ' 级图标与颜色'"
                    :aria-label="'修改第 ' + (i + 1) + ' 级图标与颜色'"
                    @click="appearance.show(i)"
                  >
                    <template v-if="l.icon"
                      ><Icon :name="l.icon" /><sup>{{ i + 1 }}</sup></template
                    ><template v-else>{{ i + 1 }}</template
                    ><span class="gp-edit-mark"><Icon name="edit" /></span>
                  </button>
                </div>
                <input
                  class="gp-start"
                  :aria-label="'第' + (i + 1) + '级起始次数'"
                  type="number"
                  v-model.number="l.start"
                  :disabled="i === 0"
                  min="1"
                  max="99999"
                />
                <span class="gp-range">{{ range(p, i) }}</span>
                <div class="gp-action">
                  <select
                    v-model="l.action"
                    :aria-label="'第' + (i + 1) + '级处理方式'"
                  >
                    <option v-for="t in types" :key="t">{{ t }}</option>
                  </select>
                  <select
                    v-if="l.action === '封禁'"
                    aria-label="封禁时长"
                    :value="
                      custom.has(l) || !minutes.includes(l.time)
                        ? 'custom'
                        : l.time
                    "
                    @change="setTime(l, $event.target.value)"
                  >
                    <option v-for="n in minutes" :value="n" :key="n">
                      {{ duration(n) }}
                    </option>
                    <option value="custom">自定义</option>
                  </select>
                </div>
                <select
                  v-model="l.loot"
                  aria-label="物品处理"
                  title="仅可没收的物品生效"
                >
                  <option>跟随全局</option>
                  <option>没收</option>
                  <option>不没收</option>
                </select>
                <button
                  v-for="key in ['whisper', 'announce']"
                  :key="key"
                  role="switch"
                  :aria-label="
                    '第' +
                    (i + 1) +
                    '级' +
                    (key === 'whisper' ? '私聊' : '公告')
                  "
                  :aria-checked="l[key]"
                  class="gp-switch"
                  @click="l[key] = !l[key]"
                ></button>
                <button
                  v-if="i > 0"
                  class="gp-icon gp-remove"
                  :aria-label="'删除第' + (i + 1) + '级'"
                  @click="p.levels.splice(i, 1)"
                >
                  <Icon name="trash" />
                </button>
              </div>
              <div v-if="l.action === '触发命令'" class="gp-extra">
                <input
                  v-model="l.command"
                  placeholder='/bc "{playername} 请遵守服务器规则"'
                  aria-label="触发命令"
                />
              </div>
              <div
                v-if="
                  l.action === '封禁' &&
                  (custom.has(l) || !minutes.includes(l.time))
                "
                class="gp-extra"
              >
                <label
                  >自定义时长
                  <input
                    v-model.number="l.time"
                    type="number"
                    min="1"
                    aria-label="自定义封禁分钟"
                  />
                  分钟</label
                >
              </div>
            </div>
          </div>
        </section>
        <Notifications :policy="p" :confiscate="confiscate" />
      </main>
    </div>
    <Appearance v-if="p" ref="appearance" :policy="p" :policies="list" />
    <dialog
      ref="modal"
      aria-labelledby="gp-modal-title"
      :class="{
        'gp-references': mode === 'refs' || (mode === 'remove' && count),
      }"
      @cancel="mode = ''"
    >
      <template v-if="p && mode">
        <div class="gp-flex">
          <h2 id="gp-modal-title">{{ names[mode] }}</h2>
          <div class="gp-fill"></div>
          <button class="gp-icon" aria-label="关闭弹窗" @click="close">
            <Icon name="close" />
          </button>
        </div>
        <form @submit.prevent="accept">
          <template v-if="['new', 'copy'].includes(mode)">
            <label
              >策略名称<input
                v-model="entry"
                placeholder="输入策略名称"
                maxlength="20"
                required
            /></label>
            <label
              >初始内容<select v-model="source">
                <option value="">空白策略</option>
                <option
                  v-for="o in list"
                  :key="o.id"
                  :value="o.id"
                  :style="markStyle(o)"
                >
                  <span class="ac-mark-label"
                    ><Icon :name="o.icon" />{{ o.name }}</span
                  >
                </option>
              </select></label
            >
            <small>{{
              entry.trim() && invalidName
                ? "策略名称已存在"
                : "新策略单独累计，不复制违规次数。"
            }}</small>
          </template>
          <template v-else-if="mode === 'refs' || (mode === 'remove' && count)">
            <div class="gp-flex gp-ref-summary">
              <span class="gp-glyph" :style="markStyle(p)"
                ><Icon :name="p.icon"
              /></span>
              <strong>{{ p.name }}</strong>
              <span class="gp-fill"></span>
              <span
                >共 <b>{{ count }}</b> 条引用</span
              >
            </div>
            <small v-if="mode === 'remove'" class="gp-red"
              >请先解除以下引用，再删除此策略。</small
            >
            <div class="gp-ref-list" v-if="count">
              <section v-for="group in groups" :key="group.kind">
                <div class="gp-flex gp-ref-label">
                  <Icon :name="group.kind === 'item' ? 'box' : 'shieldBolt'" />
                  <strong>{{
                    group.kind === "item" ? "物品限制" : "弹幕限制"
                  }}</strong>
                  <span class="gp-fill"></span>
                  <small>{{ group.total }} 条</small>
                </div>
                <a
                  v-for="r in group.rows"
                  class="gp-refrow"
                  :key="r.name"
                  :href="'#/s/' + r.kind + '-restrict'"
                  :title="
                    '前往' + (r.kind === 'item' ? '物品' : '弹幕') + '限制页'
                  "
                  @click="close"
                >
                  <span>{{ r.name }}</span
                  ><small v-if="!r.enabled">已停用</small> <b>{{ r.n }}</b
                  ><Icon name="right" />
                </a>
              </section>
            </div>
            <div v-else class="gp-empty-refs">
              <Icon name="layers" /><strong>还没有规则引用此策略</strong
              ><small
                >在物品或弹幕限制中，将规则的处理方式设为此策略即可。</small
              >
            </div>
          </template>
          <p v-else>
            {{
              mode === "reset"
                ? "恢复此内置策略的默认标识、等级与通知设置，保留累计次数。"
                : mode === "remove"
                  ? "删除「" + p.name + "」后，保存时生效。"
                  : "本页所有策略将回到上次保存时的状态。"
            }}
          </p>
          <div class="gp-end">
            <button type="button" @click="close">关闭</button
            ><button
              class="gp-primary"
              v-if="mode !== 'refs' && !(mode === 'remove' && count)"
              :disabled="['new', 'copy'].includes(mode) && !!invalidName"
            >
              确认
            </button>
          </div>
        </form>
      </template>
    </dialog>
  </div>
</template>
