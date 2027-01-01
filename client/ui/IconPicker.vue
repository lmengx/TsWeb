<script setup>
import { ref, computed, onMounted } from "vue";
import { useHost } from "@tsweb/client";
import { icons } from "../core/nav-icons.js";
import NavIcon from "./NavIcon.vue";
const props = defineProps({ modelValue: String });
const emit = defineEmits(["update:modelValue"]);
const host = useHost();
const assets = ref([]),
  query = ref(""),
  url = ref(""),
  busy = ref(false),
  error = ref("");
const choices = computed(() =>
  [
    ...Object.keys(icons).map((name) => ({ id: `builtin:${name}`, name })),
    ...assets.value.map((asset, index) => ({
      ...asset,
      name: `导入图标 ${index + 1}`,
    })),
  ].filter((icon) => icon.name.includes(query.value)),
);
async function reload() {
  assets.value = (await host.api("/api/web/sidebar/icons")).icons || [];
}
async function importUrl() {
  busy.value = true;
  error.value = "";
  try {
    const icon = await host.api("/api/web/sidebar/icons/import", {
      method: "POST",
      json: { url: url.value },
    });
    await reload();
    emit("update:modelValue", icon.id);
    url.value = "";
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function upload(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  if (file.size > 1024 * 1024) {
    error.value = "图片不能超过 1 MiB";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let raw = "";
    for (const byte of bytes) raw += String.fromCharCode(byte);
    const icon = await host.api("/api/web/sidebar/icons/upload", {
      method: "POST",
      json: { data: btoa(raw) },
    });
    await reload();
    emit("update:modelValue", icon.id);
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function removeAsset() {
  busy.value = true;
  error.value = "";
  try {
    await host.api("/api/web/sidebar/icons/" + props.modelValue.slice(6), {
      method: "DELETE",
    });
    emit("update:modelValue", "builtin:grid");
    await reload();
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
onMounted(() =>
  reload().catch((err) => {
    error.value = err.message;
  }),
);
</script>
<template>
  <div class="icon-picker">
    <label>查找图标<input v-model="query" placeholder="搜索图标名称" /></label>
    <div class="icon-choices" role="group" aria-label="选择图标">
      <button
        v-for="icon in choices"
        :key="icon.id"
        :title="icon.name"
        :aria-label="icon.name"
        :aria-pressed="modelValue === icon.id"
        :class="{ primary: modelValue === icon.id }"
        :disabled="busy"
        @click="emit('update:modelValue', icon.id)"
      >
        <NavIcon :name="icon.id" />
      </button>
    </div>
    <label
      >图片链接<input v-model="url" type="url" placeholder="https://…"
    /></label>
    <div class="icon-actions">
      <button :disabled="busy || !url.trim()" @click="importUrl">
        下载图标</button
      ><label class="icon-upload"
        >上传图片<input
          type="file"
          accept=".svg,.png,.webp,.jpg,.jpeg"
          :disabled="busy"
          @change="upload"
      /></label>
    </div>
    <p class="muted">支持 SVG、PNG、WebP、JPEG，最大 1 MiB。</p>
    <button
      v-if="modelValue?.startsWith('asset:')"
      :disabled="busy"
      @click="removeAsset"
    >
      删除所选图标
    </button>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.icon-picker {
  display: grid;
  gap: 12px;
}
.icon-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 180px;
  overflow: auto;
}
.icon-choices button {
  padding: 9px;
}
.icon-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.icon-upload {
  cursor: pointer;
}
.icon-upload input {
  max-width: 100%;
}
label {
  display: grid;
  gap: 6px;
}
.muted {
  font-size: 12px;
}
</style>
