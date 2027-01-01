<script setup>
import { computed, ref, watch, nextTick, onUnmounted } from "vue";
import ExplorerIcon from "./ExplorerIcon.vue";
import {
  jsonType,
  pointer,
  readPath,
  emptyValue,
  numberInput,
} from "./json-document.js";
import { objectHints, secretField } from "./config-hints.js";
const props = defineProps({
  value: {},
  path: { type: Array, default: () => [] },
  label: { type: String, default: "配置" },
  original: {},
  hint: { type: Object, default: () => ({}) },
  pending: { type: Object, default: () => ({}) },
  disabled: Boolean,
  query: { type: String, default: "" },
  depth: { type: Number, default: 0 },
  root: Boolean,
  parentArray: Boolean,
  index: Number,
  length: Number,
});
const emit = defineEmits(["change", "number"]);
const expanded = ref(props.depth < 2 || props.root),
  revealed = ref(false),
  adding = ref(false),
  newName = ref(""),
  newType = ref("string"),
  addError = ref(""),
  limit = ref(40),
  actions = ref(null);
const menu = ref(null),
  menuPosition = ref({});
const multiline = ref(false),
  stringNewline = ref("\n");
watch(
  () => props.value,
  (value) => {
    if (typeof value !== "string") return;
    const newline = value.match(/\r\n|\r|\n/)?.[0];
    if (newline) {
      multiline.value = true;
      stringNewline.value = newline;
    }
  },
  { immediate: true },
);
function changeMultiline(value) {
  change(value.replace(/\r\n|\r/g, "\n").replaceAll("\n", stringNewline.value));
}
function closeActions() {
  actions.value?.removeAttribute("open");
  stopListening();
}
function outside(event) {
  if (!actions.value?.contains(event.target)) closeActions();
}
function escapeActions(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeActions();
    actions.value?.querySelector("summary")?.focus();
  }
}
function scrollActions(event) {
  if (!menu.value?.contains(event.target)) closeActions();
}
function stopListening() {
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("keydown", escapeActions, true);
  document.removeEventListener("scroll", scrollActions, true);
  window.removeEventListener("resize", closeActions);
}
async function positionActions() {
  stopListening();
  if (!actions.value?.open) return;
  await nextTick();
  if (!actions.value?.open || !menu.value) return;
  const anchor = actions.value.getBoundingClientRect(),
    box = menu.value.getBoundingClientRect();
  menuPosition.value = {
    left:
      Math.max(
        8,
        Math.min(anchor.right - box.width, window.innerWidth - box.width - 8),
      ) + "px",
    top:
      Math.max(
        8,
        Math.min(anchor.bottom + 4, window.innerHeight - box.height - 8),
      ) + "px",
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", escapeActions, true);
  document.addEventListener("scroll", scrollActions, true);
  window.addEventListener("resize", closeActions);
}
onUnmounted(stopListening);
const type = computed(() => jsonType(props.value)),
  complex = computed(() => ["object", "array"].includes(type.value)),
  id = computed(() => pointer(props.path));
const secret = computed(
  () => props.hint.secret || secretField(props.path.at(-1) || ""),
);
const title = computed(() =>
  props.path.length
    ? props.path
        .map((key, index) =>
          typeof key === "number" ? `[${key}]` : (index ? "." : "") + key,
        )
        .join("")
    : "配置值",
);
const hints = computed(() => props.hint.properties || objectHints(props.value));
function fieldHint(key) {
  return Object.hasOwn(hints.value, key) ? hints.value[key] : {};
}
function matchesEntry(value, key, hint, query) {
  if (
    !query ||
    String(key).toLowerCase().includes(query) ||
    String(hint.description || "")
      .toLowerCase()
      .includes(query)
  )
    return true;
  if (value === null || typeof value !== "object") return false;
  const properties = hint.properties || objectHints(value);
  return Object.entries(value).some(([child, item]) =>
    matchesEntry(
      item,
      child,
      Array.isArray(value)
        ? hint.items || {}
        : Object.hasOwn(properties, child)
          ? properties[child]
          : {},
      query,
    ),
  );
}
const childQuery = computed(() =>
  props.query && matchesEntry(null, props.label, props.hint, props.query)
    ? ""
    : props.query,
);
const entries = computed(() =>
  complex.value
    ? Object.entries(props.value)
        .map(([key, value]) => ({
          key: type.value === "array" ? Number(key) : key,
          value,
        }))
        .filter((entry) =>
          matchesEntry(
            entry.value,
            entry.key,
            type.value === "array"
              ? props.hint.items || {}
              : fieldHint(entry.key),
            childQuery.value,
          ),
        )
    : [],
);
const shown = computed(() => entries.value.slice(0, limit.value));
const initial = computed(() => readPath(props.original, props.path));
const numeric = computed(
  () => props.pending[id.value]?.text ?? String(props.value),
);
const issue = computed(() => props.pending[id.value]?.error);
const types = [
  { value: "string", label: "文本" },
  { value: "number", label: "数字" },
  { value: "boolean", label: "开关" },
  { value: "object", label: "对象" },
  { value: "array", label: "数组" },
  { value: "null", label: "空值" },
];
function change(value) {
  emit("change", { kind: "set", path: props.path, value });
}
function command(kind, extra = {}) {
  emit("change", { kind, path: props.path, ...extra });
  actions.value?.removeAttribute("open");
}
function reset() {
  if (initial.value.exists) change(initial.value.value);
  else if (Object.hasOwn(props.hint, "default")) change(props.hint.default);
  actions.value?.removeAttribute("open");
}
function setType(event) {
  const target = event.target.value;
  if (target === type.value) return;
  if (
    complex.value &&
    Object.keys(props.value).length &&
    !confirm("修改类型会替换此项及其内部内容，仍要继续？")
  ) {
    event.target.value = type.value;
    return;
  }
  change(emptyValue(target));
  actions.value?.removeAttribute("open");
}
function number(text) {
  emit("number", { path: props.path, text, hint: props.hint });
}
function step(delta) {
  const current = numberInput(numeric.value, props.hint);
  if (current.error) return;
  const step = props.hint.step || 1;
  const places = (value) => {
    const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
    return Math.max(
      0,
      (mantissa.split(".")[1]?.length || 0) - Number(exponent),
    );
  };
  number(
    String(
      Number(
        (current.value + delta * step).toFixed(
          Math.min(100, Math.max(places(current.value), places(step))),
        ),
      ),
    ),
  );
}
function beginAdd() {
  expanded.value = true;
  adding.value = true;
  newName.value = "";
  addError.value = "";
  newType.value =
    props.hint.items?.type ||
    (type.value === "array" && props.value.length
      ? jsonType(props.value[0])
      : "string");
}
function add() {
  const key = type.value === "array" ? props.value.length : newName.value;
  if (type.value === "object" && !newName.value) {
    addError.value = "请输入字段名";
    return;
  }
  if (Object.hasOwn(props.value, key)) {
    addError.value = "已存在同名字段";
    return;
  }
  emit("change", {
    kind: "add",
    path: [...props.path, key],
    value: emptyValue(
      newType.value,
      undefined,
      type.value === "array" ? props.hint.items : {},
    ),
  });
  adding.value = false;
  limit.value =
    type.value === "array" ? props.value.length + 1 : entries.value.length + 1;
}
</script>
<template>
  <section
    class="json-node"
    :class="{ 'json-root': root, 'json-complex': complex }"
    :data-json-path="id"
  >
    <div v-if="!root || !complex" class="json-field-row">
      <div class="json-field-label">
        <button
          v-if="complex"
          type="button"
          class="json-section-toggle"
          :aria-expanded="expanded || !!query"
          :aria-label="'展开 ' + title"
          :disabled="disabled"
          @click="expanded = !expanded"
        >
          <ExplorerIcon
            class="json-expand"
            :class="{ expanded: expanded || !!query }"
            name="chevron"
          /><strong>{{ label }}</strong
          ><small>{{
            type === "array"
              ? value.length + " 项"
              : Object.keys(value).length + " 个字段"
          }}</small>
        </button>
        <label v-else :for="'json-input' + id"
          ><strong>{{ title }}</strong
          ><small v-if="hint.description">{{ hint.description }}</small></label
        >
        <small v-if="complex && hint.description" class="json-section-key">{{
          hint.description
        }}</small>
      </div>
      <div class="json-control">
        <button
          v-if="complex"
          type="button"
          class="json-add"
          :disabled="disabled"
          @click="beginAdd"
        >
          {{ type === "array" ? "添加项目" : "添加字段" }}
        </button>
        <select
          v-else-if="hint.options && type === 'string'"
          :id="'json-input' + id"
          :value="value"
          :disabled="disabled"
          @change="change($event.target.value)"
        >
          <option
            v-if="!hint.options.some((option) => option.value === value)"
            :value="value"
          >
            {{ value || "（空）" }}（当前值）
          </option>
          <option
            v-for="option in hint.options"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
        </select>
        <template v-else-if="type === 'string'">
          <div v-if="secret" class="json-secret">
            <template v-if="multiline">
              <textarea
                v-if="revealed"
                :id="'json-input' + id"
                :value="value"
                :disabled="disabled"
                rows="3"
                autocomplete="off"
                spellcheck="false"
                @input="changeMultiline($event.target.value)"
              />
              <input
                v-else
                :id="'json-input' + id"
                type="text"
                value="多行内容已隐藏，点击显示后编辑"
                readonly
                :disabled="disabled"
              />
            </template>
            <input
              v-else
              :id="'json-input' + id"
              :type="revealed ? 'text' : 'password'"
              :value="value"
              :disabled="disabled"
              autocomplete="off"
              spellcheck="false"
              @input="change($event.target.value)"
            /><button
              type="button"
              :aria-label="(revealed ? '隐藏 ' : '显示 ') + title"
              :aria-pressed="revealed"
              :disabled="disabled"
              @click="revealed = !revealed"
            >
              <ExplorerIcon :name="revealed ? 'eye-off' : 'eye'" />
            </button>
          </div>
          <textarea
            v-else-if="multiline"
            :id="'json-input' + id"
            :value="value"
            :disabled="disabled"
            rows="3"
            @input="changeMultiline($event.target.value)"
          />
          <input
            v-else
            :id="'json-input' + id"
            type="text"
            :value="value"
            :disabled="disabled"
            autocomplete="off"
            @input="change($event.target.value)"
          />
        </template>
        <div v-else-if="type === 'number'" class="json-number-wrap">
          <div class="json-number">
            <button
              type="button"
              :aria-label="'减少 ' + title"
              :disabled="
                disabled ||
                !!issue ||
                (hint.min !== undefined && Number(numeric) <= hint.min)
              "
              @click="step(-1)"
            >
              −</button
            ><input
              :id="'json-input' + id"
              inputmode="decimal"
              :value="numeric"
              :disabled="disabled"
              :aria-invalid="!!issue"
              :aria-describedby="issue ? 'json-error' + id : undefined"
              @input="number($event.target.value)"
            /><button
              type="button"
              :aria-label="'增加 ' + title"
              :disabled="
                disabled ||
                !!issue ||
                (hint.max !== undefined && Number(numeric) >= hint.max)
              "
              @click="step(1)"
            >
              +
            </button>
          </div>
          <small
            v-if="issue"
            :id="'json-error' + id"
            class="json-field-error"
            role="alert"
            >{{ issue }}</small
          >
        </div>
        <button
          v-else-if="type === 'boolean'"
          :id="'json-input' + id"
          class="json-switch"
          :class="{ enabled: value }"
          role="switch"
          :aria-checked="value"
          :aria-label="title"
          :disabled="disabled"
          type="button"
          @click="change(!value)"
        >
          <span aria-hidden="true" /><small>{{
            value ? "开启" : "关闭"
          }}</small>
        </button>
        <select
          v-else
          :id="'json-input' + id"
          value="null"
          :disabled="disabled"
          @change="change(emptyValue($event.target.value))"
        >
          <option value="null">null（空值）</option>
          <option
            v-for="item in types.filter((item) => item.value !== 'null')"
            :key="item.value"
            :value="item.value"
          >
            改为{{ item.label }}
          </option>
        </select>
      </div>
      <details ref="actions" class="json-field-menu" @toggle="positionActions">
        <summary :aria-label="title + ' 的字段操作'">
          <ExplorerIcon name="more" />
        </summary>
        <div ref="menu" class="json-field-actions" :style="menuPosition">
          <button
            type="button"
            :disabled="
              disabled || (!initial.exists && !Object.hasOwn(hint, 'default'))
            "
            @click="reset"
          >
            恢复原值
          </button>
          <label
            >字段类型<select
              :value="type"
              :disabled="disabled"
              :aria-label="title + ' 的类型'"
              @change="setType"
            >
              <option
                v-for="item in types"
                :key="item.value"
                :value="item.value"
              >
                {{ item.label }}
              </option>
            </select></label
          >
          <template v-if="parentArray"
            ><button
              type="button"
              :disabled="disabled || index === 0"
              @click="command('move', { delta: -1 })"
            >
              上移</button
            ><button
              type="button"
              :disabled="disabled || index === length - 1"
              @click="command('move', { delta: 1 })"
            >
              下移
            </button></template
          >
          <button
            v-if="!root"
            type="button"
            class="json-delete"
            :disabled="disabled"
            @click="command('delete')"
          >
            {{ parentArray ? "删除项目" : "删除字段" }}
          </button>
        </div>
      </details>
    </div>
    <template v-if="complex && (expanded || query)">
      <div v-if="root" class="json-root-heading">
        <h3>基础设置</h3>
        <button type="button" :disabled="disabled" @click="beginAdd">
          {{ type === "array" ? "添加项目" : "添加字段" }}
        </button>
      </div>
      <form
        v-if="adding"
        class="json-add-form"
        @submit.prevent="add"
        @keydown.esc.prevent.stop="adding = false"
      >
        <input
          v-if="type === 'object'"
          v-model="newName"
          aria-label="新字段名"
          placeholder="字段名"
          :disabled="disabled"
          autofocus
        />
        <select v-model="newType" aria-label="新值类型" :disabled="disabled">
          <option v-for="item in types" :key="item.value" :value="item.value">
            {{ item.label }}
          </option></select
        ><button type="submit" :disabled="disabled">添加</button
        ><button type="button" @click="adding = false">取消</button
        ><small v-if="addError" class="json-field-error" role="alert">{{
          addError
        }}</small>
      </form>
      <div class="json-children" :class="{ 'json-nested': !root }">
        <JsonField
          v-for="entry in shown"
          :key="String(entry.key) + ':' + jsonType(entry.value)"
          :value="entry.value"
          :path="[...path, entry.key]"
          :label="String(entry.key)"
          :original="original"
          :hint="type === 'array' ? hint.items || {} : fieldHint(entry.key)"
          :pending="pending"
          :query="childQuery"
          :depth="depth + 1"
          :parent-array="type === 'array'"
          :index="Number(entry.key)"
          :length="type === 'array' ? value.length : undefined"
          :disabled="disabled"
          @change="emit('change', $event)"
          @number="emit('number', $event)"
        />
        <p v-if="!entries.length" class="json-empty">
          {{
            query
              ? "没有匹配的字段"
              : type === "array"
                ? "暂无项目，点击添加项目"
                : "暂无字段，点击添加字段"
          }}
        </p>
        <button
          v-if="entries.length > limit"
          type="button"
          class="json-load-more"
          @click="limit += 40"
        >
          显示更多（还有 {{ entries.length - limit }} 项）
        </button>
      </div>
    </template>
  </section>
</template>
