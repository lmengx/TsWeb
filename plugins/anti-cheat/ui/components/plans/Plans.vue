<script setup>
import { applyTierDefaults } from "../../../penalties.js";
import SeedRuleList from "../SeedRuleList.vue";
import Icon from "./Icon.js";
import { useRuleOrder } from "./ruleOrder.js";
import { inject, computed, nextTick, ref, watch, onUnmounted, provide, onActivated, onDeactivated } from "vue";
import {
  actionError,
  methodFields,
  createPlanGroups,
  planGroupsKey,
  period,
  stageHints,
} from "./rules.js";

import MethodOptions from "./MethodOptions.vue";
import StagePicker from "./StagePicker.vue";
import PlanCover from "./PlanCover.vue";
import QuantityInput from "./QuantityInput.vue";
import ActionLabel from "./ActionLabel.vue";
import ActionPicker from "./ActionPicker.vue";
import {
  createItemPlan,
  defaultItemSettings,
  itemPlanTemplates,
} from "../../utils/itemPlanDefaults.js";
import SuccessModal from "../../components/SuccessModal.vue";
import GroupManager from "./GroupManager.vue";
import TransferDialog from "./TransferDialog.vue";
import { batchCollision, distinct, overlapNotice } from "./planData.js";

import "./plans.css";
import "./management.css";
const props = defineProps({
  initial: { type: Object, required: true },
  persist: { type: Function, required: true },
  source: Object,
  seedReport: Object,
  previewReport: Function,
  local: Boolean,
  localName: { type: String, default: "开荒服" },
});
const emit = defineEmits(["holders"]);
const initial = props.initial;
const root = ref(null);
const catalog = createPlanGroups(initial?.groups, props.source);
const hasSources = !!catalog.profile?.version || (props.local && catalog.projectile);
const policies = inject("ac-penalties", null);
if (policies) catalog.policies = policies;
provide(planGroupsKey, catalog);
const { groups, groupEdits, icon, members, names, stageIcon, projectile, noun, profile, dict, items, matches, rule, sprite } = catalog;
const plans = ref(initial.plans);
const saving = ref(false);
const settings = ref({
  ...(projectile ? {} : defaultItemSettings),
  ...initial?.settings,
});
const success = ref(false);
const manager = ref(null),
  transfer = ref(null);
const showSettings = ref(false);
const detectors = [
  {
    key: "enabled",
    label: "启用检测",
    hint: "控制全部物品方案。关闭后保留各方案的开关和规则。",
  },
  {
    key: "held",
    label: "检测手持",
    hint: "切换或更新手持物品时检查选中格和鼠标手持栏。",
  },
  {
    key: "chest",
    label: "检测存箱",
    hint: "按本次存箱上报的堆叠数量检查。命中时阻止存入，即使关闭没收也会拦截。",
  },
  {
    key: "drop",
    label: "检测丢弃",
    hint: "按本次丢弃上报的堆叠数量检查。命中时阻止丢弃，不影响杂项中的丢出限流。",
  },
  {
    key: "auto",
    label: "自动扫描",
    hint: "按扫描间隔检查已登录的在线玩家背包。",
  },
  {
    key: "confiscate",
    label: "没收违禁品",
    hint: "清空固定处罚与选择「跟随全局」的命中格。分级处罚可单独指定没收或保留。",
  },
];
function setIntervalSeconds(event) {
  const n = event.target.valueAsNumber;
  if (Number.isInteger(n) && n >= 1 && n <= 3600) settings.value.interval = n;
  else notice("扫描间隔须为 1 到 3600 秒的整数");
  event.target.value = settings.value.interval;
}
const activeChecks = computed(() =>
  detectors.filter(({ key }) => ["held", "chest", "drop"].includes(key) && settings.value[key])
    .map(({ label }) => label.slice(2)),
);
const detectionText = computed(() => {
  const { enabled, auto, interval, confiscate } = settings.value;
  if (!enabled) return "检测已关闭，所有方案暂停生效";
  if (projectile) return "检测已开启 · 伤害上限 " + settings.value.damageLimit;
  return [
    auto ? "每 " + interval + " 秒扫描" : "自动扫描已关闭",
    activeChecks.value.length ? "实时检测" + activeChecks.value.join("、") : "实时检测已关闭",
    confiscate ? "全局没收开启" : "全局没收关闭",
  ].join(" · ");
});
const ruleHint = computed(() => {
  if (!settings.value.enabled) return "全局检测已关闭，所有方案暂停生效。";
  if (!plan.value.enabled) return "此方案已停用，仍可编辑规则。";
  if (projectile) return "发射命中规则的弹幕时立即拦截，选择「记录」也会拦截。";
  if (!settings.value.auto && !activeChecks.value.length)
    return "实时检测和自动扫描均已关闭。可使用扫描工具手动检查。";
  if (!settings.value.auto)
    return "仅在" + activeChecks.value.join("、") + "时检查，自动扫描已关闭。";
  if (policies?.value.length) return "逐格判断。分级处罚优先使用各等级的物品处理设置。";
  return (
    "逐格判断，达到阈值即触发。" +
    (settings.value.confiscate
      ? "选「记录」也会没收整格物品。"
      : "已关闭全局没收。")
  );
});
const content = computed(() =>
  JSON.stringify({
    plans: plans.value,
    settings: settings.value,
    groups: groupEdits.value,
  }),
);
const savedContent = ref(initial.savedContent ?? content.value);
const savedWorkspace = computed(() => JSON.parse(savedContent.value));
const liveSeeds = computed(() => props.local && props.previewReport
  ? props.previewReport(savedWorkspace.value, catalog) : props.seedReport);
const dirty = computed(() => savedContent.value !== content.value);
defineExpose({
  dirty,
  saving,
  snapshot: () => ({
    ...JSON.parse(content.value),
    savedContent: savedContent.value,
  }),
});
const savedByName = computed(
  () =>
    new Map(
      savedWorkspace.value.plans.map((p) => [
        p.name,
        JSON.stringify(p),
      ]),
    ),
);
const savedGroups = computed(() => savedWorkspace.value.groups);
const changed = (p) =>
  savedByName.value.get(p.name) !== JSON.stringify(p) ||
  p.rules.some(
    (r) =>
      typeof r.target === "string" &&
      JSON.stringify(groupEdits.value[r.target]) !==
        JSON.stringify(savedGroups.value[r.target]),
  );
const undo = ref([]),
  redo = ref([]);
let restoring = false;
// Vue batches synchronous mutations. An entire batch edit is one undo step.
const selected = ref(0);
const showPlans = ref(false);
const total = computed(() =>
  plans.value.reduce((n, p) => n + p.rules.length, 0),
);
watch([content, selected], ([current], [previous, index]) => {
  if (restoring || current === previous) return;
  undo.value.push({ content: previous, index });
  if (undo.value.length > 40) undo.value.shift();
  redo.value = [];
});
function restore(from, to) {
  if (!from.length) return;
  const step = from.pop();
  to.push({ content: content.value, index: selected.value });
  restoring = true;
  applyState(JSON.parse(step.content), step.index);
  nextTick(() => {
    restoring = false;
  });
}
function applyState(restored, index = 0) {
  plans.value = restored.plans;
  settings.value = restored.settings;
  groupEdits.value = restored.groups ?? {};
  pickPlan(Math.min(index, plans.value.length - 1));
}
function keys(e) {
  if (
    !root.value?.isConnected ||
    root.value.closest('[inert],[hidden]') ||
    document.querySelector("dialog[open]") ||
    e.isComposing ||
    e.target.closest("input,textarea,select,[contenteditable]")
  )
    return;
  if (e.key === "Escape") {
    showPlans.value = false;
    showSettings.value = false;
    if (manual.value) resetOrder();
  }
  if (e.key === "/" && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    open("find");
  }
  if (e.key === "Escape" && batch.value) exitBatch();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) restore(redo.value, undo.value);
    else restore(undo.value, redo.value);
  }
}
window.addEventListener("keydown", keys);
onActivated(() => window.addEventListener("keydown", keys));
onDeactivated(() => window.removeEventListener("keydown", keys));
onUnmounted(() => {
  window.removeEventListener("keydown", keys);
  clearTimeout(timer);
});
const plan = computed(() => plans.value[selected.value]);
const enabled = computed(() => plans.value.filter((p) => p.enabled).length);
const dark = ref(document.documentElement.dataset.theme === "dark");
function theme() {
  dark.value = !dark.value;
  document.documentElement.dataset.theme = dark.value ? "dark" : "light";
}
const stageFilter = ref(null);
const {
  blocks,
  visible: visibleBlocks,
  canMove,
  manual,
  resetOrder,
  moved,
  move,
  startDrag,
  trackDrag,
  drop,
  endDrag,
  dragging,
  over,
} = useRuleOrder(plan, stageFilter, names);
watch(
  [selected, showPlans],
  () => {
    root.value
      ?.querySelector(".plans .selected")
      ?.scrollIntoView?.({ block: "nearest" });
  },
  { flush: "post" },
);
const visibleRules = computed(() => visibleBlocks.value.flatMap((b) => b.rows));
const batch = ref(false),
  checked = ref(new Set());
const batchLimit = ref("");
const batchStage = ref(null);
const allChecked = (rows) =>
  rows.length > 0 && rows.every((r) => checked.value.has(r));
function checkRows(rows) {
  const remove = allChecked(rows);
  for (const r of rows) {
    if (remove) checked.value.delete(r);
    else checked.value.add(r);
  }
}
function exitBatch() {
  batch.value = false;
  checked.value.clear();
}
function filterStage() {
  folded.value = [];
  focusRule.value = null;
  const area = root.value?.querySelector(".rule-scroll");
  if (area) area.scrollTop = 0;
}
function openBatch() {
  batchStage.value = null;
  batchLimit.value = "";
  open("batch");
}
const counts = (p) => new Set(p.rules.map((r) => r.stage)).size;
const folded = ref([]);
const focusRule = ref(null);
const toast = ref("");
let timer;
function notice(text, ms = 2200) {
  toast.value = text;
  clearTimeout(timer);
  timer = setTimeout(() => (toast.value = ""), ms);
}
function pickPlan(index) {
  resetOrder();
  showPlans.value = false;
  exitBatch();
  stageFilter.value = null;
  selected.value = index;
  folded.value = [];
  focusRule.value = null;
  const scroll = root.value?.querySelector(".rule-scroll");
  if (scroll) scroll.scrollTop = 0;
}
function switchPlan(p) {
  p.enabled = !p.enabled;
  notice(p.name + (p.enabled ? " 已启用" : " 已停用"));
}
async function save() {
  if (saving.value) return;
  saving.value = true;
  const draft = content.value;
  try {
    await props.persist(JSON.parse(draft));
    savedContent.value = draft;
    toast.value = "";
    success.value = false;
    nextTick(() => (success.value = true));
  } catch (error) {
    notice(error.message || "保存失败，请核对连接后重试", 6500);
  } finally {
    saving.value = false;
  }
}
function showHolders() {
  close();
  emit("holders");
}
function appendPlans(data) {
  const index = plans.value.length;
  Object.assign(groupEdits.value, data.groups);
  plans.value.push(...data.plans);
  pickPlan(index);
  notice("已导入 " + data.plans.length + " 个方案，默认停用，可撤销", 3600);
}
function groupUpdated(key) {
  if (mode.value === "members") query.value = "";
  notice("已更新「" + names(key) + "」，保存配置后保留");
}
function groupCreated(key) {
  if (mode.value === "rule" && dialog.value.open) {
    query.value = "";
    chooseItem(key);
  } else notice("已创建「" + names(key) + "」，添加规则时可选用");
}
const dialog = ref(null);
const mode = ref("");
const query = ref("");
const title = ref("");
const sourceModes = {
  defaults: "默认方案",
  copy: "复制已有方案",
  empty: "空白方案",
};
const sourceMode = ref("defaults");
const templateIndex = ref(0);
const copyIndex = ref(0);
const sources = computed(() =>
  sourceMode.value === "copy"
    ? plans.value
    : (profile?.templates ?? itemPlanTemplates),
);
const sourceIndex = computed(() =>
  sourceMode.value === "copy" ? copyIndex.value : templateIndex.value,
);
const source = computed(() =>
  sourceMode.value === "empty" ? null : sources.value[sourceIndex.value],
);
const coverOverride = ref(null);
const pickedCover = computed(
  () =>
    coverOverride.value ??
    (mode.value === "edit" ? plan.value.cover : source.value?.cover) ??
    (projectile ? 108 : 3617),
);
const customTitle = ref(false);
watch(
  sourceMode,
  () => {
    dialog.value
      ?.querySelector('.source-choice[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  },
  { flush: "post" },
);
function chooseSource(kind, index) {
  sourceMode.value = kind;
  if (index !== undefined) {
    if (kind === "copy") copyIndex.value = index;
    else templateIndex.value = index;
  }
  if (customTitle.value) return;
  const base = source.value?.name ?? "";
  const proposed =
    kind === "copy" ? base.slice(0, 29).trimEnd() + " 副本" : base;
  title.value = distinct(proposed, new Set(plans.value.map((p) => p.name)));
}
function sourceDescription(p) {
  if (sourceMode.value === "defaults") {
    if (p.rules.some((r) => groupEdits.value[r.target]))
      return p.description + " · 使用已修改的" + noun + "组";
    return p.description;
  }
  const periods = [...new Set(p.rules.map((r) => r.stage))];
  return [
    p.enabled ? "已启用" : "已停用",
    periods.length === 0
      ? "暂无规则"
      : periods.length === 1
        ? period(periods[0])
        : periods.length + " 个时期",
  ].join(" · ");
}
function editPlanIcon(index) {
  if (index !== selected.value) pickPlan(index);
  open("edit");
}
const editing = ref(null);
const draft = ref(rule(null));
const targets = ref(new Set());
const adding = computed(() => mode.value === "rule" && !editing.value);
const existing = computed(
  () =>
    new Set(
      plan.value.rules
        .filter((r) => r !== editing.value && r.stage === draft.value.stage)
        .map((r) => r.target),
    ),
);
const alreadyAdded = (id) =>
  mode.value === "rule" && existing.value.has(id) && !targets.value.has(id);
const search = ref(null);
const pickerLimit = ref(36);
const pickerPane = ref("items");
const choosingGroups = computed(
  () => mode.value === "rule" && pickerPane.value === "groups",
);
const keyword = computed(() => query.value.trim().toLowerCase());
function sourceSprite(id) {
  const source = dict[id]?.sources?.[0];
  return source ? sprite("source-" + source) : null;
}
function distinctSource(id) {
  const source = dict[id]?.label;
  return source && source !== names(id) ? source : "";
}
const groupQuery = computed(() => keyword.value.replace(/^所有/, "任意"));
const groupChoices = computed(() =>
  Object.keys(groups.value).filter((key) =>
    names(key).toLowerCase().includes(groupQuery.value),
  ),
);
const results = computed(() => {
  const q = keyword.value;
  if (mode.value === "find") {
    const hits = [];
    plans.value.forEach((p, index) =>
      p.rules.forEach((r) => {
        const id = members(r.target).find((i) => matches(i, q));
        const groupMatch =
          groups.value[r.target] &&
          names(r.target).toLowerCase().includes(groupQuery.value);
        if (
          id != null ||
          groupMatch ||
          p.name.toLowerCase().includes(q) ||
          period(r.stage).toLowerCase().includes(q)
        )
          hits.push({
            index,
            p,
            r,
            id: id ?? members(r.target)[0],
            showGroup: groups.value[r.target] && (groupMatch || !id),
          });
      }),
    );
    return hits;
  }
  return items.filter((i) => matches(i.id, q)).map((i) => i.id);
});
const visibleItems = computed(() =>
  mode.value === "members"
    ? members(editing.value.target).filter((id) => matches(id, keyword.value))
    : results.value,
);
// 两个列表共享搜索和已选项。只有另一边有结果时才自动切换。
watch(keyword, (q) => {
  if (mode.value !== "rule" || !q) return;
  if (!results.value.length && groupChoices.value.length)
    pickerPane.value = "groups";
  else if (!groupChoices.value.length && results.value.length)
    pickerPane.value = "items";
});
const titles = {
  batch: "批量修改规则",
  new: "新建方案",
  edit: "管理方案",
  rule: "添加规则",
  find: "搜索全部方案",
  help: noun + "限制如何生效",
  tools: "在线扫描工具",
  delete: "删除方案",
  remove: "移除规则",
  members: noun + "组明细",
};
const error = computed(() => {
  if (["batch", "rule"].includes(mode.value) && actionError(draft.value))
    return actionError(draft.value);
  if (mode.value === "batch") {
    if (!checked.value.size) return "请选择规则";
    if (
      batchLimit.value !== "" &&
      (!Number.isInteger(batchLimit.value) ||
        batchLimit.value < 1 ||
        batchLimit.value > 2147483647)
    )
      return "数量须为正整数";
    if (
      !draft.value.action &&
      batchLimit.value === "" &&
      batchStage.value === null
    )
      return "请至少修改一项";
    const collision = batchCollision(
      plan.value.rules,
      checked.value,
      batchStage.value,
        catalog,
    );
    if (collision) return collision;
  }
  if (["new", "edit"].includes(mode.value)) {
    if (!title.value.trim()) return "请输入方案名称";
    if (
      plans.value.some(
        (p, i) =>
          p.name === title.value.trim() &&
          (mode.value === "new" || i !== selected.value),
      )
    )
      return "名称已存在";
  }
  if (mode.value === "rule") {
    const d = draft.value;
    if (adding.value ? !targets.value.size : !d.target)
      return "请选择" + noun + "或" + noun + "组";
    if (
      !projectile &&
      (!Number.isInteger(d.limit) || d.limit < 1 || d.limit > 2147483647)
    )
      return "请填写有效的正整数";
    const duplicate = [...(adding.value ? targets.value : [d.target])].find(
      (id) => existing.value.has(id),
    );
    if (duplicate) return names(duplicate) + "在该时段已配置";
  }
  return "";
});
async function open(type, r = null, stage = "") {
  showPlans.value = false;
  showSettings.value = false;
  mode.value = type;
  pickerPane.value = "items";
  query.value = "";
  pickerLimit.value = 36;
  editing.value = r;
  targets.value.clear();
  draft.value = r ? { ...r } : rule(null, 1, stage);
  if (type === "batch") draft.value.action = "";
  title.value = type === "edit" ? plan.value.name : "";
  if (type === "new") {
    customTitle.value = false;
    copyIndex.value = selected.value;
    chooseSource("defaults", 0);
  }
  coverOverride.value = null;
  await nextTick();
  if (!dialog.value.open) dialog.value.showModal();
  dialog.value.scrollTop = 0;
  if (type !== "new") search.value?.focus();
}
function close() {
  dialog.value.close();
  mode.value = "";
}
async function locate(p, r) {
  if (dialog.value.open) close();
  pickPlan(plans.value.indexOf(p));
  focusRule.value = r;
  await nextTick();
  root.value
    ?.querySelector(".rule-row.focused")
    ?.scrollIntoView?.({ block: "center" });
}
function chooseItem(id) {
  if (adding.value) {
    if (targets.value.has(id)) targets.value.delete(id);
    else if (!existing.value.has(id)) targets.value.add(id);
    return;
  }
  if (mode.value === "rule") {
    draft.value.target = id;
    query.value = "";
    return;
  }
}
function changeMethod(r, action, duration) {
  if ((action === "封禁" && duration === undefined) || action === "触发命令") {
    open("rule", r);
    draft.value.action = action;
    return;
  }
  Object.assign(r, methodFields({ ...r, action, duration }));
}
function changeDraftMethod(action, duration) {
  draft.value.action = action;
  if (duration !== undefined) draft.value.duration = duration;
}
function confirm() {
  if (error.value) return;
  const list = plans.value;
  const p = plan.value;
  switch (mode.value) {
    case "batch": {
      const count = checked.value.size;
      const first = checked.value.values().next().value;
      for (const r of checked.value) {
        if (batchStage.value !== null) r.stage = batchStage.value;
        if (batchLimit.value !== "") r.limit = batchLimit.value;
        if (draft.value.action) Object.assign(r, methodFields(draft.value));
      }
      exitBatch();
      notice("已修改 " + count + " 条规则，可撤销");
      if (batchStage.value !== null) {
        stageFilter.value = batchStage.value;
        filterStage();
        focusRule.value = first;
      }
      break;
    }
    case "new": {
      const created=createItemPlan(source.value,title.value.trim(),pickedCover.value);
      if(sourceMode.value==="defaults" && policies?.value.length)
        applyTierDefaults(created,projectile?"proj":"item",new Set(policies.value.map(o=>o.key.slice(5))));
      list.push(created);
      pickPlan(list.length - 1);
      notice("已创建，确认规则后可开启");
      break;
    }
    case "edit":
      p.cover = pickedCover.value;
      p.name = title.value.trim();
      break;
    case "delete":
      list.splice(selected.value, 1);
      pickPlan(0);
      break;
    case "remove":
      p.rules.splice(p.rules.indexOf(editing.value), 1);
      if (!visibleRules.value.length) stageFilter.value = null;
      break;
    case "rule": {
      Object.assign(draft.value, methodFields(draft.value));
      const first = p.rules.length;
      if (editing.value) Object.assign(editing.value, draft.value);
      else {
        const added = Array.from(targets.value, (target) => ({
          ...draft.value,
          target,
        }));
        const warning = overlapNotice(list, p, added, catalog);
        p.rules.push(...added);
        notice(
          "已添加 " +
            added.length +
            " 条规则" +
            (warning ? "。" + warning : ""),
          warning ? 5200 : 2200,
        );
      }
      const r = editing.value || p.rules[first];
      return locate(p, r);
    }
  }
  close();
}
function expand(stage) {
  folded.value = folded.value.includes(stage)
    ? folded.value.filter((t) => t !== stage)
    : [...folded.value, stage];
}
</script>
<template>
  <div ref="root" class="ac-plans" :class="{ standalone: local, projectile }">
    <SuccessModal
      :show="success"
      :text="local ? '已保存到本地' : '已保存并应用'"
      @close="success = false"
    />
    <GroupManager
      ref="manager"
      :plans="plans"
      @created="groupCreated"
      @updated="groupUpdated"
    />
    <TransferDialog ref="transfer" :plans="plans" @append="appendPlans" />
    <header class="bar" @pointerdown="showSettings = false">
      <div class="wrap top">
        <div v-if="local" class="brand">
          <span><Icon name="layers" /></span>TSWeb
        </div>

        <div class="crumb">
          <span>反作弊</span><Icon name="right" />
          <h1>{{ noun }}限制方案</h1>
        </div>
        <SeedRuleList :report="liveSeeds" :dict="dict" :sprite="sprite"
          :workspace="savedWorkspace" :projectile="projectile" />
        <slot
          v-if="projectile"
          name="detection"
          :settings="settings"
          :help="() => open('help')"
          :notice="notice"
        />
        <div class="spacer"></div>
        <button class="lookup" @click="open('find')" aria-label="搜索全部方案">
          <Icon name="search" /><span>{{
            projectile ? (hasSources ? "搜索弹幕、装备或 ID" : "搜索弹幕或 ID") : "搜索方案、物品或 ID"
          }}</span
          ><kbd>/</kbd>
        </button>
        <button
          class="plain manager-link"
          :aria-label="noun + '组'"
          :title="noun + '组'"
          @click="manager.show()"
        >
          <Icon name="groupBox" /><span>{{ noun }}组</span>
        </button>
        <button
          class="plain transfer-link"
          aria-label="导入导出"
          title="导入导出"
          @click="transfer.show(selected)"
        >
          <Icon name="transfer" /><span>导入导出</span>
        </button>
        <button
          v-if="local"
          class="square"
          @click="theme"
          aria-label="切换主题"
        >
          <Icon :name="dark ? 'sun' : 'moon'" />
        </button>
      </div>
    </header>

    <section
      v-if="!projectile"
      class="wrap detection"
      aria-label="检测设置"
      :class="{ expanded: showSettings, suspended: !settings.enabled }"
    >
      <button
        class="detect-summary"
        :aria-expanded="showSettings"
        @click="showSettings = !showSettings"
      >
        <Icon name="shield" /><strong>检测设置</strong
        ><small>{{ settings.enabled ? "实时 " + activeChecks.length + "/3 · " + (settings.auto ? settings.interval + " 秒扫描" : "扫描关闭") : "已关闭" }}</small
        ><Icon name="down" />
      </button>
      <div class="detect-controls">
        <div v-for="item of detectors" :key="item.key" class="detect-option" :class="'detect-' + item.key">
          <button
            class="detect-switch"
            role="switch"
            :aria-label="item.label"
            :aria-checked="settings[item.key]"
            :disabled="item.key !== 'enabled' && !settings.enabled"
            :title="item.hint"
            @click="settings[item.key] = !settings[item.key]"
          >
            <span v-if="item.key === 'enabled'" class="shield"><Icon name="shield" /></span>
            {{ item.label
            }}<span class="toggle" :aria-checked="settings[item.key]"
              ><i
            /></span>
          </button>
          <label
            v-if="item.key === 'auto'"
            class="interval"
            title="1 到 3600 秒，自动扫描开启后生效"
            >
            <span
              ><input
                type="number"
                aria-label="扫描间隔（秒）"
                min="1"
                max="3600"
                step="1"
                :value="settings.interval"
                :disabled="!settings.enabled || !settings.auto"
                @change="setIntervalSeconds"
                @keydown.enter="$event.target.blur()"
              />秒</span
            >
          </label>
        </div>
      </div>
      <button
        class="scan-link"
        @click="open('tools')"
        aria-label="在线扫描工具"
        title="在线扫描工具"
      >
        <Icon name="scan" /><span>扫描工具</span>
      </button>
    </section>
    <main class="wrap" @pointerdown="showSettings = false">
      <button
        class="scrim"
        v-if="showPlans"
        @click="showPlans = false"
        aria-label="收起方案列表"
      ></button>
      <div role="complementary" class="library" :class="{ shown: showPlans }">
        <div class="library-title">
          <h2>方案列表</h2>
          <span class="spacer" /><small
            >已启用 {{ enabled }} / {{ plans.length }}</small
          >
          <button
            class="square mobile"
            @click="showPlans = false"
            aria-label="关闭方案列表"
          >
            <Icon name="close" />
          </button>
        </div>
        <div class="plans">
          <div
            v-for="(p, index) in plans"
            :key="index"
            class="plan"
            :class="{ selected: index === selected, off: !p.enabled }"
          >
            <button
              class="cover"
              :aria-label="'更换' + p.name + '的图标'"
              title="更换方案图标"
              @click="editPlanIcon(index)"
            >
              <img :src="sprite(p.cover)" alt="" /><Icon name="edit" />
            </button>
            <button
              class="choose"
              @click="pickPlan(index)"
              :aria-pressed="index === selected"
            >
              <span class="plan-name"
                ><strong
                  >{{ p.name
                  }}<i
                    v-if="changed(p)"
                    class="unsaved"
                    aria-label="有未保存的修改"
                    title="有未保存的修改" /></strong
                ><small
                  >{{ p.rules.length }} 条规则 <b>·</b>
                  {{ counts(p) }} 个时段</small
                ></span
              >
            </button>
            <button
              class="toggle"
              role="switch"
              :aria-checked="p.enabled"
              :aria-label="p.name + ' 开关'"
              @click="switchPlan(p)"
            >
              <i />
            </button>
          </div>
        </div>

        <button class="create secondary" @click="open('new')">
          <Icon name="plus" />新建方案
        </button>
        <slot name="library-footer" :settings="settings" />
      </div>
      <section class="panel editor">
        <div class="panel-title">
          <div class="plan-title">
            <button
              class="mobile choose-menu"
              :aria-expanded="showPlans"
              @click="showPlans = true"
            >
              <Icon name="layers" />方案列表<Icon name="down" />
            </button>

            <h2>
              <button
                class="edit-title"
                aria-label="管理方案"
                :title="plan.name + ' · 更换图标、重命名或删除方案'"
                @click="open('edit')"
              >
                <span class="heading-name">{{ plan.name }}</span>
                <span
                  class="state"
                  :class="{ paused: !plan.enabled || !settings.enabled }"
                  >{{
                    !plan.enabled
                      ? "已停用"
                      : settings.enabled
                        ? "已启用"
                        : "检测暂停"
                  }}</span
                >
                <Icon name="edit" />
              </button>
            </h2>
          </div>
          <div class="editor-tools" :class="{ ordering: manual }">
            <StagePicker
              v-if="blocks.length > 1"
              v-model="stageFilter"
              :blocks="blocks"
              class="stage-filter"
              :disabled="batch"
              @change="filterStage"
            />
            <span v-if="manual" class="move-hint" role="status">
              同一时段内拖动或点击箭头调整顺序
            </span>
            <button
              v-if="!batch && plan.rules.length"
              type="button"
              class="secondary manual-order"
              :aria-label="manual ? '完成排序' : '手动排序'"
              :class="{ finishing: manual }"
              :disabled="!manual && !canMove"
              :title="
                manual
                  ? '完成排序（Esc）'
                  : canMove
                    ? '调整同一时段内的规则顺序'
                    : '同一时段至少需要两条规则'
              "
              @click="manual ? resetOrder() : (manual = true)"
            >
              <Icon :name="manual ? 'check' : 'reorder'" />
              <span
                ><span class="button-detail">{{
                  manual ? "完成" : "手动"
                }}</span
                >排序</span
              >
            </button>
            <button
              v-if="plan.rules.length && !manual"
              class="secondary bulk-toggle"
              :aria-label="batch ? '退出批量' : '批量修改'"
              :aria-pressed="batch"
              @click="batch ? exitBatch() : (batch = true)"
            >
              <Icon :name="batch ? 'close' : 'batch'" />
              <span v-if="batch">退出批量</span>
              <span v-else>批量<span class="button-detail">修改</span></span>
            </button>
            <button
              v-if="!batch && !manual"
              class="secondary add-rule"
              aria-label="添加规则"
              @click="open('rule', null, stageFilter ?? '')"
            >
              <Icon name="plus" /><span
                >添加<span class="button-detail">规则</span></span
              >
            </button>
          </div>
        </div>
        <div class="bulk-bar" v-if="batch">
          <label
            ><input
              type="checkbox"
              :checked="allChecked(visibleRules)"
              :indeterminate="checked.size > 0 && !allChecked(visibleRules)"
              @change="checkRows(visibleRules)"
            />
            全选 {{ visibleRules.length }} 条</label
          >
          <div class="spacer" />
          <button class="primary" :disabled="!checked.size" @click="openBatch">
            修改已选 {{ checked.size }} 条
          </button>
        </div>
        <div v-if="!blocks.length" class="empty">
          还没有规则，点击「添加规则」选择{{ noun }}和生效时段。
        </div>
        <div v-else class="rule-scroll">
          <div class="cols legend">
            <span class="item-heading">{{ noun }}名称</span>
            <span class="id-heading">ID</span>
            <span v-if="projectile" class="proj-source" :title="hasSources ? '可能的来源，通用弹药可悬停查看兼容武器' : '请将物品库和弹幕库同时更新至 1.1.0 或更高的相同版本'">{{ hasSources ? "可能来源" : "来源库未加载" }}</span>
            <span v-if="!projectile">触发数量</span>
            <span>处理方式</span>
            <span>{{ manual ? "移动" : batch ? "选择" : "操作" }}</span>
          </div>
          <section
            v-for="block in visibleBlocks"
            :key="block.stage"
            class="block"
          >
            <div class="group-line">
              <input
                v-if="batch"
                type="checkbox"
                :aria-label="'选择' + period(block.stage) + '的规则'"
                :checked="allChecked(block.rows)"
                :indeterminate="
                  !allChecked(block.rows) &&
                  block.rows.some((r) => checked.has(r))
                "
                @change="checkRows(block.rows)"
              />
              <button
                @click="expand(block.stage)"
                :aria-expanded="!folded.includes(block.stage)"
              >
                <Icon :name="folded.includes(block.stage) ? 'right' : 'down'" />
                <img
                  v-if="block.stage"
                  :src="stageIcon(block.stage)"
                  :data-boss="block.stage"
                  alt=""
                /><Icon v-else name="globe" /> {{ period(block.stage) }}
                <small>{{ block.rows.length }} 条</small>
              </button>
              <button
                v-if="!batch && !manual"
                class="square"
                :aria-label="'在' + period(block.stage) + '添加规则'"
                @click="open('rule', null, block.stage)"
              >
                <Icon name="plus" />
              </button>
            </div>
            <template v-if="!folded.includes(block.stage)">
              <div
                v-for="(r, rowIndex) in block.rows"
                :key="r.target"
                class="cols rule-row"
                :class="{
                  focused: manual
                    ? r === moved
                    : batch
                      ? checked.has(r)
                      : r === focusRule,
                  dragging: dragging === r,
                  selecting: batch,
                  moving: manual,
                  'drag-before':
                    over === r &&
                    dragging &&
                    rowIndex < block.rows.indexOf(dragging),
                  'drag-after':
                    over === r &&
                    dragging &&
                    rowIndex > block.rows.indexOf(dragging),
                }"
                @dragover="trackDrag($event, r)"
                @dragleave="
                  over === r &&
                  !$event.currentTarget.contains($event.relatedTarget) &&
                  (over = null)
                "
                @drop="drop($event, block, rowIndex)"
                @click="batch && checkRows([r])"
              >
                <div class="identity">
                  <span
                    v-if="manual"
                    class="drag-handle"
                    :draggable="block.rows.length > 1"
                    :title="
                      block.rows.length > 1
                        ? '拖动调整顺序'
                        : '此时段只有一条规则'
                    "
                    @dragstart="startDrag($event, r)"
                    @dragend="endDrag"
                    ><Icon name="grip"
                  /></span>
                  <input
                    v-if="batch"
                    type="checkbox"
                    :checked="checked.has(r)"
                    :aria-label="'选择' + names(r.target)"
                    @click.stop
                    @change="checkRows([r])"
                  />
                  <span v-if="manual" class="item-link">
                    <img :src="icon(r.target)" alt="" draggable="false" />
                    <strong>{{ names(r.target) }}</strong>
                  </span>
                  <button
                    v-else
                    class="item-link"
                    @click.stop="batch ? checkRows([r]) : open('rule', r)"
                    :title="
                      (batch ? '选择 · ' : '编辑规则 · ') + names(r.target)
                    "
                  >
                    <img :src="icon(r.target)" alt="" /><strong>{{
                      names(r.target)
                    }}</strong>
                  </button>
                  <span
                    v-if="
                      projectile && !groups[r.target] && dict[r.target]?.english
                    "
                    class="proj-english"
                    :title="dict[r.target].english"
                    >{{ dict[r.target].english }}</span
                  >
                  <span v-if="manual && groups[r.target]" class="qty">
                    {{ members(r.target).length }} 种
                  </span>
                  <button
                    v-else-if="groups[r.target]"
                    class="qty"
                    :aria-label="'查看' + names(r.target) + '包含的' + noun"
                    @click.stop="open('members', r)"
                  >
                    查看 {{ members(r.target).length }} 种<Icon name="right" />
                  </button>
                  <small v-else>#{{ r.target }}</small>
                  <button
                    v-if="r.action === '触发命令' && !batch && !manual"
                    class="cmd-preview"
                    :title="r.command"
                    @click="open('rule', r)"
                  >
                    <Icon name="command" /><span>{{ r.command }}</span>
                  </button>
                </div>
                <span
                  v-if="projectile"
                  class="proj-source"
                  :title="dict[r.target]?.detail"
                >
                  <template v-if="dict[r.target]?.label">
                    <img
                      v-if="sourceSprite(r.target)"
                      :src="sourceSprite(r.target)"
                      alt=""
                      draggable="false"
                    />
                    <span>{{ dict[r.target].label }}</span>
                  </template>
                  <template v-else>—</template>
                </span>
                <template v-if="manual">
                  <span v-if="!projectile">≥ {{ r.limit }}</span>
                  <span><ActionLabel :row="r" /></span>
                  <div class="ops move-controls">
                    <button
                      class="square"
                      title="上移一位"
                      :disabled="rowIndex === 0"
                      :aria-label="'上移' + names(r.target)"
                      @click="move(block, rowIndex, rowIndex - 1)"
                    >
                      <Icon name="arrowUp" />
                    </button>
                    <button
                      class="square"
                      title="下移一位"
                      :disabled="rowIndex === block.rows.length - 1"
                      :aria-label="'下移' + names(r.target)"
                      @click="move(block, rowIndex, rowIndex + 1)"
                    >
                      <Icon name="arrowDown" />
                    </button>
                  </div>
                </template>
                <template v-else-if="batch"
                  ><span v-if="!projectile">≥ {{ r.limit }}</span
                  ><span><ActionLabel :row="r" /></span
                  ><small>{{
                    checked.has(r) ? "已选" : "未选"
                  }}</small></template
                >
                <template v-else>
                  <QuantityInput
                    v-if="!projectile"
                    inline
                    :label="names(r.target) + '触发数量'"
                    v-model="r.limit"
                    @invalid="notice('触发数量须为 1 到 2147483647 的整数')"
                  />
                  <ActionPicker
                    class="action-select"
                    :row="r"
                    :label="names(r.target) + '处理方式'"
                    @choose="
                      (action, duration) => changeMethod(r, action, duration)
                    "
                  />
                  <div class="ops">
                    <button
                      class="square"
                      @click="open('rule', r)"
                      title="编辑规则"
                      :aria-label="'编辑' + names(r.target)"
                    >
                      <Icon name="edit" />
                    </button>
                    <button
                      class="square danger"
                      @click="open('remove', r)"
                      title="移除规则"
                      :aria-label="'移除' + names(r.target)"
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                </template>
              </div>
            </template>
          </section>
        </div>

        <div class="hint footnote">
          <Icon name="info" />
          <span v-if="manual">仅调整同一时段内的顺序，保存后生效。</span>
          <span v-else-if="batch">可按时段全选，也可点选单条规则。</span>
          <span v-else>{{ ruleHint }}</span>
          <button @click="open('help')">生效说明<Icon name="right" /></button>
        </div>
      </section>
    </main>
    <footer @pointerdown="showSettings = false">
      <div class="wrap">
        <span class="save-status"
          ><i :class="{ edited: dirty }" />{{
            dirty ? "未保存" : local ? localName + " · 本地副本" : "已同步"
          }}<small
            >{{ total }} 条规则 ·
            {{ local ? "仅保存在浏览器" : "保存后应用全部已启用方案" }}</small
          ></span
        >
        <div class="spacer" />
        <div class="history">
          <button
            class="square"
            aria-label="撤销上一步"
            title="撤销上一步 (Ctrl+Z)"
            :disabled="!undo.length"
            @click="restore(undo, redo)"
          >
            <Icon name="undo" />
          </button>
          <button
            class="square"
            aria-label="重做"
            title="重做 (Ctrl+Shift+Z)"
            :disabled="!redo.length"
            @click="restore(redo, undo)"
          >
            <Icon name="redo" />
          </button>
        </div>
        <button class="primary" :disabled="saving" @click="save">
          <Icon name="save" />{{
            saving ? "保存中…" : local ? "保存到本地" : "保存并应用"
          }}
        </button>
      </div>
    </footer>
    <div class="toast" role="status" v-if="toast">{{ toast }}</div>
    <dialog
      :class="{
        'create-plan': mode === 'new',
        extended:
          ['batch', 'rule'].includes(mode) &&
          ['触发命令', '封禁'].includes(draft.action),
      }"
      ref="dialog"
      @cancel="mode = ''"
      @click.self="close"
    >
      <div class="modal">
        <div class="panel-title">
          <h2>{{ mode === "rule" && editing ? "编辑规则" : titles[mode] }}</h2>
          <span class="spacer" /><button
            class="square"
            @click="close"
            aria-label="关闭"
          >
            <Icon name="close" />
          </button>
        </div>
        <form @submit.prevent="confirm">
          <slot v-if="mode === 'tools'" name="tools" :holders="showHolders"
            ><div class="help">
              <p>
                本地预览没有连接玩家数据。以下操作仅在正式面板连接游戏服后可用。
              </p>
              <p>
                <strong>搜索指定物品</strong>按物品 ID 查询持有者及持有数量。
              </p>
              <p>
                <strong>扫描在线玩家</strong
                >立即检查已登录的在线玩家背包，可能触发没收和处罚。
              </p>
            </div>
          </slot>
          <slot
            v-if="mode === 'help' && projectile"
            name="help"
            :settings="settings"
          />
          <div class="help" v-else-if="mode === 'help'">
            <p>
              <strong>当前全局设置</strong
              >{{
                detectionText
              }}。手持、存箱、丢弃和自动扫描可分别开启。关闭「启用检测」暂停全部物品方案，保留各项设置。
            </p>
            <p>
              <strong>生效时段</strong
              >全时期规则不受进度影响。其他时期只看当前世界的击杀记录、进度标记或事件完成状态。血肉墙有击杀记录或已进入困难模式，任一条件满足即解锁。
            </p>
            <p>
              <strong>组合时期</strong>任意邪恶 Boss
              指世界吞噬者或克苏鲁之脑。任意三王指毁灭者、双子魔眼或机械骷髅王。击败其中一个即可解锁对应组合。「全部三王」要求三个机械
              Boss 均已击败。两个邪恶 Boss
              共用世界标记，单独限制时按各自击杀记录判断。
            </p>
            <p>
              <strong>触发数量</strong
              >背包扫描逐格比较，手持审查按手中这叠物品判断，数量等于阈值也会触发。物品组内任一种都能命中，不同物品和格子不累加。
            </p>
            <p>
              <strong>存箱与丢弃</strong
              >开启对应检测后，按本次上报的堆叠数量判断，命中即拦截操作，关闭没收也会拦截。关闭某项只跳过该操作的违禁物品检查，其他检测、丢出限流和箱子安全校验不受影响。
            </p>
            <p>
              <strong>在线扫描与手持审查</strong
              >同次检查可能命中多条规则。标准处理按封禁、踢出、记录的优先级执行一次，封禁取最长时长，永久优先。开启没收时会清空命中物品所在的整格，固定处理选择「记录」也会没收。分级处理以当前等级的物品设置为准，同格命中任一没收规则即清空。
            </p>
            <p>
              <strong>触发命令</strong
              >选择「触发命令」后，由服务器逐条执行命令，不参与以上标准处理的合并。
            </p>
          </div>
          <template v-if="mode === 'batch'">
            <p>
              将修改「{{ plan.name }}」中的
              <strong>{{ checked.size }} 条规则</strong
              >。未改动的项目保留每条规则各自的原值。
            </p>
            <StagePicker class="batch-stage" v-model="batchStage" keep />
            <p v-if="stageHints[batchStage]" class="group-tip stage-hint">
              {{ stageHints[batchStage] }}
            </p>
            <div class="fields">
              <div v-if="!projectile" class="number-field">
                触发数量<QuantityInput
                  v-model="batchLimit"
                  keep
                  label="批量触发数量"
                />
              </div>
              <label
                >处理方式<ActionPicker
                  keep
                  :row="draft"
                  @choose="changeDraftMethod"
              /></label>
            </div>
            <MethodOptions
              :action="draft.action"
              v-model:duration="draft.duration"
              v-model:command="draft.command"
            />
            <div class="bulk-review">
              <template v-for="block in blocks" :key="block.stage">
                <div
                  v-for="r in block.rows.filter((row) => checked.has(row))"
                  :key="r.target"
                >
                  <img :src="icon(r.target)" alt="" /><span>{{
                    names(r.target)
                  }}</span>
                  <small
                    >{{ period(r.stage)
                    }}<span class="line"
                      ><template v-if="!projectile">≥ {{ r.limit }} · </template
                      ><ActionLabel :row="r" /></span
                    ></small
                  >
                  <Icon name="right" />
                  <strong
                    >{{ period(batchStage ?? r.stage)
                    }}<span class="line"
                      ><template v-if="!projectile"
                        >≥ {{ batchLimit || r.limit }} ·
                      </template>
                      <ActionLabel :row="draft.action ? draft : r" /></span
                    ></strong
                  >
                </div>
              </template>
            </div>
          </template>
          <template v-if="mode === 'new' || mode === 'edit'">
            <div
              v-if="mode === 'new'"
              class="segment source-modes"
              role="group"
              aria-label="创建方式"
            >
              <button
                v-for="(label, kind) in sourceModes"
                :key="kind"
                type="button"
                :aria-pressed="sourceMode === kind"
                @click="chooseSource(kind)"
              >
                {{ label }}
              </button>
            </div>
            <div
              class="plan-setup"
              :class="{ split: mode === 'new' && source }"
            >
              <div v-if="mode === 'new' && source" class="source-options">
                <div class="source-intro">
                  {{
                    sourceMode === "defaults"
                      ? "从内置规则创建，不影响已有方案。"
                      : "复制当前规则，包含尚未保存的修改。"
                  }}
                </div>
                <div
                  class="source-list"
                  :key="sourceMode"
                  role="group"
                  :aria-label="sourceModes[sourceMode]"
                >
                  <button
                    type="button"
                    v-for="(p, i) in sources"
                    :key="i"
                    class="source-choice"
                    :aria-pressed="sourceIndex === i"
                    @click="chooseSource(sourceMode, i)"
                  >
                    <img :src="sprite(p.cover)" alt="" />
                    <strong :title="p.name">{{ p.name }}</strong>
                    <span>{{ p.rules.length }} 条</span>
                    <small>{{ sourceDescription(p) }}</small>
                  </button>
                </div>
              </div>
              <div class="plan-details">
                <label
                  >方案名称<input
                    ref="search"
                    v-model="title"
                    maxlength="32"
                    @input="customTitle = !!$event.target.value.trim()"
                    placeholder="例如：建筑服专用"
                /></label>
                <PlanCover
                  :value="pickedCover"
                  @select="coverOverride = $event"
                />
              </div>
            </div>
          </template>
          <div class="rule-fields-preview" v-if="mode === 'rule'">
            <div class="chosen" v-if="draft.target">
              <img :src="icon(draft.target)" alt="" />{{ names(draft.target) }}
              <small>{{
                groups[draft.target]
                  ? members(draft.target).length + " 种"
                  : "#" + draft.target
              }}</small>
              <div class="spacer" />
              <button type="button" class="plain" @click="draft.target = null">
                更换
              </button>
            </div>

            <StagePicker v-model="draft.stage" />
            <p v-if="stageHints[draft.stage]" class="group-tip stage-hint">
              {{ stageHints[draft.stage] }}
            </p>
            <div class="fields">
              <div v-if="!projectile" class="number-field">
                触发数量 ≥<QuantityInput v-model="draft.limit" />
              </div>
              <label
                >处理方式<ActionPicker :row="draft" @choose="changeDraftMethod"
              /></label>
            </div>
            <MethodOptions
              :action="draft.action"
              v-model:duration="draft.duration"
              v-model:command="draft.command"
            />
            <p class="group-tip" v-if="draft.action !== '触发命令'">
              {{ ruleHint }}
            </p>
            <p
              v-if="
                (groups[draft.target] ||
                  (adding && [...targets].some((id) => groups[id]))) &&
                (projectile || draft.limit > 0)
              "
              class="group-tip"
            >
              <template v-if="projectile"
                >组内任一种弹幕都按此规则处理。</template
              ><template v-else
                >组内任一种物品单格达到
                {{ draft.limit }} 件即触发。不同物品、不同格子不累加。</template
              >
            </p>
          </div>
          <p v-if="mode === 'remove'">
            从「{{ plan.name }}」移除「{{ period(editing.stage) }} ·
            {{ names(editing.target) }}」？
          </p>
          <p v-if="mode === 'delete'">
            删除「{{ plan.name }}」及其中的
            {{ plan.rules.length }} 条规则？其他方案保持不变。
          </p>
          <div
            class="rule-picker"
            v-if="
              ['find', 'members'].includes(mode) ||
              (mode === 'rule' && !draft.target)
            "
          >
            <label class="search"
              ><Icon name="search" /><input
                type="search"
                ref="search"
                v-model="query"
                @input="pickerLimit = 36"
                :placeholder="
                  mode === 'find'
                    ? projectile
                      ? (hasSources ? '按弹幕、装备名称、弹幕 ID、方案或时段搜索' : '按弹幕名称、ID、方案或时段搜索')
                      : '按' + noun + '名称、ID、方案或时段搜索'
                    : mode === 'rule'
                      ? '搜索' + noun + '组、单个' + noun + '或 ID'
                      : '搜索' + noun + '名称或 ID'
                "
                @keydown.enter.prevent="
                  mode === 'find' &&
                  results.length &&
                  locate(results[0].p, results[0].r)
                "
            /></label>
            <div v-if="mode === 'rule'" class="picker-switch">
              <div role="group" aria-label="选择范围">
                <button
                  type="button"
                  :aria-pressed="!choosingGroups"
                  @click="pickerPane = 'items'"
                >
                  单个{{ noun }} <small>{{ results.length }}</small>
                </button>
                <button
                  type="button"
                  :aria-pressed="choosingGroups"
                  @click="pickerPane = 'groups'"
                >
                  {{ noun }}组 <small>{{ groupChoices.length }}</small>
                </button>
              </div>
              <button
                v-if="choosingGroups"
                class="inline-group"
                type="button"
                @click="manager.show('')"
              >
                <Icon name="plus" />新建{{ noun }}组
              </button>
              <small v-else-if="adding">可跨列表多选</small>
            </div>
            <div class="hint member-actions" v-if="mode === 'members'">
              <span
                >{{ names(editing.target) }} · 共
                {{ members(editing.target).length }}
                种，{{
                  projectile ? "任一种弹幕均可命中" : "按单个物品逐格判断"
                }}</span
              >
              <button
                type="button"
                class="inline-group"
                @click="manager.show(editing.target)"
              >
                <Icon name="edit" />编辑{{ noun }}组
              </button>
            </div>
            <div v-else-if="mode === 'find'" class="hint">
              共 {{ results.length }} 条规则，点击定位
            </div>
            <div
              class="results"
              :key="[query, pickerPane].join(':')"
              :aria-label="'浏览' + noun + (choosingGroups ? '组' : '')"
            >
              <div v-if="choosingGroups" class="group-options">
                <button
                  type="button"
                  v-for="key in groupChoices"
                  :key="key"
                  :disabled="alreadyAdded(key)"
                  :aria-pressed="adding ? targets.has(key) : undefined"
                  @click="chooseItem(key)"
                >
                  <img :src="icon(key)" alt="" />
                  <strong>{{ names(key) }}</strong>
                  <small>{{ members(key).length }} 种</small>
                  <em v-if="alreadyAdded(key)">已配置</em>
                  <Icon v-else-if="adding && targets.has(key)" name="check" />
                </button>
                <div v-if="!groupChoices.length" class="empty">
                  没有匹配的{{ noun }}组
                </div>
              </div>
              <template v-else-if="mode === 'find'">
                <button
                  type="button"
                  v-for="({ p, r, id, showGroup }, i) of results.slice(
                    0,
                    pickerLimit,
                  )"
                  :key="i"
                  @click="locate(p, r)"
                >
                  <img
                    :src="showGroup ? icon(r.target) : sprite(id)"
                    alt=""
                  /><span
                    >{{ showGroup ? names(r.target) : names(id) }}
                    <small>{{
                      showGroup
                        ? members(r.target).length + " 种"
                        : "#" +
                          id +
                          (distinctSource(id) ? " · " + distinctSource(id) : "")
                    }}</small
                    ><small class="line"
                      >{{ p.name }} · {{ period(r.stage) }}
                      {{
                        groups[r.target] && !showGroup
                          ? "· " + names(r.target)
                          : ""
                      }}</small
                    ></span
                  ><em
                    >{{
                      p.enabled ? (projectile ? "" : "≥ " + r.limit) : "已停用"
                    }}<small class="line"><ActionLabel :row="r" /></small></em
                  ><Icon name="right" />
                </button>
              </template>
              <template v-else>
                <component
                  :is="mode === 'members' ? 'div' : 'button'"
                  class="item-result"
                  :type="mode === 'members' ? undefined : 'button'"
                  v-for="id in visibleItems.slice(0, pickerLimit)"
                  :key="id"
                  :disabled="alreadyAdded(id)"
                  :aria-pressed="adding ? targets.has(id) : undefined"
                  @click="chooseItem(id)"
                >
                  <img :src="icon(id)" alt="" />{{ names(id)
                  }}<small>{{ dict[id].english }}</small
                  ><em>{{ alreadyAdded(id) ? "已配置 · " : "" }}#{{ id }}</em
                  ><Icon v-if="adding && targets.has(id)" name="check" />
                </component>
              </template>
              <div
                v-if="
                  !choosingGroups &&
                  !(mode === 'find' ? results : visibleItems).length
                "
                class="empty"
              >
                {{
                  mode === "rule" && groupChoices.length
                    ? "没有匹配的单个" + noun + "，请切换到" + noun + "组"
                    : "没有匹配结果"
                }}
              </div>
              <button
                type="button"
                v-if="
                  !choosingGroups &&
                  (mode === 'find' ? results : visibleItems).length >
                    pickerLimit
                "
                class="plain"
                @click="pickerLimit += 50"
              >
                显示更多
              </button>
            </div>
            <div class="basket" v-if="adding && targets.size">
              <button
                type="button"
                v-for="id in targets"
                :key="id"
                @click="targets.delete(id)"
                :aria-label="'取消选择' + names(id)"
                :class="{ red: existing.has(id) }"
              >
                {{ names(id) }} <Icon name="close" />
              </button>
            </div>
          </div>
          <div
            class="form-end"
            v-if="!['help', 'tools', 'members', 'find'].includes(mode)"
          >
            <button
              v-if="mode === 'edit' && plans.length > 1"
              type="button"
              class="plain red"
              @click="open('delete')"
            >
              删除方案
            </button>
            <small class="hint" v-if="error">{{ error }}</small>
            <small class="hint" v-else-if="mode === 'new'"
              >{{ source?.rules.length ?? 0 }} 条规则 · 默认停用</small
            >
            <span class="spacer" /><button
              type="button"
              class="plain"
              @click="close"
            >
              取消
            </button>
            <button type="submit" class="primary" :disabled="!!error">
              {{
                adding
                  ? "添加 " + targets.size + " 条"
                  : mode === "batch"
                    ? "确认修改"
                    : mode === "new"
                      ? "创建方案"
                      : mode === "remove"
                        ? "确认移除"
                        : mode === "delete"
                          ? "确认删除"
                          : "确定"
              }}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  </div>
</template>
