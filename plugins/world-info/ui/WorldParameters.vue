<script setup>
import { computed } from "vue";
import {
  categories,
  parameterGroup,
  fieldLabel,
  hints,
  overviewLinks,
} from "./model.js";
import { icon } from "./symbols.js";
import WorldIcon from "./WorldIcon.vue";
import WorldField from "./WorldField.vue";
import PanelScene from "./PanelScene.vue";
const props = defineProps({
  snapshot: Object,
  draft: Object,
  pending: Object,
  errors: Object,
  saving: Boolean,
});
const category = defineModel("category", { type: String });
const emit = defineEmits(["edit", "locate"]);
const query = defineModel("query", { type: String, default: "" });
const shortcuts = computed(() => overviewLinks(props.snapshot, term.value));
const term = computed(() => query.value.trim().toLowerCase());
const groups = computed(() =>
  categories
    .map(([id, title, description, item]) => {
      const keys = Object.keys(props.snapshot.meta).filter(
        (key) => parameterGroup(key, props.snapshot.meta[key]) === id,
      );
      return { id, title, description, item, keys };
    })
    .filter((g) => g.keys.length),
);
const active = computed(
  () => groups.value.find((g) => g.id === category.value) || groups.value[0],
);
const visible = computed(() =>
  term.value
    ? groups.value
        .map((g) => ({
          ...g,
          keys: g.keys.filter((k) => {
            const m = props.snapshot.meta[k];
            return [
              k,
              m.label,
              fieldLabel(k, m),
              hints[k],
              g.title,
              ...Object.values(m.options || {}),
            ]
              .join(" ")
              .toLowerCase()
              .includes(term.value);
          }),
        }))
        .filter((g) => g.keys.length)
    : active.value
      ? [active.value]
      : [],
);
function count(group) {
  return group.keys.filter((k) => Object.hasOwn(props.pending, k)).length;
}
</script>
<template>
  <div class="workbench">
    <PanelScene
      v-model="query"
      title="世界参数"
      label="搜索世界参数"
      placeholder="搜索参数、Boss、事件或种子代码…"
    />
    <div class="parameter-body">
      <nav class="categories" aria-label="参数分类">
        <button
          v-for="g in groups"
          :key="g.id"
          :aria-pressed="!term && active.id === g.id"
          @click="
            category = g.id;
            query = '';
          "
        >
          <img :src="icon(g.item)" alt="" /><strong>{{ g.title }}</strong>
          <span :class="{ modified: count(g) }">{{
            count(g) ? "+" + count(g) : g.keys.length
          }}</span>
        </button>
      </nav>
      <div
        :key="term || active?.id"
        class="editor-scroll"
        role="region"
        aria-label="参数编辑区"
        tabindex="0"
      >
        <section v-if="shortcuts.length" class="shortcuts">
          <header>
            <h2>世界总览</h2>
            <span>点击跳转到对应设置</span>
          </header>
          <div class="shortcut-list">
            <button
              v-for="link of shortcuts"
              :key="link.npc ?? link.key"
              @click="emit('locate', link.key, link.npc)"
            >
              <img v-if="link.art" :src="link.art" alt="" />{{ link.title
              }}<WorldIcon name="right" />
            </button>
          </div>
        </section>
        <section
          v-for="group in visible"
          :key="group.id"
          :aria-label="group.title"
        >
          <header>
            <h2>{{ group.title }}</h2>
            <span>{{ group.description }}</span>
          </header>
          <div class="fields" :class="{ wide: group.id === 'basic' }">
            <WorldField
              v-for="key in group.keys"
              :key="key"
              :field-key="key"
              :model-value="draft[key]"
              :meta="snapshot.meta[key]"
              :changed="Object.hasOwn(pending, key)"
              :error="errors[key]"
              :disabled="saving"
              @update:model-value="emit('edit', key, $event)"
            />
          </div>
        </section>
        <p v-if="!visible.length && !shortcuts.length">
          没有匹配的设置，试试其他名称或字段键。
        </p>
      </div>
    </div>
  </div>
</template>
<style scoped>
.workbench {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: var(--space);
  --space: clamp(13px, 1.5cqw, 20px);
}
.parameter-body {
  display: grid;
  grid-template-columns: clamp(190px, 19cqw, 238px) minmax(0, 1fr);
  gap: var(--space);
  min-height: 0;
  flex: 1;
  grid-template-rows: minmax(0, 1fr);
}
.categories,
.editor-scroll {
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: var(--space);
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}
.categories {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.categories button {
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  padding: 13px 10px;
  border-radius: 10px;
  flex-shrink: 0;
}
.categories strong {
  font-size: 14px;
  font-weight: 550;
}
.categories img {
  width: 27px;
  height: 27px;
  object-fit: contain;
  image-rendering: pixelated;
}
.categories span {
  margin-left: auto;
  font-size: 12px;
  color: var(--subtle);
}
.categories .modified {
  color: var(--warn);
}
.categories button[aria-pressed="true"] {
  color: var(--accent);
  background: color-mix(in srgb, var(--primary) 14%, var(--input));
  border-color: color-mix(in srgb, var(--primary) 32%, var(--border));
}
.editor-scroll {
  container-type: inline-size;
}
.editor-scroll header {
  display: flex;
  align-items: baseline;
  gap: 14px;
  margin-bottom: 16px;
}
h2 {
  font-size: 17px;
  margin: 0;
  flex: none;
}
header span,
p {
  color: var(--muted);
  font-size: 12px;
}
.fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  align-items: stretch;
}
.fields.wide {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
section + section {
  margin-top: 24px;
}
@container (max-width:780px) {
  .fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (max-width:520px) {
  .fields,
  .fields.wide {
    grid-template-columns: minmax(0, 1fr);
    gap: 9px;
  }
  .editor-scroll header {
    display: block;
    margin-bottom: 10px;
  }
}
@container world (max-width:800px) {
  .parameter-body {
    grid-template-columns: 100%;
    grid-template-rows: auto minmax(0, 1fr);
    gap: 10px;
  }
  .categories {
    flex-direction: row;
    padding: 0;
    border: none;
    gap: 5px;
    background: transparent;
    overflow: visible;
  }
  .categories button {
    padding: 8px 1px;
    gap: 5px;
    border-color: var(--border);
    flex: 1;
    flex-direction: column;
    justify-content: center;
    background: var(--surface-solid);
    position: relative;
  }
  .categories img {
    width: 22px;
    height: 22px;
  }
  .categories strong {
    font-size: clamp(10px, 2.95cqw, 13px);
    white-space: nowrap;
  }
  .categories span {
    display: none;
  }
  .categories span.modified {
    display: block;
    position: absolute;
    top: 0;
    right: 2px;
    font-size: 10px;
  }
}
@container world (max-width:355px) {
  .categories {
    gap: 2px;
  }
  .categories strong {
    font-size: 10px;
    letter-spacing: -0.5px;
  }
}
@media (max-height: 600px) {
  .workbench {
    overflow: auto;
  }
  .parameter-body {
    min-height: 340px;
  }
}
.shortcut-list {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.shortcut-list button {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--input));
  padding: 6px 10px;
  min-height: 36px;
}
.shortcut-list button:hover {
  border-color: var(--accent);
}
.shortcut-list img {
  width: 24px;
  height: 24px;
  object-fit: contain;
  image-rendering: pixelated;
}
.shortcut-list svg {
  width: 14px;
}
</style>
