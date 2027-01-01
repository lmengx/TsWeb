<script setup>
import { ref, computed, nextTick } from "vue";
import Icon from "../plans/Icon.js";
import { tokens, templateError } from "./model.js";
import MessagePreview from "./MessagePreview.vue";

const props = defineProps({
  confiscate: Boolean,
  policy: { type: Object, required: true },
});
const p = computed(() => props.policy);
const source = ref("item"),
  sample = ref(p.value.id === "item" ? 2 : 1);
const dialog = ref(),
  editor = ref(),
  draft = ref(""),
  overflow = ref(false);
const preview = computed(() => ({ ...p.value, template: draft.value }));
const labels = {
  playername: "玩家名称",
  itemname: "物品名称",
  projname: "弹幕名称",
  count: "累计次数",
  action: "本次处理",
  nextAction: "下次处理",
  policy: "策略名称",
  reason: "违规原因",
  stack: "命中数量",
  threshold: "触发阈值",
};
const problem = computed(
  () =>
    templateError(draft.value) ||
    (draft.value && !draft.value.trim()
      ? "请填写消息内容，或清空以使用自动消息。"
      : ""),
);
function open() {
  draft.value = p.value.template;
  overflow.value = false;
  dialog.value.showModal();
  dialog.value.scrollTop = 0;
  nextTick(() => {
    editor.value.focus({ preventScroll: true });
    editor.value.setSelectionRange(draft.value.length, draft.value.length);
  });
}
function insert(key) {
  const el = editor.value;
  const text = "{" + key + "}";
  const { selectionStart: start, selectionEnd: end } = el;
  overflow.value =
    draft.value.length - (end - start) + text.length > el.maxLength;
  if (overflow.value) return;
  el.setRangeText(text, start, end, "end");
  draft.value = el.value;
  el.focus({ preventScroll: true });
}
function apply() {
  if (problem.value) return;
  p.value.template = draft.value;
  dialog.value.close();
}
</script>
<template>
  <section class="gp-notify">
    <div class="gp-flex">
      <h3>消息通知</h3>
      <div class="gp-fill"></div>
      <template v-if="!p.template">
        <label
          ><input type="checkbox" v-model="p.showCount" />显示累计次数</label
        >
        <label
          ><input type="checkbox" v-model="p.showNext" />告知下次后果</label
        >
      </template>
      <small v-else>已使用自定义模板</small>
      <button class="gp-link" @click="open">
        <Icon name="edit" />{{ p.template ? "编辑消息模板" : "自定义消息模板" }}
      </button>
    </div>
    <MessagePreview
      :confiscate="confiscate"
      :policy="p"
      v-model:sample="sample"
      v-model:source="source"
    />
    <dialog
      class="gp-template"
      ref="dialog"
      aria-labelledby="gp-template-title"
    >
      <div class="gp-flex">
        <h2 id="gp-template-title">自定义消息模板</h2>
        <span class="gp-fill"></span>
        <button
          class="gp-icon"
          aria-label="关闭模板编辑器"
          @click="dialog.close()"
        >
          <Icon name="close" />
        </button>
      </div>
      <form @submit.prevent="apply">
        <div class="gp-flex gp-draft-label">
          <strong>{{ p.name }}</strong
          ><span class="gp-fill"></span>
          <small>{{ draft.length }} / 1024</small>
        </div>
        <textarea
          ref="editor"
          v-model="draft"
          rows="3"
          aria-label="消息模板"
          maxlength="1024"
          :aria-invalid="!!problem"
          @input="overflow = false"
          placeholder="留空使用自动消息。示例：{playername} 累计违规 {count} 次，本次{action}。下次违规将{nextAction}。"
        ></textarea>
        <small v-if="problem || overflow" role="alert" class="gp-red">{{
          problem || "剩余字数不足，无法插入该变量。"
        }}</small>
        <div class="gp-flex">
          <strong>插入变量</strong
          ><small>点击插入，弹幕消息不含物品数量和阈值</small>
        </div>
        <div class="gp-variables">
          <button
            v-for="key in tokens"
            :key="key"
            type="button"
            @click="insert(key)"
          >
            <span>{{ labels[key] }}</span
            ><code>{{ "{" + key + "}" }}</code>
          </button>
        </div>
        <MessagePreview
          :confiscate="confiscate"
          :policy="preview"
          v-model:sample="sample"
          v-model:source="source"
        />
        <div class="gp-end">
          <button
            type="button"
            :disabled="!draft"
            @click="
              draft = '';
              overflow = false;
            "
          >
            <Icon name="undo" />恢复自动消息
          </button>
          <span class="gp-fill"></span>
          <button type="button" @click="dialog.close()">取消</button>
          <button class="gp-primary" :disabled="!!problem">应用</button>
        </div>
      </form>
    </dialog>
  </section>
</template>
