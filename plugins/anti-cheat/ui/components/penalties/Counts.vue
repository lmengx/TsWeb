<script setup>
import { ref, computed, onMounted } from "vue";
import { gatedRequest } from "../../utils/api.js";
import { markStyle, playerCounts, effect, stepFor } from "./model.js";
import Icon from "../../components/plans/Icon.js";
const emit = defineEmits(["adjusted"]);
const data = ref({ rows: [], policies: [], players: [] }),
  query = ref(""),
  filter = ref(""),
  error = ref(""),
  editing = ref(null),
  modal = ref(),
  count = ref(0),
  saving = ref(false),
  sort = ref(""),
  descending = ref(true),
  feedback = ref(""),
  loading = ref(true);
const url = "/api/anticheat/penalties";
async function load() {
  error.value = "";
  try {
    data.value = await gatedRequest(url + "?view=counts");
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
const columns = computed(() =>
  data.value.policies.filter((p) => !filter.value || filter.value === p.id),
);
const date = (n) =>
  new Date(n).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const next = (p, n) => effect(stepFor(p, n + 1));
const headers = computed(() => [{ id: "", name: "总次数" }, ...columns.value]);
const players = computed(() =>
  playerCounts(data.value, {
    query: query.value,
    filter: filter.value,
    sort: sort.value,
    descending: descending.value,
  }),
);
function sortBy(id) {
  descending.value = sort.value === id ? !descending.value : true;
  sort.value = id;
}
function filterBy(id) {
  filter.value = sort.value = id;
  descending.value = true;
}
const valid = computed(
  () =>
    Number.isInteger(count.value) && count.value >= 0 && count.value <= 99999,
);
function edit(c) {
  editing.value = c;
  count.value = c.count;
  feedback.value = "";
  error.value = "";
  modal.value.showModal();
}
async function submit() {
  const { player, p, count: before } = editing.value;
  if (!valid.value || saving.value || count.value === before) return;
  saving.value = true;
  try {
    const result = await gatedRequest(url, {
      method: "POST",
      json: {
        revision: data.value.revision,
        adjust: {
          player,
          account: editing.value.account,
          world: data.value.world,
          id: p.id,
          before,
          count: count.value,
        },
      },
    });
    data.value = result;
    emit("adjusted", result.revision);
    feedback.value =
      player +
      " · " +
      p.name +
      " 已从 " +
      before +
      " 次调整为 " +
      count.value +
      " 次";
    error.value = "";
    modal.value.close();
  } catch (e) {
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <div class="ac-plans gp gp-counts">
    <div class="gp-flex pc-filters">
      <label class="pc-search"
        ><Icon name="search" /><input
          type="search"
          v-model="query"
          aria-label="搜索玩家"
          placeholder="搜索玩家"
      /></label>
      <select
        :value="filter"
        @change="filterBy($event.target.value)"
        aria-label="筛选策略"
      >
        <option value="">全部策略</option>
        <option
          v-for="p in data.policies"
          :key="p.id"
          :value="p.id"
          :style="markStyle(p)"
        >
          <span class="ac-mark-label"><Icon :name="p.icon" />{{ p.name }}</span>
        </option>
      </select>
      <div class="gp-fill"></div>
      <small>{{ players.length }} 名玩家</small>
    </div>
    <div class="pc-hint" role="status">
      <Icon :name="feedback ? 'check' : 'info'" />{{
        feedback ||
        "点击表头排序，点击单项次数查看记录或调整。总次数包含全部策略，共享组只计一次。"
      }}
    </div>
    <div class="gp-alert" v-if="error && !editing">
      {{ error }} <button @click="load">重试</button>
    </div>
    <div class="gp-records">
      <table>
        <thead>
          <tr>
            <th>玩家</th>
            <th
              v-for="p in headers"
              :key="p.id"
              scope="col"
              :aria-sort="
                p.id === sort
                  ? descending
                    ? 'descending'
                    : 'ascending'
                  : undefined
              "
            >
              <button
                class="pc-sort"
                :aria-label="'按' + p.name + '排序'"
                :title="
                  p.name +
                  ' · 点击' +
                  (sort === p.id && descending ? '升序' : '降序') +
                  '排列'
                "
                @click="sortBy(p.id)"
              >
                <Icon
                  v-if="p.icon"
                  :name="p.icon"
                  :style="markStyle(p)"
                  class="pc-mark"
                />
                <span>{{ p.name }}</span>
                <Icon
                  :name="
                    p.id !== sort
                      ? 'reorder'
                      : descending
                        ? 'arrowDown'
                        : 'arrowUp'
                  "
                />
              </button>
              <small v-if="p.group" :title="p.group"
                >共享组 · {{ p.group }}</small
              >
            </th>
            <th>最近变动</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in players" :key="row.account ?? row.player">
            <th scope="row">
              <span class="pc-avatar">{{ row.player[0] }}</span
              >{{ row.player }}
            </th>
            <td class="pc-total">
              <b>{{ row.total }}</b>
            </td>
            <td v-for="c in row.cells" :key="c.p.id">
              <button
                class="pc-number"
                :style="markStyle(c.p)"
                :aria-label="
                  '编辑' +
                  row.player +
                  '的' +
                  c.p.name +
                  '次数，当前' +
                  c.count +
                  '次'
                "
                @click="edit(c)"
                :title="'编辑次数 · 下次' + next(c.p, c.count)"
                :data-kind="c.count ? c.p.id : 'empty'"
              >
                <span
                  ><b>{{ c.count }}</b> 次 <Icon name="edit"
                /></span>
                <small v-if="c.count">下次{{ next(c.p, c.count) }}</small>
              </button>
            </td>
            <td>
              <small>{{ row.last ? date(row.last) : "—" }}</small>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="pc-empty" v-if="!players.length">
        {{ loading ? "正在读取…" : "没有匹配的玩家" }}
      </p>
    </div>
    <dialog
      ref="modal"
      @close="editing = null"
      @cancel="saving && $event.preventDefault()"
    >
      <template v-if="editing">
        <div class="gp-flex">
          <span class="gp-glyph" :style="markStyle(editing.p)"
            ><Icon :name="editing.p.icon"
          /></span>
          <h2>{{ editing.player }} · {{ editing.p.name }}</h2>
          <div class="gp-fill"></div>
          <button
            class="gp-icon"
            aria-label="关闭"
            :disabled="saving"
            @click="modal.close()"
          >
            <Icon name="close" />
          </button>
        </div>
        <small
          >{{ editing.p.scope }} · {{ editing.p.period }} · 当前
          {{ editing.count }} 次</small
        >
        <form @submit.prevent="submit" :inert="saving">
          <div class="gp-flex pc-edit">
            <strong>累计次数</strong>
            <button
              type="button"
              aria-label="减少一次"
              :disabled="count <= 0"
              @click="count--"
            >
              −
            </button>
            <input
              v-model.number="count"
              type="number"
              min="0"
              max="99999"
              step="1"
              aria-label="累计次数"
              required
            />
            <button
              type="button"
              aria-label="增加一次"
              :disabled="count >= 99999"
              @click="count++"
            >
              ＋
            </button>
            <span class="gp-fill"></span
            ><button type="button" @click="count = 0" :disabled="count === 0">
              清零
            </button>
          </div>
          <div class="pc-outcome" v-if="valid">
            下次违规为第 {{ count + 1 }} 次　<strong>{{
              next(editing.p, count)
            }}</strong>
          </div>
          <div class="gp-alert" v-else>请输入 0 到 99999 的整数</div>
          <small
            >只更改累计次数，不会执行处罚或解除封禁。{{
              editing.p.group
                ? "同时影响共享组「" + editing.p.group + "」。"
                : ""
            }}</small
          >
          <p v-if="error" class="gp-alert">{{ error }}</p>
          <div class="gp-end">
            <button type="button" @click="modal.close()">取消</button
            ><button
              class="gp-primary"
              :disabled="!valid || count === editing.count || saving"
            >
              {{ saving ? "保存中…" : "保存次数" }}
            </button>
          </div>
        </form>
        <h3>违规与调整记录 <small>最近 30 条</small></h3>
        <div class="pc-history">
          <div class="gp-history" v-for="(e, i) in editing.entries" :key="i">
            <small>{{ date(e.time) }}</small
            ><span
              ><small>{{ e.source }}</small> {{ e.reason }}</span
            ><b>{{ e.action }}</b>
          </div>
          <small v-if="!editing.entries.length">暂无记录</small>
        </div>
      </template>
    </dialog>
  </div>
</template>
