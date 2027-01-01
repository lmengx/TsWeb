<script setup>
import Icon from "./Icon.js";
import { ref, computed } from "vue";
import { usePlanCatalog } from "./rules.js";
import { makePackage, prepareImport } from "./planData.js";
const catalog = usePlanCatalog();
const { sprite, noun } = catalog;
const props = defineProps({ plans: Array });
const emit = defineEmits(["append"]);
const dialog = ref(null),
  selection = ref([]),
  mode = ref("export"),
  pending = ref(null),
  error = ref(""),
  busy = ref(false);
const chosen = computed(() =>
  props.plans.filter((_, index) => selection.value.includes(index)),
);
const commands = computed(
  () =>
    pending.value?.plans.flatMap((p) =>
      p.rules.filter((r) => r.action === "触发命令").map((r) => r.command),
    ) || [],
);
const count = (plans) => plans.reduce((sum, p) => sum + p.rules.length, 0);
let reading = 0;
function show(index) {
  selection.value = [index];
  mode.value = "export";
  pending.value = null;
  error.value = "";
  busy.value = false;
  reading++;
  dialog.value.showModal();
}
function download() {
  if (!chosen.value.length) return;
  const data = makePackage(chosen.value, catalog);
  const link = document.createElement("a");
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download =
    "TSWeb-" +
    (chosen.value.length === 1
      ? chosen.value[0].name.replace(/[<>:"/\\|?*]/g, "_")
      : noun + "限制方案") +
    ".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function readFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  const request = ++reading;
  e.target.value = "";
  error.value = "";
  pending.value = null;
  busy.value = true;
  try {
    if (file.size > 4 * 1024 * 1024)
      throw new Error("文件超过 4 MB，请拆分方案导入");
    const data = JSON.parse(await file.text());
    if (request === reading) pending.value = prepareImport(data, props.plans, catalog);
  } catch (err) {
    if (request === reading)
      error.value =
        err instanceof SyntaxError
          ? "无法读取 JSON，请检查文件格式"
          : err.message;
  } finally {
    if (request === reading) busy.value = false;
  }
}
function append() {
  if (pending.value) {
    emit("append", pending.value);
    dialog.value.close();
  }
}
defineExpose({ show });
</script>
<template>
  <dialog
    ref="dialog"
    class="manage transfer-dialog"
    aria-labelledby="transfer-title"
    @click.self="dialog.close()"
  >
    <section>
      <header class="panel-title">
        <h2 id="transfer-title">方案导入导出</h2>
        <span class="spacer" /><button
          class="square"
          aria-label="关闭导入导出"
          @click="dialog.close()"
        >
          <Icon name="close" />
        </button>
      </header>
      <div class="manage-body">
        <div class="segment">
          <button :aria-pressed="mode === 'export'" @click="mode = 'export'">
            导出方案</button
          ><button :aria-pressed="mode === 'import'" @click="mode = 'import'">
            导入方案
          </button>
        </div>
        <template v-if="mode === 'export'">
          <p class="muted">
            导出当前草稿中的规则、命令和引用的自定义{{
              noun
            }}组及内置组修改。全局检测设置留在本机。
          </p>
          <div class="manage-heading">
            <strong
              >已选 {{ chosen.length }} 个方案 ·
              {{ count(chosen) }} 条规则</strong
            ><button
              class="plain"
              @click="
                selection =
                  chosen.length === plans.length ? [] : plans.map((_, i) => i)
              "
            >
              {{ chosen.length === plans.length ? "取消全选" : "全选" }}
            </button>
          </div>
          <label v-for="(p, index) in plans" class="list-entry" :key="index">
            <input type="checkbox" :value="index" v-model="selection" /><img
              :src="sprite(p.cover)"
              alt=""
            /><strong>{{ p.name }}</strong
            ><small>{{ p.rules.length }} 条</small>
          </label>
        </template>
        <template v-else>
          <p class="muted">
            导入后新增为停用方案。同名方案自动编号，名称和成员相同的{{
              noun
            }}组会复用。已有配置保持不变。
          </p>
          <label class="file-pick"
            ><Icon name="transfer" />{{
              busy
                ? "正在检查文件"
                : pending
                  ? "重新选择 JSON 文件"
                  : "选择方案 JSON 文件"
            }}<input
              type="file"
              accept=".json,application/json"
              @change="readFile"
          /></label>
          <p v-if="error" class="red" role="alert">{{ error }}</p>
          <template v-if="pending">
            <strong
              >将新增 {{ pending.plans.length }} 个方案 ·
              {{ count(pending.plans) }} 条规则 ·
              {{ Object.keys(pending.groups).length }} 个{{ noun }}组</strong
            >
            <div class="list-entry" v-for="p in pending.plans" :key="p.name">
              <img :src="sprite(p.cover)" alt="" /><strong>{{ p.name }}</strong
              ><small>{{ p.rules.length }} 条 · 停用</small>
            </div>
            <details v-if="commands.length" class="command-warning">
              <summary>
                含 {{ commands.length }} 条触发命令，启用前请核对
              </summary>
              <code v-for="cmd of new Set(commands)" :key="cmd">{{ cmd }}</code>
            </details>
          </template>
        </template>
      </div>
      <div class="manage-end">
        <button class="plain" @click="dialog.close()">关闭</button>
        <button
          v-if="mode === 'export'"
          class="primary download"
          :disabled="!chosen.length"
          @click="download"
        >
          导出 JSON
        </button>
        <button
          v-else
          class="primary append"
          :disabled="!pending || busy"
          @click="append"
        >
          确认导入
        </button>
      </div>
    </section>
  </dialog>
</template>
