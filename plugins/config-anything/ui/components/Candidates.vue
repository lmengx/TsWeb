<script setup>
import { computed, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { sortReads, highlightParts } from "../../matching.js";
import { reasons, validatePath } from "../presentation.js";
const props = defineProps({
  plugin: Object,
  modelValue: String,
  title: String,
  compact: Boolean,
  previewEnabled: { type: Boolean, default: true },
});
const emit = defineEmits(["update:modelValue", "update:title", "preview"]);
const query = ref(""),
  all = ref(false),
  manual = ref(false);
watch(
  () => props.plugin?.id,
  () => {
    query.value = "";
    all.value = false;
    manual.value = !props.plugin?.suggestedPath;
  },
  { immediate: true },
);
const files = computed(() =>
  sortReads(props.plugin?.reads || [], props.plugin?.fileName).filter(
    (row) =>
      (all.value || row.rank < 6) &&
      row.path.toLowerCase().includes(query.value.toLowerCase()),
  ),
);
const issue = computed(() =>
  (props.modelValue || "").trim() ? validatePath(props.modelValue) : "",
);
const basename = (path) => path.replaceAll("\\", "/").split("/").pop();
const directory = (path) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "tshock";
</script>
<template>
  <div class="cad-candidates" :class="{ compact }">
    <div class="cad-section-title">
      <div>
        <h3>选择配置文件</h3>
        <p>匹配度高的优先显示，同级按首次读取时间排列</p>
      </div>
      <span class="cad-count">{{ plugin.reads.length }} 条记录</span>
    </div>
    <div v-if="!plugin.reads.length" class="cad-empty-records">
      <span class="cad-round"><Icon name="folder" /></span
      ><strong>尚无加载期读取记录</strong>
      <p>未捕获到可用记录，你可以直接输入已知配置路径。</p>
      <button type="button" class="cad-btn cad-small" @click="manual = true">
        手动指定路径<Icon name="arrow" />
      </button>
    </div>
    <template v-else>
      <div class="cad-file-tools">
        <label class="cad-search"
          ><Icon name="search" /><input
            v-model="query"
            aria-label="搜索读取文件"
            placeholder="搜索文件名或路径" /></label
        ><button
          type="button"
          class="cad-text-btn"
          :aria-pressed="all"
          @click="all = !all"
        >
          {{ all ? "只看 JSON / TXT" : "全部读取记录" }}
        </button>
      </div>
      <div class="cad-file-list" role="radiogroup" aria-label="配置候选文件">
        <label
          v-for="file in files"
          :key="file.path"
          class="cad-file"
          :class="{ selected: modelValue === file.path }"
        >
          <input
            type="radio"
            name="config-path"
            :value="file.path"
            :checked="modelValue === file.path"
            @change="emit('update:modelValue', file.path)"
          />
          <span class="cad-file-symbol"><Icon name="file" /></span>
          <span class="cad-file-copy"
            ><strong
              ><span
                v-for="(part, i) in highlightParts(
                  basename(file.path),
                  plugin.fileName,
                )"
                :key="i"
                :class="{ 'cad-match': part.match }"
                >{{ part.text }}</span
              ></strong
            ><span class="cad-file-directory">{{ directory(file.path) }}</span
            ><span class="cad-file-reason"
              >{{ reasons[file.rank]
              }}<span v-if="file.source === 'lazyapi'"> · LazyAPI 配置元数据</span><span v-else-if="file.source === 'created'"> · 加载期首次创建</span><span v-else> · 读取 #{{ file.order }}</span></span
            ></span
          >
          <span
            v-if="file.path === plugin.suggestedPath"
            class="cad-badge ready"
            >推荐</span
          ><Icon
            v-if="modelValue === file.path"
            class="cad-file-tick"
            name="check"
          />
        </label>
        <p v-if="!files.length" class="cad-empty-inline">
          没有匹配文件，试试其他关键词或查看全部记录。
        </p>
      </div>
    </template>
    <div class="cad-manual-head">
      <button
        type="button"
        class="cad-text-btn"
        :aria-expanded="manual"
        @click="manual = !manual"
      >
        <Icon name="code" />{{
          manual ? "收起手动输入" : "没有找到？手动指定"
        }}</button
      ><button
        type="button"
        v-if="previewEnabled && modelValue && !issue"
        class="cad-text-btn"
        @click="emit('preview')"
      >
        <Icon name="eye" />预览内容
      </button>
    </div>
    <label v-if="manual" class="cad-field"
      >配置路径<input
        :value="modelValue"
        aria-label="配置路径"
        placeholder="例如 TSWeb/BossLimit/config.json"
        @input="emit('update:modelValue', $event.target.value)"
      /><small>相对于 tshock 目录，或填写该目录内的绝对路径。</small></label
    >
    <p v-if="issue" class="cad-inline-error" role="alert">{{ issue }}</p>
    <div v-if="modelValue && !issue" class="cad-selected-path">
      <Icon name="check" /><span
        >已选择 <code>{{ modelValue }}</code></span
      >
    </div>
    <label class="cad-field cad-page-name"
      >配置页名称<input
        :value="title"
        aria-label="配置页名称"
        maxlength="100"
        placeholder="在侧边栏显示的名称"
        @input="emit('update:title', $event.target.value)"
    /></label>
  </div>
</template>
