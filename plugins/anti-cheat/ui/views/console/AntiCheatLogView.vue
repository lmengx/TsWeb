<script setup>
import { ref, onMounted, onUnmounted, computed, watch } from "vue";
import { useHost } from "@tsweb/client";
import { apiRequest } from "../../utils/api.js";
import { loadProjectileData } from "../../api/projectileDataApi.js";
import Loading from "../../components/Loading.vue";
import { parseItemBalance } from "../../utils/itemBalance.js";
import ItemBalanceVisual from "../../components/ItemBalanceVisual.vue";
import ActivationNotice from "../../components/ActivationNotice.vue";
import { useActivation } from "../../utils/activation.js";

// ═══════════════════════════════════════════════════════════
// 状态
// ═══════════════════════════════════════════════════════════
import ItemAuditPanel from "../../components/ItemAuditPanel.vue";
import ItemReviewPanel from "../../components/ItemReviewPanel.vue";
const props = defineProps({ initialAudit: Boolean });
const showCounts = ref(false);
const showAudit = ref(props.initialAudit);
const showReview = ref(!props.initialAudit && typeof location !== "undefined" && /[?&]tab=balance(&|$)/.test(location.hash));
const focusEvent = ref("");
const reviewLoaded = ref(showReview.value);
function selectLog(view, id = "") {
  showCounts.value = view === "counts";
  showAudit.value = view === "audit";
  showReview.value = view === "review";
  reviewLoaded.value = showReview.value || !!id;
  focusEvent.value = String(id);
}
const loading = ref(false);
const error = ref("");
const statsError = ref("");
const host = useHost();
const activation = useActivation(host);
// 世界启动后必须让闸门重新放行，否则「等待激活」只能靠刷新整页解除。
const retryActivation = () => {
  activation.reset();
  refresh();
};
const facets = ref({ players: [], categories: [] });
const facetsAvailable = ref(true);
const selectedPlayers = ref([]);
const selectedCategories = ref([]);
const playerMode = ref("include");
const categoryMode = ref("include");
const timePreset = ref("all");
const showFilterHelp = ref(false);
let logGeneration = 0, statsGeneration = 0;
let logController, statsController;

// 弹幕名称字典（前端本地 ProjectileData.json；日志只记录弹幕 ID，此处由前端转名称）
const projData = ref({ list: [], dict: {} });
const projNameById = (id) => {
  if (id === undefined || id === null || id === "" || id <= 0) return "";
  return projData.value.dict[String(id)]?.chinese || "";
};

const initProjData = async () => {
  try {
    projData.value = await loadProjectileData();
  } catch {
    /* 字典加载失败时仅显示弹幕 ID */
  }
};

const stats = ref({
  total: 0,
  today: 0,
  byCategory: {},
  byMethod: {},
  recent: [],
});

const rows = ref([]);
const expandedRows = ref(new Set());
const toggleBalance = (id) => {
  if (expandedRows.value.has(id)) expandedRows.value.delete(id);
  else expandedRows.value.add(id);
};
const total = ref(0);
const page = ref(1);
const pageSize = ref(50);
const totalPages = computed(() =>
  Math.max(1, Math.ceil(total.value / pageSize.value)),
);

// 筛选条件
const filters = ref({
  player: "",
  category: "",
  method: "",
  timeFrom: "",
  timeTo: "",
  q: "",
  hideBanned: false,
});

// 分类 / 处理方式展示映射
const categoryLabels = {
  boss: "异常 Boss 召唤",
  "map-reveal": "疑似点亮全图",
  "auto-build": "疑似自动建造",
  item: "物品违规",
  "item-balance": "物品收支异常",
  proj: "弹幕违规",
  particle: "粒子拦截",
};

const sortedFacets = (entries) => [...entries].sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
const playerTags = computed(() => sortedFacets(facets.value.players).slice(0, 5));
const categoryTags = computed(() => sortedFacets(facets.value.categories));
const hasFilters = computed(() => selectedPlayers.value.length || selectedCategories.value.length ||
  Object.values(filters.value).some(Boolean));
const balanceOnly = computed(() => categoryMode.value === "include" && selectedCategories.value.length === 1 && selectedCategories.value[0] === "item-balance");

function toggleTag(dimension, value) {
  const selected = dimension === "player" ? selectedPlayers : selectedCategories;
  selected.value = selected.value.includes(value) ? selected.value.filter(v => v !== value) : [...selected.value, value];
  search();
}
function clearTags(dimension) {
  (dimension === "player" ? selectedPlayers : selectedCategories).value = [];
  search();
}
function setMode(dimension, value) {
  (dimension === "player" ? playerMode : categoryMode).value = value;
  search();
}
function dateString(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function selectTime(preset) {
  timePreset.value = preset;
  if (preset === "custom") return;
  const end = new Date(), start = new Date(end);
  start.setDate(start.getDate() - (preset === "7d" ? 6 : preset === "30d" ? 29 : 0));
  filters.value.timeFrom = preset === "all" ? "" : dateString(start);
  filters.value.timeTo = preset === "all" ? "" : dateString(end);
  search();
}
function customTime() { timePreset.value = "custom"; search(); }

const methodLabels = {
  warn: "警告", command:"触发命令",
  log: "记录",
  kick: "踢出",
  ban: "封禁",
  drop: "丢弃",
  exempt: "豁免",
  query: "查询",
};

const categoryColor = (cat) => {
  if (cat === "item") return "#6366f1";
  if (cat === "item-balance") return "#0d9488";
  if (cat === "proj") return "#f59e0b";
  if (cat === "auto-build") return "#8b5cf6";
  if (cat === "map-reveal") return "#06b6d4";
  if (cat === "particle") return "#ec4899";
  return "#94a3b8";
};

const methodColor = (method) => {
  if (method === "ban") return "#ef4444";
  if (method === "kick") return "#f97316";
  if (method === "drop") return "#eab308";
  if (method === "exempt") return "#22c55e";
  return "#64748b";
};

const formatTime = (t) => {
  if (!t) return "";
  return t;
};

// 日志行主展示文本：分类 + 物品/弹幕 + 处理方式 + 详情
// 物品名随日志落库（ItemName）；弹幕日志只记录 ID，此处用前端 ProjectileData.json 转名称
const rowTitle = (r) => {
  if (r.category === "item-balance" && r.itemId >= 71 && r.itemId <= 74) {
    const { amount } = parseItemBalance(r);
    if (amount) return "钱币净变化 " + amount;
  }
  const parts = [];
  if (r.itemName) parts.push(`[i:${r.itemId}] ${r.itemName}`);
  if (r.projId > 0) {
    const pName = projNameById(r.projId);
    parts.push(pName ? `弹幕#${r.projId} ${pName}` : `弹幕#${r.projId}`);
  }
  if (parts.length === 0)
    parts.push(r.category === "particle" ? "粒子请求" : "检测事件");
  return parts.join(" / ");
};

// ═══════════════════════════════════════════════════════════
// 数据加载
// ═══════════════════════════════════════════════════════════
const buildQuery = () => {
  const p = new URLSearchParams();
  const f = filters.value;
  const fmtDate = (d) => {
    // date 输入已是本地日历日期，不转 UTC，避免负时区退回前一天。
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : "";
  };
  if (f.player) p.set("player", f.player);
  if (f.category) p.set("category", f.category);
  if (f.method) p.set("method", f.method);
  if (f.timeFrom) p.set("timeFrom", fmtDate(f.timeFrom) + " 00:00:00");
  if (f.timeTo) p.set("timeTo", fmtDate(f.timeTo) + " 23:59:59");
  if (f.q) p.set("q", f.q);
  if (f.hideBanned) p.set("hideBanned", "true");
  if (selectedPlayers.value.length) {
    p.set("players", JSON.stringify(selectedPlayers.value));
    p.set("playerMode", playerMode.value);
  }
  if (selectedCategories.value.length) {
    p.set("categories", JSON.stringify(selectedCategories.value));
    p.set("categoryMode", categoryMode.value);
  }
  p.set("page", page.value);
  p.set("pageSize", pageSize.value);
  return p.toString();
};

const loadLogs = async () => {
  const generation = ++logGeneration;
  logController?.abort();
  logController = new AbortController();
  if (filters.value.timeFrom && filters.value.timeTo && filters.value.timeFrom > filters.value.timeTo) {
    loading.value = false;
    error.value = "开始日期不能晚于结束日期，请调整时间范围。";
    rows.value = []; total.value = 0; facets.value = { players: [], categories: [] };
    return;
  }
  loading.value = true;
  error.value = "";
  rows.value = [];
  try {
    const res = await apiRequest(`/api/anticheat/logs?${buildQuery()}`, {
      method: "GET",
      signal: logController.signal,
    }, host);
    if (generation !== logGeneration) return;
    if (res.ok) {
      const data = await res.json();
      if (generation !== logGeneration) return;
      if (data.status === 200 || data.status === "200") {
        rows.value = data.rows || [];
        expandedRows.value.clear();
        total.value = data.total || 0;
        facetsAvailable.value = !!data.facets;
        facets.value = data.facets || { players: [], categories: [] };
        if (page.value > totalPages.value) { page.value = totalPages.value; return loadLogs(); }
      } else {
        throw new Error(data.error || "加载失败");
      }
    } else {
      throw new Error("加载失败");
    }
  } catch (e) {
    if (generation === logGeneration && e.name !== "AbortError") {
      if (!activation.note(e)) error.value = e.message;
      total.value = 0; facets.value = { players: [], categories: [] };
    }
  } finally {
    if (generation === logGeneration) loading.value = false;
  }
};

const loadStats = async () => {
  const generation = ++statsGeneration;
  statsController?.abort();
  statsController = new AbortController();
  statsError.value = "";
  try {
    const res = await apiRequest("/api/anticheat/logs/stats", {
      method: "GET",
      signal: statsController.signal,
    }, host);
    if (res.ok) {
      const data = await res.json();
      if (generation !== statsGeneration) return;
      if (data.status === 200 || data.status === "200") {
        stats.value = data;
      } else throw new Error(data.error || "概览加载失败");
    } else throw new Error("概览加载失败");
  } catch (e) {
    if (generation === statsGeneration && e.name !== "AbortError") {
      if (!activation.note(e)) statsError.value = e.message;
      stats.value = { total: 0, today: 0, byCategory: {}, byMethod: {}, recent: [] };
    }
  }
};

const search = () => {
  page.value = 1;
  loadLogs();
};
const resetFilters = () => {
  filters.value = {
    player: "",
    category: "",
    method: "",
    timeFrom: "",
    timeTo: "",
    q: "",
    hideBanned: false,
  };
  selectedPlayers.value = []; selectedCategories.value = [];
  playerMode.value = "include"; categoryMode.value = "include"; timePreset.value = "all";
  search();
};
const gotoPage = (p) => {
  page.value = p;
  loadLogs();
};

const refresh = () => {
  loadLogs();
  loadStats();
};

onMounted(() => {
  loadLogs();
  loadStats();
  initProjData();
});
watch(() => host.state.serverId, () => {
  focusEvent.value = "";
  reviewLoaded.value = showReview.value;
  rows.value = []; total.value = 0; expandedRows.value.clear();
  facets.value = { players: [], categories: [] };
  stats.value = { total: 0, today: 0, byCategory: {}, byMethod: {}, recent: [] };
  resetFilters(); loadStats();
});
onUnmounted(() => {
  logGeneration++; statsGeneration++;
  logController?.abort(); statsController?.abort();
});
</script>

<template>
  <div class="aclog-content" :class="{ 'review-mode': showReview }">
    <ActivationNotice v-if="activation.pending.value" :message="activation.message" @retry="retryActivation" />
    <nav class="log-tabs" aria-label="日志视图">
      <button :aria-pressed="!showReview && !showAudit && !showCounts" @click="selectLog('log')">违规日志</button>
      <button :aria-pressed="showReview" @click="selectLog('review')">物品收支</button>
      <button :aria-pressed="showAudit" @click="selectLog('audit')">物品流水与导出</button>
      <button v-if="$slots.counts" :aria-pressed="showCounts" @click="selectLog('counts')">违规累计</button>
    </nav>
    <ItemReviewPanel v-if="reviewLoaded" v-show="showReview" :key="host.state.serverId" @focus="selectLog('audit', $event)" />
    <slot v-if="showCounts" name="counts" />
    <ItemAuditPanel v-else-if="showAudit" :key="host.state.serverId" :initial-focus="focusEvent" />
    <template v-else-if="!showReview">
    <div v-if="error" class="flash error">{{ error }}</div>

    <section class="facet-panel" aria-label="日志筛选" :aria-busy="loading">
      <form class="filter-bar" @submit.prevent="search">
        <input v-model="filters.player" class="player-search" placeholder="玩家名" aria-label="搜索玩家名" />
        <input v-model="filters.q" class="keyword-search" placeholder="搜索物品或详情" aria-label="搜索物品或详情" />
        <div data-facet="time">
          <select :value="timePreset" aria-label="时间范围" @change="selectTime($event.target.value)">
            <option value="all">全部时间</option>
            <option value="today">今天</option>
            <option value="7d">近 7 天</option>
            <option value="30d">近 30 天</option>
            <option value="custom">自定义日期</option>
          </select>
        </div>
        <select v-model="filters.method" aria-label="处理方式" @change="search">
          <option value="">全部处理</option>
          <option value="log">记录</option>
          <option value="warn">警告</option>
          <option value="command">触发命令</option>
          <option value="kick">踢出</option>
          <option value="ban">封禁</option>
          <option value="drop">丢弃</option>
          <option value="exempt">豁免</option>
          <option value="query">查询</option>
        </select>
        <button type="submit" class="search-btn">查询</button>
        <div v-if="timePreset === 'custom'" class="custom-dates">
          <label class="date-field">从 <input v-model="filters.timeFrom" type="date" aria-label="开始日期" @change="customTime" /></label>
          <label class="date-field">至 <input v-model="filters.timeTo" type="date" aria-label="结束日期" @change="customTime" /></label>
        </div>
      </form>
      <div class="facet-row" data-facet="category">
        <strong>类型</strong>
        <div class="facet-options">
            <button v-for="tag in categoryTags" :key="tag.value" class="facet-tag" :class="{ excluded: categoryMode === 'exclude' }"
              :data-value="tag.value" :aria-pressed="selectedCategories.includes(tag.value)" @click="toggleTag('category', tag.value)">
              <span v-if="selectedCategories.includes(tag.value)" class="tag-state" aria-hidden="true">{{ categoryMode === 'exclude' ? '−' : '✓' }}</span>
              <span class="tag-name">{{ categoryLabels[tag.value] || tag.value || '未分类' }}</span><span class="tag-count">{{ tag.count }}条</span>
            </button>
            <span v-if="!categoryTags.length" class="facet-empty">{{ loading ? '正在统计…' : '当前范围没有类型日志' }}</span>
        </div>
        <div class="facet-mode">
          <button v-if="selectedCategories.length" class="clear-row" aria-label="清除类型筛选" @click="clearTags('category')">清除</button>
          <select :value="categoryMode" aria-label="类型选择方式" @change="setMode('category', $event.target.value)">
            <option value="include">只看所选</option><option value="exclude">排除所选</option>
          </select>
        </div>
      </div>
      <div class="facet-row" data-facet="player">
        <strong>玩家</strong>
        <div class="facet-options">
          <button v-for="tag in playerTags" :key="tag.value" class="facet-tag" :class="{ excluded: playerMode === 'exclude' }"
            :data-value="tag.value" :aria-pressed="selectedPlayers.includes(tag.value)" @click="toggleTag('player', tag.value)">
            <span v-if="selectedPlayers.includes(tag.value)" class="tag-state" aria-hidden="true">{{ playerMode === 'exclude' ? '−' : '✓' }}</span>
            <span class="tag-name">{{ tag.value || '未记录玩家' }}</span><span class="tag-count">{{ tag.count }}条</span>
          </button>
          <span v-if="!playerTags.length" class="facet-empty">{{ loading ? '正在统计…' : '当前范围没有玩家日志' }}</span>
        </div>
        <div class="facet-mode">
          <button v-if="selectedPlayers.length" class="clear-row" aria-label="清除玩家筛选" @click="clearTags('player')">清除</button>
          <select :value="playerMode" aria-label="玩家选择方式" @change="setMode('player', $event.target.value)">
            <option value="include">只看所选</option><option value="exclude">排除所选</option>
          </select>
        </div>
      </div>
      <div v-if="selectedPlayers.length || selectedCategories.length" class="active-selections" aria-label="已选筛选条件">
        <button v-for="name in selectedPlayers" :key="`player:${name}`" :aria-label="`取消玩家筛选：${name || '未记录玩家'}`" @click="toggleTag('player', name)">{{ playerMode === 'exclude' ? '排除玩家' : '玩家' }}：{{ name || '未记录玩家' }} ×</button>
        <button v-for="category in selectedCategories" :key="`category:${category}`" :aria-label="`取消类型筛选：${categoryLabels[category] || category || '未分类'}`" @click="toggleTag('category', category)">{{ categoryMode === 'exclude' ? '排除类型' : '类型' }}：{{ categoryLabels[category] || category || '未分类' }} ×</button>
      </div>
      <p v-if="!facetsAvailable" class="filter-warning">标签统计暂不可用，请更新游戏服反作弊插件后刷新。</p>
    </section>
    <div class="filter-status">
      <span class="result-count" role="status" aria-live="polite">{{ loading ? '正在查询…' : error ? '查询失败' : `匹配 ${total} 条日志` }}<span class="ranking-note"> · 玩家显示前 5 名</span></span>
      <div class="filter-actions">
        <label class="banned-toggle" title="隐藏当前账号或 UUID 仍在封禁期的玩家；已过期或解封的玩家仍显示。不会仅因共享 IP 而隐藏其他玩家。">
          <input v-model="filters.hideBanned" type="checkbox" @change="search" />过滤已封禁玩家
        </label>
        <button class="help-btn" :aria-expanded="showFilterHelp" aria-controls="log-filter-help" @click="showFilterHelp = !showFilterHelp">使用帮助</button>
        <button class="reset-btn" :disabled="!hasFilters" @click="resetFilters">清空筛选</button>
        <button class="refresh-btn" :disabled="loading" @click="refresh">刷新日志</button>
      </div>
    </div>
    <div v-if="showFilterHelp" id="log-filter-help" class="filter-help">
      <p>标签可多选，再次点击取消；未选标签即全部。切换「排除所选」查看其余记录，点击本行「清除」恢复该行全部。</p>
      <p>同一行任选其一，不同行同时满足。标签按条数降序排列，统计全部页，并结合时间、搜索和另一行的条件。玩家仅显示前 5 名，掉出榜单的已选项仍可在摘要中取消。</p>
      <p>标签、时间、处理方式和封禁过滤立即生效；输入搜索条件后按回车或点击「查询」。</p>
    </div>



    <p v-if="balanceOnly" class="balance-hint">
      历史收支异常仅供核查。可在「物品收支」核对来源，或到「物品流水与导出」查看原始事件。
    </p>

    <!-- ══════════ 日志表格 ══════════ -->
    <div class="table-wrap">
      <table class="aclog-table">
        <thead>
          <tr>
            <th>时间</th>
            <th>玩家</th>
            <th>分类</th>
            <th>目标</th>
            <th>处理</th>
            <th>详情</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading">
            <td colspan="6" class="td-center"><Loading size="sm" text="" /></td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="6" class="td-center">{{ error ? '日志未能加载，请调整条件或刷新重试。' : hasFilters ? '没有符合条件的日志，可取消部分筛选或重置全部。' : '暂无反作弊检测日志' }}</td>
          </tr>
          <template v-for="r in (loading || error ? [] : rows)" :key="r.id">
          <tr>
            <td class="td-time">{{ formatTime(r.time) }}</td>
            <td class="td-player">{{ r.playerName || "-" }}</td>
            <td>
              <span
                class="cat-tag"
                :style="{
                  color: categoryColor(r.category),
                  borderColor: categoryColor(r.category),
                }"
                >{{ categoryLabels[r.category] || r.category }}</span
              >
            </td>
            <td class="td-title" :title="rowTitle(r)">
              <ItemBalanceVisual v-if="r.category === 'item-balance'" :record="r" summary />
              <template v-else>{{ rowTitle(r) }}</template>
            </td>
            <td>
              <span
                class="method-tag"
                :style="{
                  color: methodColor(r.method),
                  borderColor: methodColor(r.method),
                }"
                >{{ methodLabels[r.method] || r.method }}</span
              >
            </td>
            <td class="td-detail">
              <button v-if="r.category === 'item-balance'" class="balance-toggle"
                :aria-expanded="expandedRows.has(r.id)" :aria-controls="`balance-${r.id}`" @click="toggleBalance(r.id)">
                {{ expandedRows.has(r.id) ? '收起收支图' : '展开物品详情' }}
              </button>
              <span v-else class="detail-text" :title="r.detail">{{
                r.detail || "-"
              }}</span>
            </td>
          </tr>
          <tr v-if="r.category === 'item-balance' && expandedRows.has(r.id)" :id="`balance-${r.id}`" class="balance-expanded-row">
            <td colspan="6"><ItemBalanceVisual :record="r" /></td>
          </tr>
          </template>
        </tbody>
      </table>
    </div>

    <!-- ══════════ 分页 ══════════ -->
    <div class="pager">
      <span>共 {{ total }} 条</span>
      <button :disabled="loading || !!error || page <= 1" @click="gotoPage(page - 1)">
        ‹ 上一页
      </button>
      <span class="page-info">{{ page }} / {{ totalPages }}</span>
      <button :disabled="loading || !!error || page >= totalPages" @click="gotoPage(page + 1)">
        下一页 ›
      </button>
      <select v-model="pageSize" @change="search">
        <option :value="20">20/页</option>
        <option :value="50">50/页</option>
        <option :value="100">100/页</option>
      </select>
    </div>

    <!-- 全局统计折叠展示，避免与当前筛选计数混淆。 -->
    <details class="global-stats">
    <summary>全部日志概览（不随筛选变化）</summary>
    <p v-if="statsError" class="flash error">{{ statsError }} <button class="reset-btn" @click="loadStats">重试</button></p>
    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-num">{{ stats.total || 0 }}</div>
        <div class="stat-label">累计检测</div>
      </div>
      <div class="stat-card today">
        <div class="stat-num">{{ stats.today || 0 }}</div>
        <div class="stat-label">今日检测</div>
      </div>
      <div class="stat-card item">
        <div class="stat-num">{{ stats.byCategory?.item || 0 }}</div>
        <div class="stat-label">物品违禁</div>
      </div>
      <div class="stat-card proj">
        <div class="stat-num">{{ stats.byCategory?.proj || 0 }}</div>
        <div class="stat-label">弹幕违禁</div>
      </div>
      <div class="stat-card balance">
        <div class="stat-num">{{ stats.byCategory?.["item-balance"] || 0 }}</div>
        <div class="stat-label">物品收支异常（仅记录）</div>
      </div>
      <div class="stat-card particle">
        <div class="stat-num">{{ stats.byCategory?.particle || 0 }}</div>
        <div class="stat-label">粒子拦截</div>
      </div>
      <div class="stat-card ban">
        <div class="stat-num">{{ stats.byMethod?.ban || 0 }}</div>
        <div class="stat-label">封禁</div>
      </div>
      <div class="stat-card kick">
        <div class="stat-num">{{ stats.byMethod?.kick || 0 }}</div>
        <div class="stat-label">踢出</div>
      </div>
      <div class="stat-card drop">
        <div class="stat-num">{{ stats.byMethod?.drop || 0 }}</div>
        <div class="stat-label">丢弃拦截</div>
      </div>
    </div>
    </details>
    </template>
  </div>
</template>

<style scoped>
.log-tabs {display:flex;gap:clamp(12px,2vw,24px);white-space:nowrap;overflow-x:auto;scrollbar-width:thin;border-bottom:1px solid var(--border-color);margin-bottom:16px;flex-shrink:0}
.aclog-content.review-mode {overflow:hidden;min-height:0;min-width:0;height:100%;box-sizing:border-box}
@media(max-width:768px){.aclog-content.review-mode{height:calc(100% - 56px)}}
.log-tabs button {font:inherit;font-size:14px;font-weight:600;color:var(--text-muted);padding:10px 2px 12px;border:0;border-radius:0;background:none;cursor:pointer;border-bottom:2px solid transparent}
.log-tabs button[aria-pressed=true]{color:var(--accent-primary);border-color:currentColor}
.aclog-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: auto;
  padding: 0 20px 20px;
}
.facet-panel { flex-shrink: 0; border: 1px solid var(--border-color); background: var(--bg-card); border-radius: 10px; overflow: hidden; }
.facet-options, .active-selections { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.filter-help, .facet-empty { font-size: 0.78rem; color: var(--text-muted); line-height: 1.65; }
.filter-help { margin: 0 0 12px; padding: 10px 14px; border-left: 2px solid var(--accent-primary); background: var(--bg-card); }
.filter-help p { margin: 0; }
.filter-help p + p { margin-top: 5px; }
.facet-row { display: flex; align-items: flex-start; gap: 10px; padding: 10px 14px; border-top: 1px solid var(--border-color); }
.facet-row > strong { flex: 0 0 32px; padding-top: 5px; color: var(--text-muted); font-size: 0.78rem; font-weight: 400; }
.facet-options { flex: 1; min-width: 0; }
.facet-tag, .active-selections button { cursor: pointer; font: inherit; font-size: 0.78rem; border: 1px solid transparent; color: var(--text-secondary); background: var(--bg-tertiary); border-radius: 6px; padding: 5px 9px; }
.facet-tag { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 30px; text-align: left; }
.tag-name { overflow-wrap: anywhere; }
.tag-count { white-space: nowrap; opacity: 0.8; font-variant-numeric: tabular-nums; font-size: 0.72rem; }
.tag-state { font-size: 0.72rem; opacity: 0.8; }
.facet-tag[aria-pressed="true"] { background: color-mix(in srgb, var(--accent-primary) 13%, var(--bg-card)); border-color: var(--accent-primary); color: var(--accent-primary); }
.facet-tag.excluded[aria-pressed="true"] { background: color-mix(in srgb, #b45309 12%, var(--bg-card)); border-color: #b45309; color: var(--text-primary); }
.facet-mode { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.facet-mode select { color: var(--text-muted); background: var(--bg-card); border: 0; border-radius: 5px; padding: 5px 3px; font: inherit; font-size: 0.75rem; cursor: pointer; max-width: 100%; }
.clear-row, .help-btn { border: 0; background: transparent; color: var(--accent-primary); font: inherit; font-size: 0.75rem; cursor: pointer; padding: 5px 0; white-space: nowrap; }
.facet-tag:hover, .active-selections button:hover { background: var(--bg-hover); }
.facet-panel :focus-visible, .filter-status :focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.active-selections { padding: 0 14px 10px; color: var(--text-muted); font-size: 0.75rem; }
.active-selections button { padding: 3px 8px; font-size: 0.72rem; color: var(--accent-primary); background: color-mix(in srgb, var(--accent-primary) 10%, var(--bg-card)); overflow-wrap: anywhere; max-width: 100%; text-align: left; }
.filter-status { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 10px 0; flex-shrink: 0; }
.filter-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.banned-toggle, .date-field { display: inline-flex; align-items: center; gap: 6px; color: var(--text-secondary); font-size: 0.78rem; }
.banned-toggle { cursor: pointer; }
.banned-toggle input { accent-color: var(--accent-primary); width: 14px; height: 14px; margin: 0; }
.date-field input { color: var(--text-primary); background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; padding: 6px 8px; font: inherit; min-width: 0; }
.custom-dates { display: flex; flex-wrap: wrap; gap: 8px 16px; flex-basis: 100%; padding-top: 3px; }
.filter-warning { color: var(--text-secondary); font-size: 0.78rem; margin: 0; padding: 8px 14px; }
.global-stats { margin-top: 14px; flex-shrink: 0; }
.global-stats summary { cursor: pointer; color: var(--text-muted); font-size: 0.82rem; padding: 6px 0; }
.global-stats .stat-grid { margin-top: 10px; }
.result-count { color: var(--text-secondary); font-size: 0.78rem; }
.ranking-note { color: var(--text-muted); }
.flash.error {
  padding: 10px 14px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.12);
  color: #ef4444;
  margin-bottom: 12px;
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
.stat-card {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 12px;
  padding: 14px;
  text-align: center;
}
.stat-num {
  font-size: 1.5rem;
  font-weight: 800;
  color: var(--accent-primary);
}
.stat-card.today .stat-num {
  color: #22c55e;
}
.stat-card.item .stat-num {
  color: #6366f1;
}
.stat-card.proj .stat-num {
  color: #f59e0b;
}
.stat-card.balance .stat-num { color: #0d9488; }
.balance-hint { margin: 0 0 12px; color: var(--text-muted); font-size: 0.85rem; line-height: 1.6; }
.balance-toggle { cursor: pointer; color: var(--accent-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 7px 12px; background: var(--bg-tertiary); white-space: nowrap; font: inherit; }
.balance-expanded-row > td { background: var(--bg-card); }
.stat-card.particle .stat-num {
  color: #ec4899;
}
.stat-card.ban .stat-num {
  color: #ef4444;
}
.stat-card.kick .stat-num {
  color: #f97316;
}
.stat-card.drop .stat-num {
  color: #eab308;
}
.stat-label {
  font-size: 0.76rem;
  color: var(--text-muted);
  margin-top: 4px;
}

.filter-bar {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  padding: 12px 14px;
  margin: 0;
}
.filter-bar select,
.filter-bar input {
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 0.78rem;
  min-width: 0;
}
.filter-bar input[type="date"] {
  width: 140px;
}
.filter-bar .player-search {
  width: 110px;
}
.filter-bar .keyword-search {
  width: 170px;
  flex: 1;
}
.search-btn {
  background: var(--accent-primary);
  color: #fff;
  border: none;
  padding: 7px 14px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 0.78rem;
}
.reset-btn {
  background: transparent;
  border: 0;
  color: var(--accent-primary);
  padding: 5px 0;
  border-radius: 8px;
  cursor: pointer;
  font-size: 0.75rem;
}
.reset-btn:disabled { opacity: 0.45; cursor: default; }
.refresh-btn {
  background: transparent;
  border: 1px solid var(--border-color);
  color: var(--text-secondary);
  padding: 5px 10px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 0.75rem;
}

.table-wrap {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 12px;
  overflow: auto;
  flex: 1;
}
.aclog-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.84rem;
}
.aclog-table th {
  text-align: left;
  padding: 10px 12px;
  color: var(--text-muted);
  font-weight: 600;
  border-bottom: 1px solid var(--border-color);
  position: sticky;
  top: 0;
  background: var(--bg-card);
  white-space: nowrap;
}
.aclog-table td {
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-color);
  color: var(--text-primary);
  vertical-align: top;
}
.aclog-table tr:hover td {
  background: var(--bg-hover);
}
.td-center {
  text-align: center;
  color: var(--text-muted);
  padding: 30px !important;
}
.td-time {
  white-space: nowrap;
  font-size: 0.78rem;
  color: var(--text-muted);
}
.td-player {
  white-space: nowrap;
  font-weight: 600;
}
.cat-tag {
  border: 1px solid;
  border-radius: 20px;
  padding: 1px 9px;
  font-size: 0.72rem;
  font-weight: 700;
  white-space: nowrap;
}
.method-tag {
  border: 1px solid;
  border-radius: 20px;
  padding: 1px 9px;
  font-size: 0.72rem;
  font-weight: 700;
  white-space: nowrap;
}
.td-title {
  max-width: 200px;
}
.td-title,
.detail-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.detail-text {
  font-family: monospace;
  font-size: 0.75rem;
  color: var(--text-muted);
  display: block;
  max-width: 280px;
}

.pager {
  display: flex;
  align-items: center;
  gap: 10px;
  justify-content: flex-end;
  margin-top: 12px;
  font-size: 0.85rem;
  color: var(--text-muted);
}
.pager button {
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  padding: 6px 12px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 0.82rem;
}
.pager button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.pager select {
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  padding: 5px 8px;
  border-radius: 7px;
}
@media (max-width: 640px) {
  .aclog-content { padding: 0 10px 14px; }
  .facet-row { flex-wrap: wrap; gap: 7px; padding: 10px; }
  .facet-row > strong { flex-basis: 100%; padding: 0; }
  .facet-options { flex-basis: 100%; }
  .facet-mode { flex-basis: 100%; justify-content: flex-end; }
  .filter-status { gap: 8px; }
  .filter-actions { gap: 8px 12px; }
  .ranking-note { display: none; }
  .filter-bar { padding: 10px; }
  .filter-bar .keyword-search { flex-basis: 100%; order: -1; }
  .filter-bar .player-search { flex: 1; width: 100px; }
  .filter-bar input, .filter-bar select { font-size: 16px; max-width: 100%; }
  .custom-dates .date-field { flex: 1; min-width: 0; }
  .custom-dates input { width: 100%; }
  .pager { flex-wrap: wrap; justify-content: flex-start; }
}
@media (max-width: 420px) {
  .custom-dates { flex-direction: column; align-items: stretch; }
  .custom-dates .date-field { flex: none; display: grid; grid-template-columns: 16px minmax(0, 1fr); }
  .filter-bar .custom-dates input { width: 100%; box-sizing: border-box; }
}
@media (pointer: coarse) {
  .facet-tag, .facet-mode select, .clear-row, .help-btn, .banned-toggle, .filter-actions button { min-height: 44px; }
}
</style>
