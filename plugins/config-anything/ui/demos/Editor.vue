<script setup>
import { computed, ref } from "vue";
import Icon from "../components/Icon.vue";
import JsonConfigurator from "../../../file-manager/ui/JsonConfigurator.vue";
import TextEditor from "../../../file-manager/ui/TextEditor.vue";
import { parseDocument } from "../../../file-manager/ui/json-document.js";
import { exampleContent } from "./model.js";
const props = defineProps({ title: String, path: String, real: Boolean });
const emit = defineEmits(["back"]);
const mode = ref("config"),
  content = ref(
    /\.json$/i.test(props.path)
      ? exampleContent
      : "欢迎来到服务器！\n请遵守服务器规则。\n",
  );
const original = ref(content.value),
  error = ref(""),
  issue = ref(""),
  saved = ref(false);
const dirty = computed(() => content.value !== original.value || !!issue.value);
const json = computed(() => /\.json$/i.test(props.path));
function changeMode(next) {
  error.value = "";
  if (issue.value) {
    error.value = issue.value;
    return;
  }
  if (next === "config" && parseDocument(content.value).error) {
    error.value = parseDocument(content.value).error;
    return;
  }
  mode.value = next;
}
function save() {
  if (issue.value || !dirty.value) return;
  if (json.value && parseDocument(content.value).error) {
    error.value = "JSON 格式有误，请先修正。";
    return;
  }
  original.value = content.value;
  saved.value = true;
  error.value = "";
}
function leave() {
  if (!dirty.value || confirm("放弃这次预览中尚未保存的修改？")) emit("back");
}
</script>
<template>
  <section class="cad-editor">
    <div class="cad-editor-heading">
      <button class="cad-icon-btn" aria-label="返回文件选择" @click="leave">
        <Icon name="back" />
      </button>
      <div>
        <h3>{{ title }}</h3>
        <code>{{ path }}</code>
      </div>
      <span class="cad-badge" :class="dirty ? 'manual' : 'bound'">{{
        dirty ? "未保存" : "已保存"
      }}</span>
    </div>
    <p v-if="real" class="cad-notice">
      这里展示编辑器样例，不读取或改写当前服务器的文件。
    </p>
    <div class="cad-editor-toolbar">
      <div v-if="json" class="cad-segment">
        <button
          :class="{ active: mode === 'config' }"
          @click="changeMode('config')"
        >
          配置视图</button
        ><button :class="{ active: mode === 'raw' }" @click="changeMode('raw')">
          原始 JSON
        </button>
      </div>
      <span>预览内容 · 临时保存</span>
    </div>
    <p v-if="error" role="alert" class="cad-inline-error">{{ error }}</p>
    <div class="cad-editor-body">
      <JsonConfigurator
        v-if="json && mode === 'config'"
        v-model="content"
        :original="original"
        @validity="issue = $event"
        @save="save"
      /><TextEditor v-else v-model="content" :name="path" @save="save" />
    </div>
    <footer class="cad-footer">
      <span class="cad-save-note"
        ><Icon :name="saved && !dirty ? 'check' : 'shield'" />{{
          saved && !dirty
            ? "预览修改已保存，未写入服务器"
            : "独立配置权限 · 只操作此文件"
        }}</span
      ><button
        class="cad-btn cad-primary"
        :disabled="!dirty || !!issue"
        @click="save"
      >
        保存修改<Icon name="check" />
      </button>
    </footer>
  </section>
</template>
