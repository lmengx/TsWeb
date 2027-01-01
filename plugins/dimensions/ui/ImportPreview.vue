<script setup>
import { computed, ref, watch } from "vue";
import DimensionSelect from "./DimensionSelect.vue";

const props = defineProps({
  preview: Object,
  sourceName: String,
  busy: Boolean,
  disabled: Boolean,
});
const emit = defineEmits(["back", "confirm"]);
const mode = ref("skip"),
  choices = ref({}),
  uuidChoices = ref({});
const filter = ref("all"),
  query = ref(""),
  page = ref(1),
  pageSize = 25;
const uuidAnomaly = (a) =>
  !a.rejected && ["uuid-anomaly", "uuid-client-handshake"].includes(a.warning);
const rank = (a) => (a.rejected ? 0 : uuidAnomaly(a) ? 1 : 2);
const ordered = computed(() =>
  [...props.preview.accounts].sort((a, b) => rank(a) - rank(b)),
);
const rejected = computed(() => ordered.value.filter((a) => a.rejected));
const abnormalUuid = computed(() => ordered.value.filter(uuidAnomaly));
const normal = computed(() =>
  ordered.value.filter((a) => !a.rejected && !uuidAnomaly(a)),
);
const conflicts = computed(
  () => ordered.value.filter((a) => a.conflict).length,
);
const selectedUuid = computed(
  () =>
    abnormalUuid.value.filter((a) => uuidChoices.value[a.name] === "import")
      .length,
);
const acceptedCount = computed(() => normal.value.length + selectedUuid.value);
const stats = computed(() => [
  { id: "all", label: "全部账号", count: ordered.value.length },
  {
    id: "rejected",
    label: "名字异常 · 拒绝",
    count: rejected.value.length,
    tone: "danger",
  },
  {
    id: "uuid",
    label: "UUID 异常 · 待选",
    count: abnormalUuid.value.length,
    tone: "warn",
  },
  { id: "normal", label: "正常账号", count: normal.value.length, tone: "ok" },
]);
const filtered = computed(() =>
  ordered.value.filter((a) => {
    const matches =
      filter.value === "all" ||
      (filter.value === "rejected"
        ? a.rejected
        : filter.value === "uuid"
          ? uuidAnomaly(a)
          : !a.rejected && !uuidAnomaly(a));
    const term = query.value.trim().toLocaleLowerCase();
    return (
      matches &&
      (!term ||
        (a.displayName ?? a.name).toLocaleLowerCase().includes(term) ||
        String(a.localId).includes(term))
    );
  }),
);
const pages = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / pageSize)),
);
const rows = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize),
);
watch([query, filter], () => {
  page.value = 1;
});
watch(
  () => props.preview.jobId,
  () => {
    mode.value = "skip";
    filter.value = "all";
    query.value = "";
    page.value = 1;
    choices.value = Object.fromEntries(
      props.preview.accounts
        .filter((a) => !a.rejected)
        .map((a) => [a.name, "skip"]),
    );
    uuidChoices.value = Object.fromEntries(
      props.preview.accounts.filter(uuidAnomaly).map((a) => [a.name, "skip"]),
    );
  },
  { immediate: true },
);
function chooseAll(value) {
  uuidChoices.value = Object.fromEntries(
    abnormalUuid.value.map((a) => [a.name, value]),
  );
}
function handling(a) {
  if (uuidAnomaly(a) && uuidChoices.value[a.name] !== "import")
    return "跳过此账号";
  if (mode.value === "mapping")
    return a.conflict ? "仅建立本地 ID 映射" : "无中心账号，跳过";
  if (!a.conflict) return "创建账号并映射 ID";
  return mode.value === "replace"
    ? "替换资料，保留中心 ID"
    : "保留资料并映射 ID";
}
function confirm() {
  if (props.busy || props.disabled || !acceptedCount.value) return;
  emit("confirm", {
    mode: mode.value,
    choices: { ...choices.value },
    uuidChoices: { ...uuidChoices.value },
  });
}
</script>

<template>
  <div class="import-review">
    <div class="review-layout">
      <div class="review-sidebar" role="complementary" aria-label="导入统计与异常提示">
        <div class="review-meta">
          <span
            >来源 <strong>{{ sourceName }}</strong></span
          ><span>异常账号已置顶 · 预览 5 分钟有效</span>
        </div>
        <div class="review-stats" aria-label="按检查结果筛选">
          <button
            v-for="stat in stats"
            :key="stat.id"
            type="button"
            :class="['review-stat', stat.tone]"
            :aria-pressed="filter === stat.id"
            :disabled="busy"
            @click="filter = stat.id"
          >
            <span>{{ stat.label }}</span
            ><strong>{{ stat.count }}</strong>
          </button>
        </div>
        <div
          v-if="rejected.length || abnormalUuid.length"
          class="review-notices"
        >
          <p v-if="rejected.length" class="review-notice danger" role="status">
            <b>名字异常</b
            ><span
              >{{
                rejected.length
              }}
              个用户名被拒绝，固定跳过。控制符已转义显示。</span
            >
          </p>
          <div
            v-if="abnormalUuid.length"
            class="review-notice warn"
            role="status"
          >
            <div>
              <b>UUID 异常，疑似使用修改工具</b>
              <p>
                默认跳过，可勾选导入；导入后需密码或 QQ 验证，异常 UUID
                不用于免密登录。
              </p>
            </div>
            <div class="uuid-batch">
              <span>已选 {{ selectedUuid }} / {{ abnormalUuid.length }}</span
              ><button
                type="button"
                :disabled="
                  busy || disabled || selectedUuid === abnormalUuid.length
                "
                @click="chooseAll('import')"
              >
                全部导入</button
              ><button
                type="button"
                :disabled="busy || disabled || !selectedUuid"
                @click="chooseAll('skip')"
              >
                全部跳过
              </button>
            </div>
          </div>
        </div>
      </div>
      <section class="review-list-pane" aria-label="玩家导入列表">
        <div class="review-toolbar">
          <input
            v-model="query"
            type="search"
            placeholder="搜索玩家名或本地 ID"
            aria-label="搜索导入账号"
            :disabled="busy"
          />
          <label
            >同名账号处理 <span class="conflict-count">{{ conflicts }}</span
            ><DimensionSelect
              v-model="mode"
              :disabled="busy || disabled"
              aria-label="同名账号处理"
            >
              <option value="skip">保留中心数据</option>
              <option value="replace">替换中心数据</option>
              <option value="select">逐个选择</option>
              <option value="mapping">仅导入本地 ID 映射</option>
            </DimensionSelect></label
          >
        </div>
        <div
          class="review-table"
          tabindex="0"
          role="region"
          aria-label="账号导入检查列表"
        >
          <table>
            <colgroup>
              <col class="name-col" />
              <col class="id-col" />
              <col class="status-col" />
              <col class="action-col" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">玩家</th>
                <th scope="col">本地 ID</th>
                <th scope="col">检查结果</th>
                <th scope="col">处理方式</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="a in rows"
                :key="JSON.stringify([a.localId, a.name])"
                :class="{
                  'name-rejected': a.rejected,
                  'uuid-abnormal': uuidAnomaly(a),
                }"
              >
                <td data-label="玩家">
                  <strong
                    class="preview-name"
                    :class="{ escaped: a.rejected }"
                    >{{ a.displayName ?? a.name }}</strong
                  ><small v-if="a.group">{{ a.group }}</small>
                </td>
                <td data-label="本地 ID">
                  <code>#{{ a.localId }}</code>
                </td>
                <td data-label="检查结果">
                  <span
                    :class="[
                      'status-badge',
                      a.rejected
                        ? 'danger'
                        : uuidAnomaly(a)
                          ? 'warn'
                          : a.conflict
                            ? 'existing'
                            : 'ok',
                    ]"
                    >{{
                      a.rejected
                        ? "名字异常"
                        : uuidAnomaly(a)
                          ? "UUID 异常"
                          : a.conflict
                            ? "中心已有"
                            : "新账号"
                    }}</span
                  >
                  <small v-if="a.rejected" class="danger">{{
                    a.reason.replace(/^用户名被拒绝[：:]\s*/, "")
                  }}</small>
                  <small v-else-if="uuidAnomaly(a)" class="warn"
                    >疑似使用修改工具{{
                      a.conflict ? " · 中心已有" : ""
                    }}</small
                  >
                </td>
                <td data-label="处理方式">
                  <span v-if="a.rejected" class="reject-action">拒绝导入</span>
                  <template v-else>
                    <label v-if="uuidAnomaly(a)" class="uuid-choice"
                      ><input
                        v-model="uuidChoices[a.name]"
                        type="checkbox"
                        true-value="import"
                        false-value="skip"
                        :aria-label="'导入 UUID 异常账号 ' + a.name"
                        :disabled="busy || disabled"
                      />导入此账号</label
                    >
                    <DimensionSelect
                      v-if="
                        mode === 'select' &&
                        (!uuidAnomaly(a) || uuidChoices[a.name] === 'import')
                      "
                      v-model="choices[a.name]"
                      :aria-label="'处理账号 ' + a.name"
                      :disabled="busy || disabled"
                    >
                      <option value="skip">保留中心数据</option>
                      <option value="replace">替换账号数据</option>
                      <option value="mapping">仅映射已有账号</option>
                    </DimensionSelect>
                    <small v-else class="handling">{{ handling(a) }}</small>
                  </template>
                </td>
              </tr>
              <tr v-if="!rows.length">
                <td colspan="4" class="review-empty">没有匹配的账号</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="review-pagination">
          <span>共 {{ filtered.length }} 个 · 每页 {{ pageSize }} 个</span>
          <div>
            <button type="button" :disabled="page <= 1 || busy" @click="page--">
              上一页</button
            ><span>{{ page }} / {{ pages }}</span
            ><button
              type="button"
              :disabled="page >= pages || busy"
              @click="page++"
            >
              下一页
            </button>
          </div>
        </div>
      </section>
    </div>
    <footer class="review-actions">
      <div>
        <strong>将处理 {{ acceptedCount }} 个账号</strong
        ><small
          >跳过 {{ rejected.length }} 个名字异常、{{
            abnormalUuid.length - selectedUuid
          }}
          个 UUID 异常</small
        >
      </div>
      <button type="button" :disabled="busy" @click="emit('back')">
        重新选择来源</button
      ><button
        type="button"
        class="primary"
        :disabled="busy || disabled || !acceptedCount"
        @click="confirm"
      >
        {{ busy ? "导入中…" : "确认导入 " + acceptedCount + " 个账号" }}
      </button>
    </footer>
  </div>
</template>

<style scoped>
.import-review {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 2px;
  gap: 12px;
  color: var(--text);
  font-size: 12px;
}
.review-layout {
  display: grid;
  grid-template-columns: 290px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  gap: 16px;
}
.review-sidebar,
.review-list-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  gap: 12px;
}
.review-sidebar {
  overflow: auto;
  padding: 2px;
}
button,
input {
  font: inherit;
  box-sizing: border-box;
}
button {
  border: 1px solid var(--border);
  background: var(--surface-solid);
  color: var(--text);
  padding: 8px 11px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
}
button:hover:not(:disabled) {
  border-color: var(--accent);
}
button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.review-meta {
  display: flex;
  flex-direction: column;
  gap: 7px;
  color: var(--muted);
  font-size: 11px;
}
.review-meta strong {
  color: var(--text);
  margin-left: 6px;
  font-weight: 500;
}
.review-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.review-stat {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 12px 14px;
  text-align: left;
  background: var(--input);
}
.review-stat span {
  color: var(--muted);
  font-size: 11px;
}
.review-stat strong {
  font: 600 24px var(--mono);
}
.review-stat[aria-pressed="true"] {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.danger {
  color: var(--danger);
}
.warn {
  color: var(--warn);
}
.ok {
  color: var(--ok);
}
.review-notices {
  display: grid;
  gap: 8px;
}
.review-notice {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, currentColor 22%, var(--border));
  background: color-mix(in srgb, currentColor 4%, var(--surface-solid));
  line-height: 1.7;
}
.review-notice p {
  margin: 3px 0 0;
  color: var(--muted);
  font-size: 11px;
}
.review-notice.danger {
  margin: 0;
}
.review-notice.danger span {
  display: block;
  margin-top: 3px;
}
.review-notice.danger span {
  color: var(--muted);
}
.review-notice b {
  font-size: 12px;
  font-weight: 600;
}
.uuid-batch {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 7px;
  font-size: 11px;
}
.uuid-batch span {
  width: 100%;
  color: var(--muted);
  margin-right: auto;
}
.uuid-batch button {
  padding: 4px 8px;
  background: transparent;
  font-size: 11px;
}
.review-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.review-toolbar > input {
  flex: 1 1 180px;
  width: auto;
  min-width: 0;
  background: var(--input);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 9px 11px;
}
.review-toolbar label {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--muted);
  font-size: 11px;
}
.review-toolbar .dimension-select {
  width: 160px;
}
.conflict-count {
  font: 10px var(--mono);
  padding: 2px 5px;
  background: var(--input);
  border-radius: 4px;
}
.review-table {
  overflow: auto;
  flex: 1;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 9px;
}
table {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  table-layout: fixed;
  text-align: left;
}
.name-col {
  width: 28%;
}
.id-col {
  width: 11%;
}
.status-col {
  width: 34%;
}
.action-col {
  width: 27%;
}
th {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 10px 12px;
  background: var(--surface-solid);
  border-bottom: 1px solid var(--border);
  color: var(--muted);
  font-size: 10px;
  font-weight: 500;
  white-space: nowrap;
}
td {
  padding: 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
  overflow-wrap: anywhere;
}
tbody tr:last-child td {
  border-bottom: 0;
}
tbody tr:hover {
  background: color-mix(in srgb, var(--accent) 3%, transparent);
}
.name-rejected {
  background: color-mix(in srgb, var(--danger) 4%, transparent);
}
.uuid-abnormal {
  background: color-mix(in srgb, var(--warn) 3%, transparent);
}
.name-rejected td:first-child {
  box-shadow: inset 3px 0 var(--danger);
}
.uuid-abnormal td:first-child {
  box-shadow: inset 3px 0 var(--warn);
}
.preview-name {
  display: block;
  font-size: 12px;
  line-height: 1.65;
  font-weight: 500;
  white-space: pre-wrap;
}
.preview-name.escaped {
  font-family: var(--mono);
  font-size: 11px;
}
small {
  display: block;
  color: var(--muted);
  font-size: 10px;
  line-height: 1.7;
  margin-top: 4px;
}
code {
  color: var(--muted);
  font: 11px var(--mono);
  line-height: 2;
  white-space: nowrap;
}
.status-badge {
  display: inline-block;
  padding: 3px 7px;
  border-radius: 5px;
  background: color-mix(in srgb, currentColor 9%, transparent);
  font-size: 10px;
  line-height: 1.5;
}
.status-badge.existing {
  color: var(--muted);
}
.reject-action {
  display: inline-block;
  color: var(--danger);
  font-size: 11px;
  font-weight: 500;
  padding-top: 4px;
}
.uuid-choice {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  cursor: pointer;
  margin-bottom: 6px;
}
.uuid-choice input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  margin: 0;
  flex-shrink: 0;
}
.handling {
  margin-top: 3px;
}
.review-empty {
  padding: 35px 12px;
  color: var(--muted);
  text-align: center;
}
.review-pagination,
.review-pagination > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 10px;
  color: var(--muted);
}
.review-pagination button {
  padding: 5px 8px;
  font-size: 10px;
}
.review-actions {
  display: flex;
  align-items: center;
  gap: 9px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  background: var(--surface-solid);
}
.review-actions > div {
  margin-right: auto;
}
.review-actions strong {
  font-size: 12px;
  font-weight: 500;
}
.review-actions small {
  font-size: 10px;
  margin-top: 3px;
}
.primary {
  background: var(--primary);
  border-color: transparent;
  color: #fff;
}
.review-meta,
.review-stats,
.review-notices,
.review-toolbar,
.review-pagination,
.review-actions {
  flex-shrink: 0;
}
@media (max-width: 850px) {
  .import-review {
    overflow: auto;
  }
  .review-layout {
    grid-template-columns: minmax(0, 1fr);
    flex: none;
  }
  .review-sidebar {
    overflow: visible;
  }
  .review-meta {
    flex-direction: row;
    justify-content: space-between;
  }
  .review-stats {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .review-list-pane {
    height: max(440px, 55dvh);
  }
}
@media (max-width: 600px) {
  .import-review {
    gap: 10px;
  }
  .review-meta {
    font-size: 10px;
    flex-wrap: wrap;
    gap: 5px;
  }
  .review-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
  }
  .review-stat {
    padding: 8px;
    gap: 5px;
    white-space: normal;
  }
  .review-stat span {
    font-size: 10px;
    min-height: 26px;
  }
  .review-stat strong {
    font-size: 20px;
  }
  .review-notice {
    padding: 8px 10px;
  }
  .review-notice.danger {
    display: block;
  }
  .review-notice.danger b {
    margin-right: 7px;
  }
  .review-toolbar {
    flex-wrap: wrap;
    gap: 8px;
  }
  .review-toolbar > input {
    width: 100%;
  }
  .review-toolbar label {
    width: 100%;
  }
  .review-toolbar .dimension-select {
    flex: 1;
    width: auto;
  }
  .review-table {
    min-height: 0;
    flex: 1;
  }
  table,
  tbody,
  tr,
  td {
    display: block;
    width: auto;
  }
  colgroup,
  thead {
    display: none;
  }
  tbody tr {
    display: grid;
    grid-template-columns: 1fr 1fr;
    padding: 10px;
    gap: 6px 10px;
    border-bottom: 1px solid var(--border);
  }
  tbody tr:last-child {
    border-bottom: 0;
  }
  td {
    padding: 0;
    border: 0;
  }
  td:nth-child(2) {
    text-align: right;
  }
  td:nth-child(3),
  td:nth-child(4) {
    grid-column: 1 / -1;
  }
  .name-rejected td:first-child,
  .uuid-abnormal td:first-child {
    box-shadow: none;
  }
  .name-rejected {
    box-shadow: inset 3px 0 var(--danger);
  }
  .uuid-abnormal {
    box-shadow: inset 3px 0 var(--warn);
  }
  .review-actions {
    flex-wrap: wrap;
  }
  .review-actions > div {
    width: 100%;
  }
  .review-actions button {
    flex: 1;
    padding: 8px;
    font-size: 11px;
  }
}
</style>
