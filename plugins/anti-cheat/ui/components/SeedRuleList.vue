<script setup>
import { usePlanCatalog } from "./plans/rules.js";
import { seedGroups } from "../utils/seedGroups.js";
const { stageIcon, builtIn } = usePlanCatalog();
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onDeactivated,
  ref,
  useId,
  watch,
} from "vue";

const props = defineProps({
  report: Object,
  workspace: Object,
  projectile: Boolean,
  dict: { type: Object, required: true },
  sprite: { type: Function, required: true },
});
const panelId = useId();
const expanded = ref(false);
const openGroup = ref(null);
const openStage = ref(null);
const bundleKey = (group, row) => group.key + ":" + row.id;
function toggleGroup(key) {
  openGroup.value = openGroup.value === key ? null : key;
}
const root = ref(null),
  trigger = ref(null),
  panel = ref(null);
const visible = computed(() => !!props.report?.traits?.length);
const rows = computed(() => (props.report?.enabled ? props.report.rows : []));
const bundle = computed(() => seedGroups(props.workspace, builtIn, props.projectile));
const unlocked = computed(() => props.report?.enabled ? props.report.unlocked ?? [] : []);
const groups = computed(() => {
  const grouped = new Map();
  function add(row, resolved) {
    const swap = !resolved && row.target !== 0;
    const key = row.stage + ":" + (resolved ? "resolved" : swap);
    if (!grouped.has(key))
      grouped.set(key, {
        key,
        stage: row.stage,
        resolved,
        swap,
        count: 0,
        reasons: new Map(),
      });
    const group = grouped.get(key);
    group.count++;
    if (!group.reasons.has(row.reason)) group.reasons.set(row.reason, []);
    group.reasons.get(row.reason).push(row);
  }
  rows.value.forEach(row => add(row, false));
  unlocked.value.forEach(row => add(row, true));
  for (const group of grouped.values()) {
    if (group.swap) continue;
    for (const [reason, entries] of group.reasons)
      group.reasons.set(reason, bundle.value(group.stage, entries));
  }
  return [...grouped.values()].sort((a, b) =>
    Number(b.resolved) - Number(a.resolved) || Number(b.swap) - Number(a.swap));
});
const name = (id) => props.dict[id]?.chinese || props.dict[id]?.english || "";
function stageSummary(group) {
  const entries = [...group.reasons.values()].flat();
  const labels = entries.filter(row => row.members).sort((a, b) => b.members.length - a.members.length)
    .map(row => row.name);
  if (!labels.length) labels.push(name(entries[0].id) || "#" + entries[0].id);
  return labels.slice(0, 2).join("、") + (entries.length > Math.min(labels.length, 2) ? "等" : "");
}
const status = computed(() =>
  !props.report?.enabled
    ? "检测已关闭"
    : rows.value.length
      ? rows.value.length + " 项临时调整"
      : unlocked.value.length ? "相关进度已解锁" : "无调整",
);

function position() {
  if (!trigger.value || !panel.value) return;
  const box = trigger.value.getBoundingClientRect();
  const width = Math.min(520, window.innerWidth - 20);
  const above = box.top - 18,
    below = window.innerHeight - box.bottom - 18;
  const up = below < 280 && above > below;
  Object.assign(panel.value.style, {
    width: width + "px",
    left:
      Math.max(10, Math.min(box.left, window.innerWidth - width - 10)) + "px",
    top: up ? "auto" : box.bottom + 8 + "px",
    bottom: up ? window.innerHeight - box.top + 8 + "px" : "auto",
    maxHeight: Math.max(0, up ? above : below) + "px",
  });
}
function outside(event) {
  if (event.type === "scroll" && !event.target?.contains?.(trigger.value))
    return;
  if (!root.value?.contains(event.target)) close();
}
function close(restore = false) {
  if (!expanded.value) return;
  expanded.value = false;
  openGroup.value = null;
  openStage.value = null;
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("focusin", outside, true);
  document.removeEventListener("scroll", outside, true);
  window.removeEventListener("resize", position);
  if (restore) trigger.value?.focus({ preventScroll: true });
}
async function toggle() {
  if (expanded.value) return close(true);
  expanded.value = true;
  await nextTick();
  if (!panel.value || !expanded.value) return;
  position();
  panel.value.showPopover?.();
  panel.value.focus({ preventScroll: true });
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside, true);
  document.addEventListener("scroll", outside, true);
  window.addEventListener("resize", position);
}
watch(visible, (value) => {
  if (!value) close();
});
onBeforeUnmount(() => close());
onDeactivated(() => close());
</script>

<template>
  <div
    v-if="visible"
    ref="root"
    class="seed-list"
    @keydown.esc.stop.prevent="close(true)"
  >
    <button
      ref="trigger"
      type="button"
      class="seed-summary"
      :title="report.traits.join(' · ') + ' · ' + status"
      :aria-label="'彩蛋适配，' + status"
      :aria-expanded="expanded"
      :aria-controls="expanded ? panelId : undefined"
      @click="toggle"
    >
      <svg class="seed-sprout" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 21v-7C12 6 16 3 22 3c0 7-3 10-10 10ZM12 17C12 10 8 8 2 8c0 6 4 9 10 9ZM6 21h12"
        />
      </svg>
      <span class="seed-label">彩蛋适配</span>
      <span class="seed-number">{{ rows.length }}</span>
      <svg class="seed-arrow" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m3 6 5 5 5-5" />
      </svg>
    </button>
    <section
      v-if="expanded"
      ref="panel"
      :id="panelId"
      popover="manual"
      tabindex="-1"
      class="seed-body"
      aria-label="彩蛋规则适配"
    >
      <div class="seed-head">
        <div class="seed-heading">
          <strong>彩蛋适配</strong>
          <span class="seed-live" v-if="rows.length">自动生效</span>
          <span v-if="report.demo" class="seed-demo">演示</span>
          <button
            type="button"
            class="seed-close"
            aria-label="收起彩蛋适配"
            @click="close(true)"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m3 3 10 10M13 3 3 13" />
            </svg>
          </button>
        </div>
        <div class="seed-traits">{{ report.traits.join(" · ") }}</div>
      </div>
      <div
        v-if="groups.length"
        class="seed-changes"
        tabindex="0"
        role="list"
        aria-label="彩蛋适配和已解锁进度"
      >
        <div
          v-for="group of groups"
          :key="group.key"
          class="seed-group"
          :class="{ 'seed-resolved': group.resolved }"
          role="listitem"
        >
          <button
            v-if="group.resolved"
            type="button"
            class="seed-resolved-toggle"
            :aria-expanded="openStage === group.key"
            @click="openStage = openStage === group.key ? null : group.key"
          >
            <img v-if="stageIcon(group.stage)" :src="stageIcon(group.stage)" alt="" />
            <span class="seed-unlocked-label">
              <strong>{{ group.stage }}前</strong>
              <span>{{ stageSummary(group) }}</span>
            </span>
            <span class="seed-status resolved">进度已解锁 · {{ group.count }} 项</span>
            <svg class="seed-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5" /></svg>
          </button>
          <div v-else class="seed-stage">
            <img
              v-if="stageIcon(group.stage)"
              :src="stageIcon(group.stage)"
              alt=""
            />
            <strong>{{ group.stage }}前</strong>
            <span class="seed-status" :class="group.swap ? 'swap' : 'skip'">
              <svg v-if="group.swap" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2 5h12l-3-3M14 11H2l3 3" />
              </svg>
              <svg v-else viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 3v10m6-10v10" stroke-width="3" />
              </svg>
              {{ group.swap ? "转换" : "暂停" }} {{ group.count }} 项
            </span>
          </div>
          <div
            v-for="[reason, entries] in !group.resolved || openStage === group.key ? group.reasons : []"
            :key="reason"
            class="seed-set"
            :class="{
              'seed-bundle': entries.length > 1 && !group.swap,
              'seed-folded': entries.some(row => row.members),
            }"
          >
            <div
              v-for="row in entries"
              :key="row.id"
              class="seed-row"
              :class="{ 'seed-convert': group.swap, 'seed-family': row.members }"
            >
              <template v-if="row.members">
                <button
                  type="button"
                  class="seed-family-toggle"
                  :aria-expanded="openGroup === bundleKey(group, row)"
                  @click="toggleGroup(bundleKey(group, row))"
                >
                  <span class="seed-image">
                    <img :src="sprite(row.icon)" alt="" @error="$event.target.hidden = true" />
                  </span>
                  <span class="seed-name">{{ row.name }}</span>
                  <span class="seed-amount">
                    {{ row.members.length }}<template v-if="row.members.length < row.total"> / {{ row.total }}</template> 项
                  </span>
                  <svg class="seed-arrow" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="m3 6 5 5 5-5" />
                  </svg>
                </button>
                <div v-if="openGroup === bundleKey(group, row)" class="seed-members">
                  <div v-for="member in row.members" :key="member.id" class="seed-object">
                    <img :src="sprite(member.id)" alt="" @error="$event.target.hidden = true" />
                    <span>{{ name(member.id) || "#" + member.id }}<small v-if="name(member.id)">#{{ member.id }}</small></span>
                  </div>
                </div>
              </template>
              <template
                v-else
                v-for="id of group.swap ? [row.id, row.target] : [row.id]"
                :key="id"
              >
                <svg
                  v-if="id !== row.id"
                  class="seed-direction"
                  viewBox="0 0 24 24"
                  aria-label="改查"
                >
                  <path d="M3 12h17m-7-7 7 7-7 7" />
                </svg>
                <div class="seed-object" :class="{ target: id === row.target }">
                  <span class="seed-image"
                    ><img
                      v-if="sprite(id)"
                      :src="sprite(id)"
                      alt=""
                      @error="$event.target.hidden = true"
                  /></span>
                  <div>
                    <div v-if="group.swap" class="seed-caption">
                      {{ id === row.id ? "原检测" : "实际检测" }}
                    </div>
                    <span class="seed-name">{{ name(id) || "#" + id }}</span
                    ><small v-if="name(id)">#{{ id }}</small>
                  </div>
                </div>
              </template>
              <div
                v-if="!group.resolved && !group.swap && entries.length === 1 && !row.members"
                class="seed-reason"
              >
                {{ reason }}
              </div>
            </div>
            <div
              v-if="group.resolved || group.swap || entries.length > 1 || entries[0]?.members"
              class="seed-reason shared"
            >
              {{ reason }}
            </div>
          </div>
        </div>
      </div>
      <div class="seed-note">
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8" />
          <path d="M10 9v5m0-8v.3" />
        </svg>
        {{
          !report.enabled
            ? "检测已关闭，当前没有生效的调整"
            : unlocked.length
              ? "进度解锁后，原限制已失效。顶部数字仅统计当前暂停或转换的目标。"
            : rows.length
              ? "仅影响当前世界的检测，已保存的方案保持不变。"
              : "当前进度下没有需要调整的规则"
        }}
      </div>
    </section>
  </div>
</template>

<style scoped>
.seed-list {
  --seed-line: var(--border, var(--line, #8794ad44));
  --seed-paper: var(--surface, var(--paper, var(--bg-card)));
  --seed-raised: var(--surface-raised, var(--soft, var(--bg-primary)));
  --seed-muted: var(--muted, var(--gray, var(--text-secondary)));
  --seed-green: #08755d;
  --seed-amber: #99550a;
  --seed-violet: #5951c7;
  flex: none;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
:root:not([data-theme="light"]) .seed-list {
  --seed-green: #66d8af;
  --seed-amber: #f5bd75;
  --seed-violet: #b4aeff;
}
.seed-list svg {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.seed-list button.seed-summary,
.seed-list button.seed-close {
  display: inline-flex;
  vertical-align: middle;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 9px;
  min-height: 0;
  height: 32px;
  border-radius: 9px;
  border: 1px solid var(--seed-line);
  background: var(--seed-paper);
  color: var(--text, var(--ink, var(--text-primary)));
  cursor: pointer;
  font: inherit;
  font-weight: 500;
  white-space: nowrap;
}
.seed-list .seed-summary:hover,
.seed-list .seed-summary[aria-expanded="true"] {
  background: color-mix(in srgb, var(--seed-green) 7%, var(--seed-paper));
  border-color: color-mix(in srgb, var(--seed-green) 40%, var(--seed-line));
}
.seed-list .seed-sprout {
  color: var(--seed-green);
}
.seed-list button:focus-visible,
.seed-changes:focus-visible {
  outline: 2px solid var(--seed-violet);
  outline-offset: -2px;
}
.seed-list .seed-number {
  font-weight: 600;
  color: var(--seed-green);
  font-size: 12px;
  min-width: 19px;
  padding: 0 5px;
  border-radius: 6px;
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.seed-list .seed-arrow {
  width: 13px;
  transition: transform 0.16s;
  color: var(--seed-muted);
}
[aria-expanded="true"] .seed-arrow {
  transform: rotate(180deg);
}
.seed-body {
  position: fixed;
  z-index: 100;
  inset: auto;
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  overflow: auto;
  overscroll-behavior: contain;
  color: var(--text, var(--ink, var(--text-primary)));
  border: 1px solid var(--seed-line);
  border-radius: 16px;
  background: var(--seed-paper);
  box-shadow:
    0 16px 48px #06081642,
    0 3px 10px #06081616;
  outline: none;
  text-align: left;
  font: inherit;
}
.seed-head {
  padding: 15px 18px 13px;
  background: linear-gradient(
    115deg,
    color-mix(in srgb, var(--seed-green) 8%, transparent),
    transparent 80%
  );
  border-bottom: 1px solid var(--seed-line);
}
.seed-heading,
.seed-stage,
.seed-object,
.seed-status,
.seed-note,
.seed-live {
  display: flex;
  align-items: center;
  gap: 8px;
}
.seed-heading strong {
  font-size: 16px;
}
.seed-live {
  font-size: 12px;
  color: var(--seed-green);
  gap: 5px;
  margin-left: 3px;
}
.seed-live:before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 100%;
  background: currentColor;
}
.seed-list button.seed-close {
  margin-left: auto;
  width: 26px;
  height: 26px;
  padding: 0;
  color: var(--seed-muted);
  background: transparent;
  border: 0;
}
.seed-list button.seed-close:hover {
  background: var(--seed-raised);
}
.seed-traits,
.seed-caption,
.seed-reason,
.seed-note,
.seed-demo,
.seed-object small {
  color: var(--seed-muted);
  font-size: 12px;
}
.seed-traits {
  margin-top: 3px;
}
.seed-changes {
  padding: 0 18px;
  max-height: min(52dvh, 470px);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--seed-muted) 48%, transparent)
    transparent;
}
.seed-group {
  padding: 14px 0;
}
.seed-group + .seed-group {
  border-top: 1px solid var(--seed-line);
}
.seed-stage {
  margin-bottom: 9px;
}
.seed-stage strong {
  font-size: 14px;
  font-weight: 600;
}
.seed-stage img {
  width: 25px;
  height: 25px;
  object-fit: contain;
}
.seed-status {
  margin-left: auto;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  border-radius: 6px;
  padding: 2px 8px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  white-space: nowrap;
}
.seed-status svg {
  width: 13px;
  height: 13px;
}
.swap,
.target .seed-caption,
.seed-direction {
  color: var(--seed-violet);
}
.skip {
  color: var(--seed-amber);
}
.resolved {
  color: var(--seed-green);
}
.seed-group.seed-resolved {
  padding: 5px 0;
}
.seed-list button.seed-resolved-toggle {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 8px;
  height: auto;
  padding: 6px 2px;
  text-align: left;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
}
.seed-list .seed-resolved-toggle:hover {
  background: var(--seed-raised);
}
.seed-resolved-toggle img {
  width: 25px;
  height: 25px;
  object-fit: contain;
}
.seed-unlocked-label {
  display: grid;
  white-space: normal;
  overflow-wrap: anywhere;
  min-width: 0;
}
.seed-unlocked-label > span {
  font-size: 12px;
  color: var(--seed-muted);
}
.seed-resolved .seed-status {
  font-weight: 500;
}
.seed-resolved .seed-row:not(.seed-family) {
  padding: 2px 0;
}
.seed-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  padding: 4px 0;
}
.seed-reason {
  text-align: right;
}
.seed-reason.shared {
  margin-top: 5px;
  text-align: left;
}
.seed-set + .seed-set {
  margin-top: 4px;
}
.seed-bundle {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 12px;
  padding: 6px 10px 9px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--seed-raised) 60%, transparent);
}
.seed-bundle .seed-row {
  grid-template-columns: 1fr;
}
.seed-bundle .shared {
  grid-column: 1/-1;
  margin: 3px 0 0;
}
.seed-bundle .seed-image {
  background: var(--seed-paper);
}
.seed-folded {
  display: block;
  padding: 6px 10px 9px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--seed-raised) 60%, transparent);
}
.seed-row.seed-family {
  display: block;
  padding: 1px 0;
}
.seed-list button.seed-family-toggle {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 38px;
  height: auto;
  padding: 4px 6px 4px 0;
  gap: 8px;
  text-align: left;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 7px;
  cursor: pointer;
  font: inherit;
}
.seed-list .seed-family-toggle:hover,
.seed-list .seed-family-toggle[aria-expanded="true"] {
  background: color-mix(in srgb, var(--seed-violet) 9%, transparent);
}
.seed-family-toggle .seed-name {
  flex: 1;
  min-width: 0;
  white-space: normal;
}
.seed-amount {
  color: var(--seed-muted);
  font-size: 12px;
  white-space: nowrap;
}
.seed-members {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap: 6px 12px;
  padding: 10px;
  margin: 3px 0;
  border-radius: 8px;
  background: var(--seed-paper);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.seed-members img {
  width: 21px;
  height: 21px;
  object-fit: contain;
  image-rendering: pixelated;
}
.seed-row.seed-convert {
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  padding: 0;
}
.seed-convert .seed-object {
  background: var(--seed-raised);
  padding: 9px 11px;
  border-radius: 10px;
  gap: 10px;
}
.seed-convert .target {
  background: color-mix(in srgb, var(--seed-violet) 12%, var(--seed-paper));
  box-shadow: inset 0 0 0 1px
    color-mix(in srgb, var(--seed-violet) 22%, transparent);
}
.seed-list .seed-direction {
  width: 19px;
  height: 19px;
}
.seed-caption {
  font-size: 11px;
  line-height: 1.6;
}
.seed-image {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  background: var(--seed-raised);
  border-radius: 7px;
}
.seed-image img {
  width: 23px;
  height: 23px;
  object-fit: contain;
  image-rendering: pixelated;
}
.seed-convert .seed-image {
  background: none;
}
.seed-convert img {
  width: 30px;
  height: 30px;
}
.seed-name {
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.seed-object small {
  font-size: 11px;
  margin-left: 6px;
  white-space: nowrap;
}
.seed-note {
  padding: 11px 18px;
  border-top: 1px solid var(--seed-line);
  font-size: 12px;
}
@container plan-area (max-width:775px) {
  .seed-list button.seed-summary {
    gap: 4px;
    padding: 0 6px;
  }
  .seed-list .seed-arrow {
    display: none;
  }
}
@container plan-area (max-width:510px) {
  .seed-label {
    display: none;
  }
}
@media (max-width: 410px) {
  .seed-bundle {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 520px) {
  .seed-head {
    padding: 12px;
  }
  .seed-changes {
    padding: 0 12px;
  }
  .seed-row {
    gap: 4px;
    grid-template-columns: 1fr;
  }
  .seed-reason {
    text-align: left;
  }
  .seed-row:not(.seed-convert) .seed-reason {
    padding-left: 38px;
  }
  .seed-convert .seed-object {
    padding: 8px 6px;
    gap: 5px;
  }
  .seed-convert .seed-image,
  .seed-convert img {
    width: 22px;
    height: 22px;
  }
  .seed-convert .seed-object small {
    display: block;
    margin-left: 0;
  }
  .seed-note {
    padding: 10px 12px;
  }
}
</style>
