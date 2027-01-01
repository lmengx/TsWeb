<script setup>
import { computed, onUnmounted, ref, shallowRef, watch } from "vue";
import { useHost, UiModal, useDirtyGuard } from "@tsweb/client";
import { invalidStack } from "./slots.js";
import ChestGrid from "./ChestGrid.vue";
import Editor from "./Editor.vue";
import { icon, prefix } from "./items.js";

const host = useHost();
const catalog = shallowRef(null),
  dictionary = shallowRef({});
const loading = ref(false),
  waiting = ref(""),
  saving = ref(false),
  error = ref(""),
  message = ref("");
const query = ref(""),
  tab = ref("reward"),
  page = ref(0),
  selected = ref("");
const dialog = ref(""),
  target = shallowRef(null),
  draft = ref([]),
  problem = ref("");
const size = 7;
let controller,
  revision = 0;
const rows = computed(() => catalog.value?.rows || []);
const total = computed(() => rows.value.filter((r) => r.registered).length);
const available = computed(() => rows.value.filter((r) => r.eligible).length);
const claims = computed(() => rows.value.reduce((n, r) => n + r.claims, 0));
const itemName = (id) => dictionary.value.dict?.[id]?.chinese || "#" + id;
const title = (r) => r.name || (r.drop ? itemName(r.drop) : "箱子已缺失");
const key = (r) => r.x + "," + r.y;
const result = computed(() => {
  const pair = query.value.trim().match(/^(\d+)\s*[,，\s]\s*(\d+)$/);
  if (pair)
    return rows.value.filter(
      (r) =>
        r.registered === (tab.value === "reward") &&
        r.x === Number(pair[1]) &&
        r.y === Number(pair[2]),
    );
  const words = query.value
    .trim()
    .toLowerCase()
    .split(/[，,\s]+/)
    .filter(Boolean);
  return rows.value.filter(
    (r) =>
      r.registered === (tab.value === "reward") &&
      (!words.length ||
        words.every((w) =>
          [
            title(r),
            key(r),
            ...r.items.map((i) => itemName(i.id) + " #" + i.id),
          ]
            .join(" ")
            .toLowerCase()
            .includes(w),
        )),
  );
});
const pages = computed(() =>
  Math.max(1, Math.ceil(result.value.length / size)),
);
const visible = computed(() =>
  result.value.slice(page.value * size, (page.value + 1) * size),
);
const current = computed(
  () =>
    visible.value.find((r) => key(r) === selected.value) || visible.value[0],
);
const selectedSlot = ref(0);
watch(current, (row) => {
  selectedSlot.value = row?.items[0]?.slot ?? 0;
});
const chosen = computed(() =>
  current.value?.items.find((i) => i.slot === selectedSlot.value),
);
const invalidDraft = computed(
  () =>
    !draft.value.length ||
    draft.value.length > 40 ||
    draft.value.some(invalidStack),
);
const editing = computed(() => ["edit", "add"].includes(dialog.value));
const actions = {
  init: "全图初始化",
  clear: "清空奖励箱",
  remove: "移除奖励箱",
  add: "设为奖励箱",
  edit: "编辑奖励",
};
watch(
  [query, tab],
  () => {
    page.value = 0;
    selected.value = "";
  },
  { flush: "sync" },
);
useDirtyGuard(
  () =>
    saving.value ||
    (editing.value &&
      JSON.stringify(draft.value) !== JSON.stringify(target.value?.items)),
);

const assets = new AbortController();
fetch("/plugins/data-items/client/ID.json", { signal: assets.signal })
  .then((r) => r.json())
  .then((d) => (dictionary.value = d))
  .catch(() => {});
function reset() {
  dialog.value = "";
  target.value = null;
  problem.value = "";
  draft.value = [];
}
async function readCatalog(signal) {
  const pauses = [600, 1200, 2200, 4000, 6000, 8000, 8000];
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await host.api("/api/reward-chest", { signal });
    } catch (e) {
      if (signal.aborted || !e.pending || attempt >= pauses.length) throw e;
      waiting.value = e.message;
      await new Promise((resolve) => {
        const timer = setTimeout(done, pauses[attempt]);
        function done() {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        }
        signal.addEventListener("abort", done, { once: true });
      });
    }
  }
}
async function load(focus = "", mode = "") {
  const round = ++revision;
  controller?.abort();
  controller = new AbortController();
  error.value = "";
  waiting.value = "";
  if (!host.state.serverId) {
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const data = await readCatalog(controller.signal);
    if (round !== revision) return;
    const first = !catalog.value || catalog.value.world !== data.world;
    catalog.value = data;
    if (first || mode) {
      query.value = "";
      tab.value = mode || (total.value ? "reward" : "normal");
      page.value = 0;
    }
    if (focus) {
      selected.value = focus;
      page.value = Math.max(
        0,
        Math.floor(result.value.findIndex((r) => key(r) === focus) / size),
      );
    } else page.value = Math.min(page.value, pages.value - 1);
  } catch (e) {
    if (round === revision) {
      error.value = e.message + (e.pending ? "请在就绪后点击刷新。" : "");
      catalog.value = null;
    }
  } finally {
    if (round === revision) loading.value = false;
  }
}
watch(
  () => host.state.serverId,
  () => {
    reset();
    saving.value = false;
    message.value = "";
    catalog.value = null;
    selected.value = "";
    query.value = "";
    load();
  },
  { immediate: true, flush: "sync" },
);
onUnmounted(() => {
  revision++;
  controller?.abort();
  assets.abort();
});

function open(action) {
  message.value = "";
  problem.value = "";
  target.value = current.value;
  draft.value = target.value?.items.map((i) => ({ ...i })) || [];
  dialog.value = action;
}
async function submit() {
  if (saving.value || loading.value || (editing.value && invalidDraft.value))
    return;
  const action = dialog.value,
    data = catalog.value,
    row = target.value,
    round = revision;
  const bulk = action === "init" || action === "clear";
  const json = {
    action,
    world: data.world,
    version: bulk ? data[action] : row.version,
  };
  if (!bulk) Object.assign(json, { x: row.x, y: row.y });
  if (editing.value) json.items = draft.value;
  saving.value = true;
  problem.value = "";
  try {
    const reply = await host.api("/api/reward-chest", {
      method: "POST",
      json,
      signal: controller.signal,
    });
    if (round !== revision) return;
    reset();
    saving.value = false;
    message.value = {
      add: "已设为奖励箱",
      edit: "已保存奖励，原有领取记录已保留",
      remove: "已恢复为普通箱",
      init: "已新增 " + reply.count + " 个奖励箱",
      clear: "已清空 " + reply.count + " 个奖励箱",
    }[action];
    await load(
      bulk ? "" : key(row),
      action === "remove" || action === "clear" ? "normal" : "reward",
    );
  } catch (e) {
    if (round === revision) problem.value = e.message;
  } finally {
    if (round === revision) saving.value = false;
  }
}
</script>

<template>
  <section class="reward">
    <header class="head">
      <div>
        <h1>奖励箱</h1>
        <div class="meta" v-if="catalog">
          <span>{{ catalog.name }}</span> · 每个账号每箱可领一次 · 累计领取
          {{ claims }} 次
        </div>
      </div>
      <div class="tools">
        <button
          :disabled="!host.state.serverId || loading"
          @click="
            message = '';
            load();
          "
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.3-5.7L20 9m0-6v6h-6" /></svg
          >刷新
        </button>
        <button
          class="remove"
          :disabled="!total || loading"
          @click="open('clear')"
        >
          清空奖励箱
        </button>
        <button
          class="batch"
          :disabled="!available || loading"
          @click="open('init')"
        >
          全图初始化<span v-if="available"> · {{ available }}</span>
        </button>
      </div>
    </header>
    <p v-if="message" class="success" role="status">{{ message }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p class="empty" v-else-if="!host.state.serverId">请先选择服务器</p>
    <div class="empty" role="status" v-else-if="loading">
      {{ waiting ? waiting + "正在自动重试…" : "正在读取当前世界的宝箱…" }}
    </div>
    <div v-else-if="catalog" class="layout">
      <div class="catalog panel">
        <div class="tabs">
          <button
            v-for="(count, id) in {
              reward: total,
              normal: rows.length - total,
            }"
            :key="id"
            :aria-pressed="tab === id"
            @click="tab = id"
          >
            {{ id === "reward" ? "奖励箱" : "普通箱" }} <span>{{ count }}</span>
          </button>
        </div>
        <div class="search-box">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10" cy="10" r="7" />
            <path d="m15 15 6 6" />
          </svg>
          <input
            class="search"
            type="search"
            v-model="query"
            aria-label="搜索宝箱"
            placeholder="搜索箱名、物品或坐标 X,Y"
          />
        </div>
        <div class="list" :key="tab + page + query">
          <button
            class="entry"
            v-for="r in visible"
            :key="key(r)"
            :aria-pressed="r === current"
            @click="selected = key(r)"
          >
            <span class="sprite"
              ><img v-if="r.drop" :src="icon(r.drop)" alt=""
            /></span>
            <span class="identity"
              ><b>{{ title(r) }}</b
              ><small>X {{ r.x }}　Y {{ r.y }}</small></span
            >
            <span
              class="tag"
              :class="{ warn: !r.drop || r.busy || r.locked }"
              >{{
                !r.drop
                  ? "缺失"
                  : r.busy
                    ? "使用中"
                    : r.locked
                      ? "未解锁"
                      : r.registered
                        ? r.claims + " 人已领"
                        : r.items.length
                          ? r.items.length + " 组"
                          : "空箱"
              }}</span
            >
          </button>
        </div>
        <div v-if="!visible.length" class="empty">
          {{
            query
              ? "没有匹配的箱子"
              : tab === "reward"
                ? "暂未设置奖励箱"
                : "没有普通箱"
          }}
        </div>
        <footer class="pager">
          <span>共 {{ result.length }} 个箱子</span>
          <button :disabled="page === 0" @click="page--">上一页</button
          >{{ page + 1 }} / {{ pages }}
          <button :disabled="page + 1 >= pages" @click="page++">下一页</button>
        </footer>
      </div>
      <div v-if="current" class="detail panel">
        <div class="summary">
          <span class="sprite large"
            ><img v-if="current.drop" :src="icon(current.drop)" alt=""
          /></span>
          <div class="identity">
            <h2>{{ title(current) }}</h2>
            <small>X {{ current.x }}　Y {{ current.y }}</small>
          </div>
          <span class="badge" :class="{ active: current.registered }">{{
            current.registered ? "奖励箱" : "普通箱"
          }}</span>
        </div>
        <p v-if="!current.drop" class="warn">
          这个坐标的箱子已不存在，可移除登记。
        </p>
        <p v-else-if="current.busy" class="warn">
          有玩家正在使用此箱，请在关闭后刷新。
        </p>
        <p v-else-if="current.locked" class="warn">
          此箱仍上锁，玩家需先在游戏中解锁。
        </p>
        <p class="warn" v-if="current.legacy">
          旧版未保存格位，已按原箱推算。请核对位置并保存。
        </p>
        <div class="sub">
          <h3>
            {{ current.registered ? "每人可领" : "箱内物品" }}
            <span>{{ current.items.length }} / {{ current.capacity }} 格</span>
          </h3>
          <span v-if="current.registered"
            >{{ current.claims }} 个账号已领取</span
          >
          <span v-else>点击格子查看物品</span>
        </div>
        <ChestGrid
          :items="current.items"
          :capacity="current.capacity"
          :dictionary="dictionary"
          :selected="selectedSlot"
          @select="selectedSlot = $event"
        />
        <div class="inspect" aria-live="polite">
          <div class="item">
            <span class="sprite" v-if="chosen"
              ><img :src="icon(chosen.id)" alt=""
            /></span>
            <div class="identity">
              <b v-if="chosen"
                >{{ chosen.prefix ? prefix(chosen.prefix) + " " : ""
                }}{{ itemName(chosen.id) }} × {{ chosen.stack }}</b
              >
              <b v-else>{{
                current.items.length ? "空格" : "空箱，可在设置奖励时添加物品"
              }}</b>
              <small
                >第 {{ selectedSlot + 1 }} 格
                <template v-if="chosen"> · #{{ chosen.id }}</template></small
              >
            </div>
          </div>
          <button
            class="quick"
            type="button"
            :disabled="
              !current.drop ||
              current.busy ||
              (!chosen && current.items.length >= 40)
            "
            @click="open(current.registered ? 'edit' : 'add')"
          >
            {{ chosen ? "编辑此格" : "添加物品" }}
          </button>
          <div class="extra" v-if="current.drop">
            <img :src="icon(current.drop)" alt="" />
            <div class="identity">
              <small>额外附送</small><b>{{ itemName(current.drop) }} × 1</b>
            </div>
          </div>
        </div>
        <footer class="operation">
          <span>{{
            current.registered
              ? "领取不消耗箱内物品。"
              : "设为奖励箱后，玩家开箱将直接领取奖励。"
          }}</span>
          <div class="tools">
            <button
              v-if="current.registered"
              class="remove"
              @click="open('remove')"
            >
              移除登记
            </button>
            <button
              class="primary"
              :disabled="!current.drop || current.busy"
              @click="open(current.registered ? 'edit' : 'add')"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z" />
              </svg>
              {{ current.registered ? "编辑奖励" : "设为奖励箱" }}
            </button>
          </div>
        </footer>
      </div>
      <div v-else class="panel empty">
        <img :src="icon(306)" width="36" alt="" />
        <h2>
          {{
            query
              ? "未找到匹配的宝箱"
              : rows.length
                ? "请选择宝箱"
                : "当前世界没有宝箱"
          }}
        </h2>
        <button v-if="query" @click="query = ''">清除搜索</button>
        <button
          v-else-if="rows.length"
          @click="tab = tab === 'normal' ? 'reward' : 'normal'"
        >
          {{ tab === "normal" ? "查看奖励箱" : "从普通箱添加" }}
        </button>
      </div>
    </div>
    <UiModal
      v-if="dialog"
      :title="actions[dialog] + ' · ' + catalog.name"
      :close-on-backdrop="!editing && !saving"
      @close="!saving && reset()"
    >
      <form class="confirm" @submit.prevent="submit">
        <Editor
          v-if="editing"
          v-model="draft"
          :dictionary="dictionary"
          :row="target"
          :initial-slot="selectedSlot"
          :disabled="saving"
        />
        <template v-else-if="dialog === 'init'">
          <p>
            将当前世界的
            <strong>{{ available }} 个非空普通箱</strong>
            设为奖励箱。跳过空箱、使用中的箱子和已登记的奖励箱，保留已有领取记录。
          </p>
          <p class="warn">
            建议仅在新地图使用。无法区分玩家私箱和自然生成的宝箱，私箱内容也会成为所有玩家可领取的奖励。此操作包含搜索结果之外的箱子。
          </p>
        </template>
        <p v-else-if="dialog === 'clear'">
          移除该世界全部
          <strong>{{ total }} 个奖励箱</strong>
          及领取记录，包括当前筛选之外的箱子。原箱不变，重新登记后所有账号都能再领一次。
        </p>
        <p v-else>
          将
          <strong>{{ title(target) }}（{{ key(target) }}）</strong>
          恢复为普通箱并删除领取记录。原箱不变，重新登记后所有账号都能再领一次。
        </p>
        <p v-if="problem" role="alert" class="error">{{ problem }}</p>
        <footer class="tools">
          <button type="button" :disabled="saving" @click="reset">取消</button>
          <button
            :class="editing || dialog === 'init' ? 'primary' : 'danger'"
            :disabled="saving || (editing && invalidDraft)"
          >
            {{
              saving
                ? "正在提交…"
                : dialog === "edit"
                  ? "保存奖励"
                  : dialog === "add"
                    ? "确认添加"
                    : "确认" + actions[dialog]
            }}
          </button>
        </footer>
      </form>
    </UiModal>
  </section>
</template>

<style scoped src="./reward.css"></style>
