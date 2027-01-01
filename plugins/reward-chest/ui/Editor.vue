<script setup>
import { ref, computed, nextTick, onMounted } from "vue";
import { invalidStack, moveItem, setItem } from "./slots.js";
import ItemPicker from "./ItemPicker.vue";
import ChestGrid from "./ChestGrid.vue";
import { icon, prefixes } from "./items.js";
const props = defineProps({
  dictionary: Object,
  row: Object,
  initialSlot: Number,
  disabled: Boolean,
});
const items = defineModel({ required: true });
const picking = ref(false),
  recent = ref([]);
const start = props.initialSlot;
const selected = ref(start);
const current = computed(() =>
  items.value.find((i) => i.slot === selected.value),
);
onMounted(() => {
  if (!current.value && items.value.length < 40) picking.value = true;
});
const moving = ref(false);
const count = ref(null);
const invalid = computed(() => items.value.find(invalidStack));
function select(slot, activate = false) {
  if (moving.value && current.value) {
    items.value = moveItem(items.value, selected.value, slot);
  } else if (
    activate &&
    !items.value.some((i) => i.slot === slot) &&
    items.value.length < 40
  ) {
    picking.value = true;
  }
  moving.value = false;
  selected.value = slot;
}
function remove() {
  items.value = setItem(items.value, selected.value);
}
function reset() {
  items.value = props.row.items.map((i) => ({ ...i }));
  moving.value = false;
  select(start);
}
function choose(id) {
  picking.value = false;
  if (props.disabled || (!current.value && items.value.length >= 40)) return;
  items.value = setItem(items.value, selected.value, id);
  recent.value = [id, ...recent.value.filter((n) => n !== id)].slice(0, 40);
  nextTick(() => count.value?.select());
}
</script>
<template>
  <ItemPicker
    v-if="picking"
    :dictionary="dictionary"
    :items="items"
    :current="current"
    :slot="selected"
    :recent="recent"
    @close="picking = false"
    @choose="choose"
  />
  <fieldset :disabled="disabled">
    <div class="bar">
      <div>
        <strong>X {{ row.x }}　Y {{ row.y }}</strong
        ><span> · 已用 {{ items.length }} / {{ row.capacity }} 格</span>
      </div>
      <button type="button" @click="reset">还原本次修改</button>
    </div>
    <ChestGrid
      :items="items"
      :dictionary="dictionary"
      :capacity="row.capacity"
      :selected="selected"
      :moving="moving"
      @select="select"
    />
    <div class="edit">
      <div class="bar">
        <div class="name">
          <span class="number">第 {{ selected + 1 }} 格</span>
          <template v-if="current">
            <img :src="icon(current.id)" alt="" />
            <strong
              >{{ dictionary.dict?.[current.id]?.chinese || "物品" }}
              <small>#{{ current.id }}</small></strong
            >
          </template>
          <strong v-else>空格</strong>
        </div>
        <div class="actions">
          <button
            v-if="!moving && (current || items.length < 40)"
            type="button"
            class="pick"
            @click="picking = true"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M2 2h6v6H2zM12 2h6v6h-6zM2 12h6v6H2zM15 12v6m-3-3h6" />
            </svg>
            {{ current ? "更换物品" : "选择物品" }}
          </button>
          <button v-if="current" type="button" @click="moving = !moving">
            {{ moving ? "取消移动" : "移动" }}
          </button>
          <button
            type="button"
            class="remove"
            v-if="current && !moving"
            @click="remove"
          >
            移除
          </button>
        </div>
      </div>
      <p v-if="moving" role="status">
        请选择目标格。选择已有物品的格子会互换位置。
      </p>
      <template v-else>
        <div v-if="current" class="fields">
          <label
            >数量<input
              ref="count"
              type="number"
              v-model.number="current.stack"
              min="1"
              max="32767"
              step="1"
              required
              @keydown.enter.prevent
          /></label>
          <label
            >前缀<select v-model="current.prefix">
              <option v-for="(name, id) in prefixes" :key="id" :value="id">
                {{ name }} {{ id ? "#" + id : "" }}
              </option>
              <option v-if="!prefixes[current.prefix]" :value="current.prefix">
                #{{ current.prefix }}
              </option>
            </select></label
          >
        </div>
        <p v-else-if="items.length >= 40">每箱最多可设置 40 组奖励。</p>
      </template>
    </div>
    <p class="warn" v-if="invalid">
      请检查第 {{ invalid.slot + 1 }} 格的数量，需为 1～32767 的整数。
    </p>
    <p class="warn" v-else-if="!items.length || items.length > 40">
      请设置 1～40 组奖励。
    </p>
    <p v-else-if="row.legacy" class="warn">
      旧版格位由原箱推算，请核对后保存。
    </p>
    <p v-else>
      选择空格添加物品。保存只更新奖励副本，原箱和领取记录保留，箱体额外附送。
    </p>
  </fieldset>
</template>
<style scoped>
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
  container-type: inline-size;
}
.bar,
.actions,
.name,
.fields,
.fields label {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.bar {
  justify-content: space-between;
  flex-wrap: wrap;
}
fieldset > .bar {
  margin-bottom: 15px;
}
.bar button {
  padding: 6px 10px;
  font-size: 12px;
}
.bar span,
small,
p {
  color: var(--muted);
  font-size: 13px;
}
p {
  margin: 12px 0 0;
  line-height: 1.6;
}
.warn {
  color: var(--warn);
}
.edit {
  margin-top: 16px;
  padding: 16px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--primary) 4%, var(--input));
  border: 1px solid var(--border);
}
.bar .number {
  color: var(--accent);
  font-weight: 600;
  white-space: nowrap;
}
.name {
  overflow-wrap: anywhere;
}
small {
  font-weight: 400;
}
img {
  width: 28px;
  height: 28px;
  object-fit: contain;
  image-rendering: pixelated;
}
.actions .remove {
  color: var(--danger);
}
.fields {
  margin-top: 14px;
  gap: 16px;
}
.fields label {
  flex: 1;
  margin: 0;
  white-space: nowrap;
}
.fields input,
.fields select {
  width: 100%;
  min-width: 0;
  color: var(--text);
  font-size: 13px;
  background: var(--surface-solid);
}
.actions .pick {
  color: var(--accent);
  background: color-mix(in srgb, var(--primary) 12%, var(--input));
  border-color: color-mix(in srgb, var(--accent) 36%, var(--border));
  display: flex;
  align-items: center;
  gap: 5px;
}
.pick svg {
  width: 15px;
  height: 15px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.6;
  stroke-linejoin: round;
  stroke-linecap: round;
}
@container (max-width:470px) {
  .edit {
    padding: 10px;
  }
  .fields {
    gap: 8px;
    display: grid;
    grid-template-columns: 2fr 3fr;
  }
  .fields label {
    display: grid;
    gap: 4px;
  }
  .fields input,
  .fields select {
    padding: 7px;
  }
  .name,
  .actions {
    gap: 6px;
  }
  .bar {
    gap: 6px;
  }
  .bar button {
    padding: 5px 7px;
  }
  .bar span,
  .bar strong,
  p {
    font-size: 12px;
  }
}
@media (max-width: 500px) {
  fieldset {
    margin-inline: -12px;
  }
}
</style>
