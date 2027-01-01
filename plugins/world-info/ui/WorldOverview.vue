<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import { computed, ref, watch, nextTick } from "vue";
import WorldIcon from "./WorldIcon.vue";
import WorldSummary from "./WorldSummary.vue";
import { bossKeys, eventKeys, imageOf } from "./model.js";
const props = defineProps({
  snapshot: Object,
  draft: Object,
  pending: Object,
  saving: Boolean,
});
const emit = defineEmits(["edit", "navigate"]);
const events = ref(false);
const statuses = computed(() => [
  { value: "all", label: "全部状态" },
  { value: "done", label: events.value ? "已完成" : "已击败" },
  { value: "todo", label: events.value ? "未完成" : "未击败" },
]);
const overview = ref(null);
const controls = ref(null);
async function editorFor(key, npc) {
  const root = overview.value;
  if (key === "moonPhase")
    return root.querySelector(".phases [aria-pressed=true]");
  const control = root.querySelector("#world-" + key);
  if (control && npc == null) return control;
  events.value = Object.values(eventKeys).includes(key);
  filter.value = "all";
  await nextTick();
  return root.querySelector(
    npc == null ? '[data-field="' + key + '"]' : '[data-boss="' + npc + '"]',
  );
}
const journal = ref(null);
function focusBossJournal() {
  journal.value?.scrollIntoView?.({ block: "start", inline: "nearest" });
  journal.value?.focus({ preventScroll: true });
}
defineExpose({ editorFor, focusBossJournal });
const filter = ref("all");
watch(events, () => (filter.value = "all"));
function focusControl(part) {
  const el = controls.value?.querySelector(
    part === "moon" ? ".phases [aria-pressed=true]" : "#world-rainIntensity",
  );
  el?.scrollIntoView?.({ block: "center" });
  el?.focus({ preventScroll: true });
}
function showControls() {
  controls.value?.scrollIntoView({ block: "start" });
  controls.value?.focus({ preventScroll: true });
}
const list = computed(() =>
  events.value
    ? props.snapshot.progress.Events
    : props.snapshot.progress.Bosses,
);
const keyOf = (item) =>
  events.value ? eventKeys[item.EventID] : bossKeys[item.NPCID];
const complete = (item) =>
  events.value && item.EventID === 4 ? item.Downed : !!props.draft[keyOf(item)];
const total = computed(() => list.value.filter(complete).length);
const visible = computed(() =>
  list.value.filter(
    (item) =>
      filter.value === "all" || complete(item) === (filter.value === "done"),
  ),
);
const modified = (key) => Object.hasOwn(props.pending, key);
const canEdit = (key) =>
  props.snapshot.meta[key] && !props.snapshot.meta[key].readonly;
const rain = [
  [0, "停雨"],
  [0.3, "小雨"],
  [0.6, "中雨"],
  [1, "雷暴"],
];
const toggles = [
  ["bloodMoon", "血月", "moon", "#ed7d8e"],
  ["eclipse", "日食", "sun", "#f6b553"],
  ["slimeRain", "史莱姆雨", "weather", "#78baff"],
  ["sandstorm", "沙尘暴", "wind", "#e7b478"],
];
function toggleMark(item) {
  if (events.value && item.EventID === 4) {
    const el = controls.value?.querySelector("#world-eclipse");
    el?.scrollIntoView?.({ block: "center" });
    el?.focus();
    return;
  }
  emit("edit", keyOf(item), !complete(item));
}
function describe(item) {
  const key = keyOf(item);
  const linked =
    key === "downedBoss2"
      ? "，与另一邪恶 Boss 共享标记"
      : key === "hardMode"
        ? "，同步切换困难模式"
        : "";
  if (key === "eclipse")
    return "日食，完成依据为蛾怪击杀记录，点击定位当前日食开关";
  return (
    item.Name +
    " · " +
    (events.value
      ? complete(item)
        ? "已完成"
        : "未完成"
      : (complete(item) ? "已击败" : "未击败") +
        " · 图鉴击杀 " +
        item.KillCount +
        " 次") +
    linked +
    (modified(key) ? " · 待应用" : "")
  );
}
const rainValue = computed(() => Math.round(props.draft.rainIntensity * 100));
const isPreset = (value) =>
  Math.abs(props.draft.rainIntensity - value) < 0.00001;
</script>
<template>
  <div
    ref="overview"
    class="overview"
    tabindex="0"
    role="region"
    aria-label="世界总览"
  >
    <WorldSummary
      :snapshot="snapshot"
      :draft="draft"
      :pending="pending"
      :saving="saving"
      @controls="focusControl"
      @edit="(key, value) => emit('edit', key, value)"
    />
    <div class="columns">
      <section ref="journal" class="journal" tabindex="-1" :aria-label="events ? '事件' : 'Boss 图鉴'">
        <header>
          <div class="switcher">
            <button
              v-for="[isEvent, label] of [
                [false, 'Boss 图鉴'],
                [true, '事件'],
              ]"
              :key="label"
              :aria-pressed="events === isEvent"
              @click="events = isEvent"
            >
              {{ label }}
            </button>
          </div>
          <button class="link shortcut" @click="showControls">
            环境控制<WorldIcon name="right" />
          </button>
          <UiSelect
            v-model="filter"
            label="筛选完成状态"
            class="filter"
            :options="statuses"
          />
        </header>
        <div class="completion">
          <span
            >{{ events ? "已完成" : "已击败" }} <b>{{ total }}</b> /
            {{ list.length }}</span
          >
          <div class="meter" aria-hidden="true">
            <i
              v-for="(_, i) of list"
              :key="i"
              :class="{ filled: i < total }"
            ></i>
          </div>
          <strong
            >{{
              list.length ? Math.round((total / list.length) * 100) : 0
            }}%</strong
          >
        </div>
        <div class="gallery">
          <button
            v-for="item of visible"
            :key="item.Name"
            class="portrait"
            :data-field="keyOf(item)"
            :data-boss="item.NPCID"
            :class="{ done: complete(item), pending: modified(keyOf(item)) }"
            :disabled="saving || !canEdit(keyOf(item))"
            :aria-pressed="complete(item)"
            :title="describe(item)"
            :aria-label="describe(item)"
            @click="toggleMark(item)"
          >
            <span class="stamp"
              ><WorldIcon v-if="complete(item)" name="check"
            /></span>
            <span class="art"
              ><img
                v-if="imageOf(item, events)"
                :src="imageOf(item, events)"
                alt=""
                :class="{ worm: [13, 134].includes(item.NPCID) }"
              /><span v-else>{{ item.Name.slice(0, 1) }}</span></span
            >
            <span class="name">{{ item.Name }}</span>
            <small v-if="!events" class="kills"
              >击杀 {{ item.KillCount ?? 0 }} 次</small
            >
            <small v-else-if="item.EventID === 4" class="kills"
              >依蛾怪记录</small
            >
            <small v-else class="kills">{{
              complete(item) ? "已完成" : "未完成"
            }}</small>
          </button>
          <p v-if="!visible.length" class="no-match">没有符合该状态的记录</p>
        </div>
        <p class="tip" role="status">
          <template v-if="events"
            >日食进度取决于蛾怪击杀记录，当前日食开关在环境控制中。</template
          >
          <template v-else-if="modified('downedBoss2')"
            >世界吞噬者和克苏鲁之脑共享击败标记，已同步调整。</template
          >
          <template v-else-if="modified('hardMode')"
            >血肉墙与困难模式同步。开启会转换地形，关闭不会还原地形。</template
          >
          <template v-else
            >点击头像切换击败标记，再点撤销。图鉴记录
            {{
              snapshot.progress.KilledCount ??
              list.filter((item) => item.KillCount > 0).length
            }}
            / {{ list.length }}，不随标记修改。</template
          >
        </p>
      </section>
      <section
        ref="controls"
        class="controls"
        tabindex="-1"
        aria-label="环境控制"
      >
        <header>
          <h2>环境控制</h2>
          <button class="link" @click="emit('navigate', 'environment')">
            更多设置<WorldIcon name="right" />
          </button>
        </header>
        <div v-if="canEdit('rainIntensity')" class="weather">
          <div class="caption">
            <strong :class="{ changed: modified('rainIntensity') }"
              >雨量</strong
            >
            <div class="precision">
              <input
                id="world-rainIntensity"
                aria-label="雨量强度"
                :aria-invalid="
                  draft.rainIntensity === '' ||
                  draft.rainIntensity < 0 ||
                  draft.rainIntensity > 1
                "
                type="number"
                min="0"
                max="1"
                step="any"
                :value="draft.rainIntensity"
                :disabled="saving"
                @input="
                  emit(
                    'edit',
                    'rainIntensity',
                    $event.target.value === ''
                      ? ''
                      : Number($event.target.value),
                  )
                "
              /><span>{{
                draft.rainIntensity === "" ? "—" : rainValue + "%"
              }}</span>
            </div>
          </div>
          <div class="presets">
            <button
              v-for="([value, label], i) of rain"
              :key="label"
              :aria-pressed="draft.rainIntensity !== '' && isPreset(value)"
              :disabled="saving"
              @click="emit('edit', 'rainIntensity', value)"
            >
              <WorldIcon v-if="!i" name="sun" />
              <svg
                v-else
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
              >
                <path
                  d="M6 15a4 4 0 0 1 0-8 6 6 0 0 1 12 1 3.5 3.5 0 0 1 0 7Z"
                />
                <path v-if="i !== 2" d="M12 18l-1 3" />
                <path v-if="i >= 2" d="M7 18l-1 3m11-3-1 3" />
              </svg>
              {{ label }}
            </button>
          </div>
        </div>
        <div v-if="canEdit('moonPhase')" class="lunar">
          <div class="caption">
            <strong :class="{ changed: modified('moonPhase') }">月相</strong
            ><span>{{ snapshot.meta.moonPhase.options[draft.moonPhase] }}</span>
          </div>
          <div class="phases">
            <button
              v-for="(label, n) of snapshot.meta.moonPhase.options"
              :key="n"
              :aria-label="label"
              :title="label + ' · 应用后从入夜开始'"
              :aria-pressed="draft.moonPhase === Number(n)"
              :disabled="saving"
              @click="emit('edit', 'moonPhase', Number(n))"
            >
              <svg viewBox="0 0 20 20">
                <circle
                  cx="10"
                  cy="10"
                  r="9"
                  fill="#41485e"
                  stroke="#9daacb"
                  stroke-width=".7"
                />
                <path
                  v-if="Number(n) !== 4"
                  fill="#ffe9b4"
                  :d="
                    [
                      'M10 1a9 9 0 1 0 .01 0',
                      'M10 1a9 9 0 0 0 0 18a4.5 9 0 0 0 0-18',
                      'M10 1a9 9 0 0 0 0 18Z',
                      'M10 1a9 9 0 0 0 0 18a4.5 9 0 0 1 0-18',
                      '',
                      'M10 1a9 9 0 0 1 0 18a4.5 9 0 0 0 0-18',
                      'M10 1a9 9 0 0 1 0 18Z',
                      'M10 1a9 9 0 0 1 0 18a4.5 9 0 0 1 0-18',
                    ][n]
                  "
                />
              </svg>
            </button>
          </div>
        </div>
        <div class="switches">
          <template v-for="[key, label, icon, color] in toggles" :key="key">
            <button
              v-if="canEdit(key)"
              role="switch"
              :id="'world-' + key"
              :aria-checked="draft[key]"
              :class="{ changed: modified(key) }"
              :disabled="saving"
              @click="emit('edit', key, !draft[key])"
            >
              <WorldIcon :name="icon" :style="{ color }" />{{ label }}<i></i>
            </button>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>
<style scoped>
.overview {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
  overscroll-behavior: contain;
  outline-offset: -2px;
  --mint: var(--ok);
  --space: clamp(14px, 1.5cqw, 19px);
}
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(306px, 29%, 385px);
  gap: var(--space);
  margin-top: var(--space);
  align-items: start;
}
.journal,
.controls {
  padding: var(--space);
  background: var(--surface-solid);
  border-radius: 16px;
  border: 1px solid var(--border);
  min-width: 0;
}
header,
.caption,
.completion,
.switcher,
.link,
.switches button,
.presets button,
.phases button {
  display: flex;
  align-items: center;
}
header,
.caption {
  justify-content: space-between;
}
button:where(:not(.ui-select)) {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
}
h2,
.switcher button {
  font-size: 17px;
  font-weight: 650;
  line-height: 28px;
  margin: 0;
}
.switcher {
  gap: 16px;
}
.switcher button {
  color: var(--subtle);
  font-size: 15px;
}
.switcher button[aria-pressed="true"] {
  color: var(--text);
  font-size: 17px;
}
.switcher button + button:before {
  content: "";
  height: 13px;
  width: 1px;
  display: inline-block;
  margin: 0 16px 0 0;
  background: var(--border);
  vertical-align: middle;
}
.link {
  gap: 3px;
  color: var(--muted);
  font-size: 12px;
}
.link svg {
  width: 14px;
}
.link:hover:not(:disabled),
.switcher button:hover:not(:disabled) {
  background: transparent;
  color: var(--accent);
}
.completion {
  font-size: 12px;
  color: var(--muted);
  gap: 14px;
  margin: 9px 0 13px;
}
.completion b {
  font-size: 16px;
  margin-left: 3px;
  color: var(--text);
}
.completion strong {
  color: var(--mint);
  font-size: 14px;
}
.meter {
  display: flex;
  flex: 1;
  gap: 4px;
}
.meter i {
  border-radius: 2px;
  background: var(--border);
  height: 6px;
  flex: 1;
}
.meter i.filled {
  background: var(--mint);
}
.gallery {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: clamp(7px, 0.85cqw, 12px);
}
.portrait {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  position: relative;
  padding: 10px 3px 7px;
  border-radius: 12px;
  background: var(--input);
  border: 1px solid var(--border-light);
  color: var(--muted);
  min-height: clamp(96px, min(8.8cqw, 11.7vh), 122px);
}
.art {
  display: grid;
  place-items: center;
  flex: 1;
  width: 100%;
}
.art img {
  display: block;
  width: clamp(43px, min(4.65cqw, 6.5vh), 65px);
  height: clamp(43px, min(4.65cqw, 6.5vh), 65px);
  max-width: 86%;
  object-fit: contain;
  image-rendering: pixelated;
  filter: drop-shadow(0 4px 4px #06092638);
}
.art .worm {
  transform: rotate(-38deg) scale(1.23);
}
.name {
  font-size: clamp(11px, 1.05cqw, 14px);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.portrait.done {
  background:
    radial-gradient(
      ellipse at 50% 40%,
      color-mix(in srgb, var(--mint) 11%, transparent),
      transparent 80%
    ),
    var(--input);
  border-color: color-mix(in srgb, var(--mint) 19%, var(--border-light));
  color: var(--text);
}
.stamp {
  position: absolute;
  top: 8px;
  right: 8px;
  border-radius: 50%;
  width: 15px;
  height: 15px;
  display: grid;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--muted) 35%, transparent);
}
.stamp svg {
  stroke-width: 3;
  width: 12px;
  height: 12px;
}
.done .stamp {
  background: var(--mint);
  color: var(--surface-solid);
  border: none;
}
.portrait.pending {
  border-color: var(--warn);
}
.portrait.pending:after,
.changed:after {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warn);
  display: inline-block;
  margin-left: 6px;
  vertical-align: middle;
}
.portrait.pending:after {
  position: absolute;
  top: 12px;
  left: 6px;
}
.portrait:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--surface-raised);
  color: var(--text);
}
.controls {
  align-self: stretch;
  display: flex;
  flex-direction: column;
}
.weather,
.lunar {
  margin-top: clamp(13px, 1.6vh, 20px);
}
.caption {
  font-size: 14px;
  margin-bottom: 10px;
}
.caption span {
  font-size: 12px;
  color: var(--muted);
}
.presets,
.phases {
  display: grid;
  gap: 7px;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.presets button,
.phases button {
  justify-content: center;
  padding: 10px 0;
  gap: 6px;
  flex-direction: column;
  font-size: 12px;
  color: var(--muted);
  background: var(--input);
  border: 1px solid var(--border);
}
.presets svg {
  width: 22px;
  height: 22px;
  color: #7bb4f7;
}
.presets button:first-child svg {
  color: #eba83b;
}
.presets button[aria-pressed="true"],
.phases button[aria-pressed="true"] {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--primary) 14%, var(--input));
  color: var(--accent);
}
.phases {
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 3px;
}
.phases button {
  border-color: transparent;
  background: transparent;
  padding: 7px 0;
}
.phases svg {
  width: min(22px, 82%);
  filter: drop-shadow(0 1px 2px #0003);
}
.switches {
  display: grid;
  margin-top: clamp(12px, 1.6vh, 19px);
  padding-top: 10px;
  border-top: 1px solid var(--border);
  flex: 1;
}
.switches button {
  position: relative;
  min-height: 36px;
  gap: 11px;
  font-size: 14px;
  font-weight: 500;
}
.switches button.changed:after {
  position: absolute;
  right: 44px;
}
.switches i {
  width: 35px;
  height: 20px;
  background: color-mix(in srgb, var(--muted) 28%, var(--surface-solid));
  border-radius: 14px;
  margin-left: auto;
  display: flex;
  align-items: center;
  padding: 3px;
}
.switches i:after {
  content: "";
  height: 14px;
  width: 14px;
  border-radius: 50%;
  background: #fff;
}
.switches [aria-checked="true"] i {
  background: var(--primary);
  justify-content: flex-end;
}
.shortcut {
  display: none;
}
@container world (max-width:920px) {
  .gallery {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .columns {
    grid-template-columns: minmax(0, 1fr) 286px;
  }
  .controls {
    align-self: start;
  }
}
@container world (max-width:755px) {
  .shortcut {
    display: flex;
    margin-left: auto;
    margin-right: 14px;
  }
  .shortcut svg {
    transform: rotate(90deg);
  }
  .controls {
    outline-offset: -2px;
  }
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .gallery {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
  .name {
    font-size: 11px;
  }
  .portrait {
    min-height: 94px;
  }
  .switches {
    grid-template-columns: 1fr 1fr;
    column-gap: 24px;
  }
}
@container world (max-width:590px) {
  .gallery {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .portrait {
    gap: 4px;
    padding: 12px 2px 8px;
    min-height: 92px;
  }
  .name {
    font-size: 12px;
  }
  .stamp {
    width: 13px;
    height: 13px;
    top: 5px;
    right: 5px;
  }
  .completion {
    gap: 8px;
    margin: 8px 0 12px;
  }
  .meter {
    gap: 2px;
  }
  .switches {
    grid-template-columns: 1fr;
  }
}
@container world (max-width:350px) {
  .shortcut {
    margin-right: 8px;
  }
  .link {
    gap: 1px;
    font-size: 11px;
  }
  .switcher button[aria-pressed="true"] {
    font-size: 14px;
  }
  .journal,
  .controls {
    padding: 11px;
  }
  .name {
    font-size: 11px;
  }
  .switcher {
    gap: 10px;
  }
  .switcher button + button:before {
    margin-right: 10px;
  }
}

.journal :deep(.filter) {
  padding: 4px 6px 4px 11px;
  min-height: 32px;
  font-size: 12px;
  color: var(--text);
  border-radius: 9px;
}
.kills {
  color: var(--subtle);
  font-size: 10px;
  line-height: 1.2;
}
.portrait:active:not(:disabled) {
  transform: scale(0.97);
}
.no-match {
  grid-column: 1/-1;
  text-align: center;
  padding: 26px;
}
.tip,
.no-match {
  font-size: 12px;
  color: var(--muted);
  margin: 12px 0 0;
  line-height: 1.6;
}
.precision {
  display: flex;
  gap: 6px;
  align-items: center;
}
.precision input {
  width: 76px;
  font: 12px var(--mono);
  padding: 3px 7px;
  min-height: 28px;
  text-align: right;
}
.precision span {
  min-width: 34px;
  text-align: right;
}
@container world (max-width:360px) {
  .journal :deep(.filter) {
    padding: 3px 4px 3px 6px;
    gap: 3px;
    font-size: 11px;
  }
  .shortcut {
    margin-right: 2px;
  }
  .shortcut svg {
    display: none;
  }
  .switcher button + button:before {
    margin-right: 4px;
  }
  .switcher {
    gap: 4px;
  }
}
@container world (min-width:921px) {
  .art img {
    width: clamp(39px, 5.4vh, 60px);
    height: clamp(39px, 5.4vh, 60px);
  }
  .portrait {
    padding: 8px 3px 6px;
    min-height: 90px;
    gap: 2px;
  }
  .tip {
    margin-top: 8px;
  }
  .completion {
    margin: 6px 0 9px;
  }
  .switches button {
    min-height: 34px;
  }
  .controls,
  .journal {
    padding-block: 15px;
  }
}
.precision input[aria-invalid="true"] {
  border-color: var(--danger);
  color: var(--danger);
}
</style>
