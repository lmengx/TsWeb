<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import { ref, computed, onMounted } from "vue";
import { useHost, UiCard, UiJsonEditor } from "@tsweb/client";
import {
  buildExportData,
  buildImportOps,
  parseImportText,
} from "../client/io-logic.js";
const props = defineProps({ document: Object, username: String }),
  emit = defineEmits(["refresh"]),
  host = useHost();
const isSuperadmin = computed(() => host.canFeature("base:player-tools"));
const presets = ref([]),
  name = ref(""),
  input = ref(""),
  clear = ref(false),
  message = ref(""),
  files = ref([]),
  directory = ref(isSuperadmin.value ? "backend" : "server"),
  ops = ref(null),
  editing = ref({});
async function loadPresets() {
  if (!isSuperadmin.value) return;
  try {
    presets.value = (await host.api("/api/base/presets/list")).presets || [];
  } catch (err) {
    message.value = err.message;
  }
}
onMounted(loadPresets);
async function savePreset() {
  try {
    await host.api("/api/base/presets/save", {
      method: "POST",
      json: { name: name.value, data: buildExportData(props.document) },
    });
    await loadPresets();
    message.value = "预设已保存";
  } catch (err) {
    message.value = err.message;
  }
}
async function loadPreset(preset) {
  try {
    const result = await host.api(
      "/api/base/presets/read?name=" + encodeURIComponent(preset.name),
    );
    input.value = JSON.stringify(result.data, null, 2);
  } catch (err) {
    message.value = err.message;
  }
}
async function deletePreset(preset) {
  if (!confirm(`删除预设 ${preset.name}？`)) return;
  try {
    await host.api("/api/base/presets/delete", {
      method: "POST",
      json: { name: preset.name },
    });
    await loadPresets();
  } catch (err) {
    message.value = err.message;
  }
}
function download() {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(buildExportData(props.document), null, 2)], {
      type: "application/json",
    }),
  );
  a.download = props.username + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function jsonFile(event) {
  const file = event.target.files[0];
  if (file) input.value = await file.text();
}
async function apply() {
  const parsed = parseImportText(input.value);
  if (parsed.error) {
    message.value = parsed.error;
    return;
  }
  if (!confirm("将这些属性和物品写入该玩家角色？")) return;
  try {
    await host.api("/api/base/players/" + encodeURIComponent(props.username), {
      method: "PATCH",
      json: {
        ops: buildImportOps(props.document, parsed.data || parsed, clear.value),
      },
    });
    emit("refresh");
    message.value = "已应用";
  } catch (err) {
    message.value = err.message;
  }
}
const directoryOptions = computed(() => [
  ...(isSuperadmin.value ? [{ value: "backend", label: "面板目录" }] : []),
  { value: "server", label: "游戏服目录" },
]);
function changeDirectory(value) {
  if (directory.value === value) return;
  directory.value = value;
  return listFiles();
}
async function listFiles() {
  try {
    const result = await host.api(
      directory.value === "backend"
        ? "/api/base/plr/list"
        : "/api/base/players/export-list",
    );
    files.value = result.files || result.exports || [];
  } catch (err) {
    message.value = err.message;
  }
}
async function importFile(file) {
  if (!confirm(`将 ${file.filename} 导入并覆盖该角色？`)) return;
  try {
    if (directory.value === "backend") {
      const data = await host.api(
        "/api/base/plr/file?filename=" + encodeURIComponent(file.filename),
      );
      await host.api("/api/base/players/import", {
        method: "POST",
        json: { player: props.username, plrBase64: data.base64 },
      });
    } else
      await host.api(
        "/api/base/players/import-from-server?" +
          new URLSearchParams({ player: props.username, path: file.filename }),
      );
    emit("refresh");
    message.value = "导入完成";
  } catch (err) {
    message.value = err.message;
  }
}
async function savePlr() {
  try {
    const data = await host.api(
      "/api/base/players/export?" +
        new URLSearchParams({ player: props.username, to: "download" }),
    );
    await host.api("/api/base/plr/save", {
      method: "POST",
      json: { filename: data.filename, base64: data.base64 },
    });
    message.value = "存档已保存到面板目录";
  } catch (err) {
    message.value = err.message;
  }
}
async function applyOps() {
  if (!Array.isArray(editing.value)) return;
  try {
    await host.api("/api/base/players/" + encodeURIComponent(props.username), {
      method: "PATCH",
      json: { ops: editing.value },
    });
    emit("refresh");
    message.value = "已应用";
  } catch (err) {
    message.value = err.message;
  }
}
</script>
<template>
  <div class="stack">
    <p v-if="message" role="status">{{ message }}</p>
    <UiCard title="角色预设"
      ><div class="toolbar">
        <input
          v-if="isSuperadmin"
          v-model="name"
          placeholder="预设名称"
          aria-label="预设名称"
        /><button
          v-if="isSuperadmin"
          :disabled="!name || document.exists === false"
          @click="savePreset"
        >
          保存当前角色为预设</button
        ><button :disabled="document.exists === false" @click="download">
          导出 JSON
        </button>
      </div>
      <div v-for="preset in presets" :key="preset.name" class="toolbar">
        <span>{{ preset.name }}</span
        ><button @click="loadPreset(preset)">载入</button
        ><button class="danger" @click="deletePreset(preset)">删除</button>
      </div>
      <label
        >导入 JSON 文件<input
          type="file"
          accept=".json"
          @change="jsonFile" /></label
      ><label
        >属性和背包<textarea
          v-model="input"
          rows="8"
          spellcheck="false"
        /></label
      ><label
        >清空未包含的背包槽位<input v-model="clear" type="checkbox" /></label
      ><button :disabled="document.exists === false || !input" @click="apply">
        应用到角色
      </button></UiCard
    ><UiCard title="PLR 存档目录"
      ><div class="toolbar">
        <UiSelect
          :model-value="directory"
          label="存档位置"
          :options="directoryOptions"
          @update:model-value="changeDirectory"
        />
        <button @click="listFiles">读取存档列表</button
        ><button v-if="isSuperadmin" :disabled="document.exists === false" @click="savePlr">
          存一份到面板
        </button>
      </div>
      <div v-for="file in files" :key="file.filename" class="toolbar">
        <span>{{ file.filename }}</span
        ><button @click="importFile(file)">导入到此玩家</button>
      </div></UiCard
    >
    <details>
      <summary>高级修改</summary>
      <UiJsonEditor v-model="editing" label="JSON Patch 操作数组" /><button
        :disabled="!Array.isArray(editing)"
        @click="applyOps"
      >
        提交修改
      </button>
    </details>
  </div>
</template>
<style scoped>
textarea {
  font-family: var(--mono);
}
</style>
