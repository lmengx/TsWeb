<script setup>
import { encryptLoginPassword } from "../../../client/core/login-crypto.js";
import {
  ref,
  computed,
  watch,
  onMounted,
  onBeforeUnmount,
  nextTick,
} from "vue";
import Loading from "./Loading.vue";
const rounds = ref([]),
  currentId = ref(""),
  me = ref(null);
const loading = ref(true),
  busy = ref(false),
  error = ref(""),
  notice = ref("");
const loginAvailable = ref(false),
  showLogin = ref(false),
  account = ref(""),
  password = ref("");
const proposal = ref(""),
  anonymous = ref(false),
  selectedOption = ref(""),
  now = ref(Date.now());
const controller = new AbortController();
let disposed = false,
  generation = 0,
  timer,
  refreshTimer;
const current = computed(
  () => rounds.value.find((r) => r.id === currentId.value) || rounds.value[0],
);
const isEnded = computed(
  () =>
    !!current.value &&
    (current.value.status !== "open" ||
      current.value.archived ||
      (current.value.endAt &&
        new Date(current.value.endAt).getTime() <= now.value)),
);
const totalVotes = computed(() =>
  (current.value?.options || []).reduce((n, o) => n + Number(o.votes || 0), 0),
);
const deadlineLabel = computed(() => {
  const r = current.value;
  if (isEnded.value) return r?.endAt ? fmtTime(r.endAt) + " 截止" : "最终结果";
  if (!r?.endAt) return "长期开放";
  const minutes = Math.ceil((new Date(r.endAt).getTime() - now.value) / 60000);
  return minutes < 60
    ? `还剩 ${minutes} 分钟`
    : minutes < 1440
      ? `还剩 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
      : `${Math.floor(minutes / 1440)} 天后截止`;
});
const isWinner = (o) =>
  isEnded.value &&
  Number(o.score) > 0 &&
  Number(o.score) ===
    Math.max(...current.value.options.map((x) => Number(x.score) || 0));
const canParticipate = computed(
  () => !!me.value && !isEnded.value && !busy.value,
);
/**
 * 独立投票页的传输层。本页由 /vote 直接挂载（createApp(Voting)，不在宿主 Web 壳里，拿不到 host），
 * 所以这里自己走 fetch 而不是 host.api。
 *
 * 方法**不推导**：每个调用点自己写明 method（GET/POST），漏写就抛错。
 * 旧签名 `api(url, json, method = json === undefined ? 'GET' : 'POST')` 会把「给了 json 就发 POST」
 * 藏进包装层，调用点看不出自己发的是什么方法 —— 与宿主 api() 契约闸门守的是同一类静默失效。
 */
async function api(url, { method, json } = {}) {
  if (!method) throw new Error("内部错误：投票页请求缺少 method");
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    signal: controller.signal,
    headers: json === undefined ? {} : { "Content-Type": "application/json" },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401) {
      me.value = null;
      rounds.value.forEach((r) => {
        delete r.my;
      });
    }
    throw new Error(data.error || "请求失败，请重试");
  }
  return data;
}
async function refresh(silent = false) {
  const version = ++generation;
  if (!silent) loading.value = true;
  try {
    const result = await api("/api/vote/rounds", { method: "GET" });
    let list = result.rounds;
    if (me.value) {
      try {
        list = (await api("/api/vote/rounds/mine", { method: "GET" })).rounds;
      } catch (e) {
        if (me.value) throw e;
      }
    }
    if (disposed || version !== generation) return;
    rounds.value = list;
    loginAvailable.value = result.loginAvailable;
    if (!list.some((r) => r.id === currentId.value))
      currentId.value = list[0]?.id || "";
  } catch (e) {
    if (!disposed && version === generation && e.name !== "AbortError")
      error.value = e.message;
  } finally {
    if (version === generation) loading.value = false;
  }
}
async function login() {
  busy.value = true;
  error.value = "";
  try {
    const keyData = await api("/api/vote/player/key", { method: "GET" });
    const encryptedPassword = await encryptLoginPassword(keyData.publicKey, password.value);
    if (disposed) return;
    const result = await api("/api/vote/player/login", {
      method: "POST",
      json: {
        account: account.value,
        keyId: keyData.keyId,
        encryptedPassword,
      },
    });
    if (disposed) return;
    me.value = result.player;
    password.value = "";
    showLogin.value = false;
    await refresh(true);
  } catch (e) {
    if (!disposed && e.name !== "AbortError") error.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function logout() {
  busy.value = true;
  try {
    await api("/api/vote/player/logout", { method: "POST", json: {} });
    me.value = null;
    selectedOption.value = "";
    await refresh(true);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function cast(option) {
  if (
    !canParticipate.value ||
    !current.value.my?.votesLeft ||
    current.value.my.votedOptions.includes(option.id) ||
    current.value.my.weight == null
  )
    return;
  if (selectedOption.value !== option.id) {
    selectedOption.value = option.id;
    return;
  }
  busy.value = true;
  error.value = "";
  generation++;
  const roundId = current.value.id;
  try {
    const result = await api(
      `/api/vote/rounds/${encodeURIComponent(roundId)}/cast`,
      { method: "POST", json: { optionId: option.id } },
    );
    if (disposed) return;
    const round = rounds.value.find((r) => r.id === roundId);
    const local = round?.options.find((o) => o.id === option.id);
    if (local) {
      local.votes++;
      local.score = Math.round((local.score + result.vote.weight) * 100) / 100;
    }
    if (round) round.my = { ...round.my, ...result.state };
    notice.value = `投票成功，本票 ${result.vote.weight} 分`;
    selectedOption.value = "";
    await refresh(true);
  } catch (e) {
    if (!disposed && e.name !== "AbortError") {
      await refresh(true);
      error.value = e.message;
    }
  } finally {
    busy.value = false;
  }
}
async function propose() {
  if (!canParticipate.value || !canPropose.value || !proposal.value.trim())
    return;
  busy.value = true;
  error.value = "";
  generation++;
  try {
    const result = await api(
      `/api/vote/rounds/${encodeURIComponent(current.value.id)}/propose`,
      {
        method: "POST",
        json: { text: proposal.value, anonymous: anonymous.value },
      },
    );
    if (disposed) return;
    if (!result.existing && result.option) {
      const round = current.value;
      if (!round.options.some((o) => o.id === result.option.id))
        round.options.push({ ...result.option, score: 0, votes: 0 });
      if (round.my) {
        round.my.myProposals = (round.my.myProposals || 0) + 1;
        round.my.proposalsLeft = Math.max(0, round.my.proposalsLeft - 1);
      }
    }
    justProposedId.value = result.option?.id || null;
    schedule(() => {
      justProposedId.value = null;
    }, 2800);
    proposal.value = "";
    anonymous.value = false;
    notice.value = result.existing
      ? "相同选项已存在，可直接参与投票"
      : "提案已加入选项";
    await refresh(true);
  } catch (e) {
    if (!disposed && e.name !== "AbortError") error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function select(round) {
  currentId.value = round.id;
  selectedOption.value = "";
  proposal.value = "";
  error.value = "";
  notice.value = "";
}
const focus = () => {
  if (!busy.value) refresh(true);
};

const activeRounds = rounds,
  currentRound = current,
  proposalText = proposal,
  proposalAnon = anonymous;
const voteError = error,
  selectedId = selectedOption,
  loginLoading = busy,
  loginError = error;
const isLoggedIn = computed(() => !!me.value);
const showFloating = computed(() => rounds.value.length > 1);
const bodyEl = ref(null),
  loginDialog = ref(null);
let previousLoginFocus;
watch(showLogin, async (open) => {
  if (open) {
    previousLoginFocus = document.activeElement;
    await nextTick();
    loginDialog.value?.querySelector("input")?.focus();
  } else previousLoginFocus?.isConnected && previousLoginFocus.focus();
});
function loginKey(event) {
  if (event.key !== "Tab" || !showLogin.value) return;
  const items = [...loginDialog.value.querySelectorAll("button,input")].filter(
    (el) => !el.disabled,
  );
  const first = items[0],
    last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
const justProposedId = ref(null);
const pendingTimers = new Set(),
  pendingFrames = new Set();
const reducedMotion = () =>
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
function schedule(fn, ms) {
  const id = setTimeout(
    () => {
      pendingTimers.delete(id);
      if (!disposed) fn();
    },
    reducedMotion() ? 0 : ms,
  );
  pendingTimers.add(id);
  return id;
}
function animateFrame(fn) {
  const id = requestAnimationFrame(() => {
    pendingFrames.delete(id);
    if (!disposed) fn();
  });
  pendingFrames.add(id);
}
function selectRound(id) {
  const round = rounds.value.find((r) => r.id === id);
  if (round && !busy.value) select(round);
}
function toggleSelect(roundId, optionId) {
  const option = current.value?.options.find((o) => o.id === optionId);
  if (current.value?.id === roundId && option) return cast(option);
}
function submitProposal(roundId) {
  if (
    current.value?.id === roundId &&
    canPropose.value &&
    !busy.value &&
    proposal.value.trim()
  )
    return propose();
}
const previousLogout = window.playerLogout;
window.playerLogout = logout;
let expiredNotified = "";
function tick() {
  now.value = Date.now();
  if (
    countdown.value?.expired &&
    expiredNotified !== current.value?.id &&
    !busy.value
  ) {
    expiredNotified = current.value.id;
    refresh(true);
  } else if (!countdown.value?.expired) expiredNotified = "";
}
const fmtTime = (t) =>
  t ? new Date(t).toLocaleString("zh-CN", { hour12: false }) : "长期有效";

const pct = (option, options) => {
  const total = options.reduce((s, o) => s + (Number(o.score) || 0), 0);
  if (total <= 0) return "0%";
  return ((Number(option.score || 0) / total) * 100).toFixed(1) + "%";
};

const canVote = (r, o) => {
  if (
    busy.value ||
    isEnded.value ||
    r.status !== "open" ||
    !r.my ||
    r.my.weight == null
  )
    return false;
  if (r.my.votedOptions.includes(o.id)) return false;
  return r.my.votesLeft > 0;
};

/**
 * 提案者标签文案：QQ 身份优先显示「昵称：QQ号」，昵称为空（或昵称就是号码本身）时只显示 QQ 号，
 * 避免出现「123456：123456」这种重复；该 QQ 已绑定游戏角色时再补上角色名。
 * 网页登录等非 QQ 身份的 proposerQq 为空串，维持后端下发的 proposerDisplay。
 * 匿名提案后端对这四个字段一律下发空串，模板中 o.anonymous 分支已先行拦截，不会走到这里。
 */
const proposerLabel = (o) => {
  if (!o.proposerQq) return `${o.proposerDisplay || ""} 提案`;
  const nick =
    o.proposerNickname && o.proposerNickname !== o.proposerQq
      ? o.proposerNickname
      : "";
  const who = nick ? `${nick}：${o.proposerQq}` : `QQ ${o.proposerQq}`;
  return o.proposerPlayer
    ? `${who}（${o.proposerPlayer}） 提案`
    : `${who} 提案`;
};

/** 是否显示提案栏位（登录 + 进行中 + 开放提案 + 有剩余额度） */
const canPropose = computed(
  () =>
    isLoggedIn.value &&
    currentRound.value?.status === "open" &&
    currentRound.value?.allowProposals &&
    currentRound.value?.my &&
    currentRound.value.my.proposalsLeft > 0,
);

// ═══ 选项列表（TransitionGroup）：新提案插入时先占位缓缓下移，再淡入出现 ═══
//  - before-enter：高度 0 / margin 0 / 透明（不占位，下方内容原位不动）
//  - enter：height 0 → 实际高度 + margin 0 → 12px（下方内容被平滑推下，无生硬跳变）；
//    opacity 由 CSS transition 延迟 0.15s 再淡入 → 「先下移，后出现」
//  - after-enter：清理 inline，恢复 CSS（动画已结束，无跳变）
const optBeforeEnter = (el) => {
  el.style.height = "0px";
  el.style.marginTop = "0px";
  el.style.opacity = "0";
  el.style.overflow = "hidden";
};
const optEnter = (el, done) => {
  animateFrame(() => {
    el.style.height = el.scrollHeight + "px";
    el.style.marginTop = "12px";
    el.style.opacity = "1";
    // 等 height .35s + opacity(延迟 .15s + .3s) 全部结束再 done
    schedule(done, 480);
  });
};
const optAfterEnter = (el) => {
  el.style.height = "";
  el.style.marginTop = "";
  el.style.opacity = "";
  el.style.overflow = "";
};

const countdown = computed(() => {
  const r = currentRound.value;
  if (!r || r.status !== "open" || !r.endAt) return null;
  const end = new Date(r.endAt).getTime();
  const diff = end - now.value;
  if (diff <= 0) return { expired: true };
  const totalSec = Math.floor(diff / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const d = Math.floor(totalSec / 86400);
  const h = pad(Math.floor((totalSec % 86400) / 3600));
  const m = pad(Math.floor((totalSec % 3600) / 60));
  const s = pad(totalSec % 60);
  return { expired: false, d, h, m, s };
});

onMounted(async () => {
  try {
    me.value = await api("/api/vote/player/me", { method: "GET" });
  } catch {}
  if (disposed) return;
  await refresh();
  if (disposed) return;
  timer = setInterval(tick, 1000);
  refreshTimer = setInterval(() => {
    if (!busy.value && document.visibilityState !== "hidden") refresh(true);
  }, 15000);
  window.addEventListener("focus", focus);
});
onBeforeUnmount(() => {
  disposed = true;
  generation++;
  controller.abort();
  clearInterval(timer);
  clearInterval(refreshTimer);
  window.removeEventListener("focus", focus);
  pendingTimers.forEach(clearTimeout);
  pendingFrames.forEach(cancelAnimationFrame);
  if (window.playerLogout === logout) {
    if (previousLogout === undefined) delete window.playerLogout;
    else window.playerLogout = previousLogout;
  }
});
</script>

<template>
  <div class="vote-page">
    <div class="vote-body" ref="bodyEl">
      <header class="public-header">
        <a href="/vote" class="brand"
          ><span class="brand-icon">✓</span> TS<span>WEB</span
          ><i>/</i> 社区投票</a
        >
      </header>
      <nav v-if="showFloating" class="round-switcher" aria-label="投票列表">
        <button
          v-for="r in activeRounds"
          :key="r.id"
          :class="{ cur: r.id === currentRound?.id }"
          :disabled="busy"
          @click="selectRound(r.id)"
        >
          {{ r.title }}<span v-if="r.status === 'closed'">已结束</span>
        </button>
      </nav>
      <Loading v-if="loading" text="加载中…" />
      <main
        v-else-if="currentRound"
        class="vote-card"
        :class="{ closed: isEnded }"
      >
        <div class="card-top">
          <span class="status-badge" :class="isEnded ? 'closed' : 'open'"
            ><i></i>{{ isEnded ? "已结束" : "进行中" }}</span
          ><span class="due">{{ deadlineLabel }}</span>
        </div>
        <h1 class="title">{{ currentRound.title }}</h1>
        <div class="round-meta">
          <span>{{ currentRound.options.length }} 个选项</span><i>·</i
          ><span>{{ totalVotes }} 票</span><i>·</i
          ><span>每人限选 {{ currentRound.maxVotesPerUser }} 项</span>
        </div>
        <details v-if="currentRound.description" class="details description">
          <summary>
            {{
              currentRound.description.length > 70
                ? "查看投票说明"
                : currentRound.description
            }}
          </summary>
          <p v-if="currentRound.description.length > 70">
            {{ currentRound.description }}
          </p>
        </details>

        <section class="participation" aria-label="我的参与状态">
          <template v-if="isEnded"
            ><div>
              <b>投票已结束</b
              ><span
                >以下为最终结果{{
                  currentRound.my?.votedOptions?.length
                    ? "，已标出你的选择"
                    : ""
                }}。</span
              >
            </div>
            <span class="state-symbol">✓</span></template
          >
          <template v-else-if="!isLoggedIn"
            ><div>
              <b>为你想玩的世界投一票</b
              ><span>{{
                loginAvailable
                  ? "登录后选择选项，再次点击确认。"
                  : "玩家登录暂不可用，可继续查看结果。"
              }}</span>
            </div>
            <button
              class="btn-primary"
              @click="showLogin = true"
              :disabled="!loginAvailable || busy"
            >
              登录以参加投票
            </button></template
          >
          <template v-else-if="currentRound.my"
            ><div>
              <b
                >{{
                  currentRound.my.weightError
                    ? "暂时无法投票"
                    : currentRound.my.votesLeft > 0
                      ? `还可投 ${currentRound.my.votesLeft} 项`
                      : "本轮投票已完成"
                }}<small v-if="currentRound.my.weight != null"
                  >每票 {{ currentRound.my.weight }} 分</small
                ></b
              ><span>{{
                currentRound.my.weightError
                  ? "恢复后即可继续参与。"
                  : currentRound.my.votesLeft > 0
                    ? "选择喜欢的选项，再次点击确认。"
                    : "你的选择已保存，可继续关注结果。"
              }}</span>
            </div>
            <span class="user-name" :title="me.username">{{
              me.username
            }}</span></template
          >
        </section>
        <div v-if="notice" class="success-note" role="status">
          ✓ {{ notice }}
        </div>
        <div
          v-if="voteError || currentRound.my?.weightError"
          class="error-box"
          role="alert"
        >
          {{ voteError || currentRound.my.weightError }}
        </div>
        <div class="options-heading">
          <h2>{{ isEnded ? "最终结果" : "候选选项" }}</h2>
          <span>分值 / 得分占比</span>
        </div>
        <TransitionGroup
          :key="currentRound.id"
          tag="div"
          class="options"
          name="opt"
          @before-enter="optBeforeEnter"
          @enter="optEnter"
          @after-enter="optAfterEnter"
        >
          <div
            v-for="(o, index) in currentRound.options"
            :key="o.id"
            class="option"
            :class="{
              voted: currentRound.my?.votedOptions?.includes(o.id),
              leading: isWinner(o),
              'just-added': o.id === justProposedId,
            }"
          >
            <button
              class="option-main"
              :class="{ selected: selectedId === o.id }"
              :disabled="!canVote(currentRound, o)"
              :aria-pressed="
                selectedId === o.id ||
                !!currentRound.my?.votedOptions?.includes(o.id)
              "
              @click="toggleSelect(currentRound.id, o.id)"
            >
              <span class="option-index">{{
                String(index + 1).padStart(2, "0")
              }}</span>
              <span class="option-copy"
                ><span class="opt-text"
                  >{{ o.text
                  }}<small
                    v-if="
                      isWinner(o) &&
                      currentRound.my?.votedOptions?.includes(o.id)
                    "
                    class="inline-winner"
                    >★ 最高分</small
                  ></span
                ><span v-if="o.type === 'custom'" class="proposer">{{
                  o.anonymous ? "匿名提案" : proposerLabel(o)
                }}</span
                ><span class="option-bar"
                  ><i
                    :style="{ width: pct(o, currentRound.options) }"
                  ></i></span
              ></span>
              <span class="option-score"
                ><b>{{ o.score }}<small>分</small></b
                ><span
                  >{{ pct(o, currentRound.options) }} · {{ o.votes }} 票</span
                ></span
              >
              <span class="option-state"
                ><span
                  v-if="currentRound.my?.votedOptions?.includes(o.id)"
                  class="voted-mark"
                  >✓<small>已投</small></span
                ><span v-else-if="isWinner(o)" class="winner-mark"
                  >★<small>最高分</small></span
                ><span v-else-if="selectedId === o.id" class="confirm-hint"
                  >确认<br />投票</span
                ><span v-else class="choice-circle"></span
              ></span>
            </button>
          </div>
        </TransitionGroup>
        <form
          v-if="canPropose && !isEnded"
          class="proposal"
          @submit.prevent="submitProposal(currentRound.id)"
        >
          <label for="vote-proposal"
            >还有别的想法？<span
              >可提案 {{ currentRound.my.proposalsLeft }} 次</span
            ></label
          >
          <div class="proposal-input-row">
            <input
              id="vote-proposal"
              v-model="proposalText"
              :disabled="busy"
              aria-label="提案内容"
              placeholder="添加你的选项，最多 50 字"
              maxlength="50"
            /><button
              class="propose-btn"
              :disabled="busy || !proposalText.trim()"
            >
              提交提案 <span>↗</span>
            </button>
          </div>
          <label class="propose-anon"
            ><input v-model="proposalAnon" :disabled="busy" type="checkbox" />
            匿名提案</label
          >
        </form>
        <footer class="vote-footer">
          <details class="details">
            <summary>参与规则</summary>
            <div class="rule-content">
              <p>
                每人最多选择 {{ currentRound.maxVotesPerUser }} 项，每票基础
                {{ currentRound.baseWeight ?? 1 }} 分。
              </p>
              <p v-for="(rule, i) in currentRound.weightRules || []" :key="i">
                累计游玩达到 {{ rule.threshold }} 小时，每票额外加
                {{ rule.weight }} 分。
              </p>
              <p>
                {{
                  currentRound.allowUnbound === false
                    ? "需先绑定角色才能参与。"
                    : "允许未绑定玩家参与。"
                }}{{
                  currentRound.allowProposals
                    ? `每人可提案 ${currentRound.maxProposalsPerUser} 次。`
                    : "本轮不开放提案。"
                }}
              </p>
              <p v-if="currentRound.endAt">
                截止 {{ fmtTime(currentRound.endAt) }}
              </p>
            </div>
          </details>
          <button
            v-if="isLoggedIn"
            class="logout"
            :disabled="busy"
            @click="logout"
          >
            退出登录</button
          ><span v-else>TSWEB COMMUNITY</span>
        </footer>
      </main>
      <div v-else class="state-box">
        <b>暂时没有投票</b>
        <p>新的投票会显示在这里。</p>
        <div v-if="voteError" class="error-box" role="alert">
          {{ voteError }}
        </div>
      </div>
    </div>
    <Teleport to="#vote-overlays"
      ><div
        v-if="showLogin"
        class="modal-mask"
        @click.self="!busy && (showLogin = false)"
        @keydown.esc="!busy && (showLogin = false)"
      >
        <div
          ref="loginDialog"
          class="modal"
          @keydown="loginKey"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vote-login-title"
        >
          <button
            class="modal-close"
            @click="showLogin = false"
            :disabled="busy"
            aria-label="关闭"
          >
            ×</button
          ><span class="modal-kicker">JOIN THE VOTE</span>
          <h3 id="vote-login-title">登录以参加投票</h3>
          <p class="modal-sub">使用绑定的 QQ 号或角色名</p>
          <form @submit.prevent="login">
            <label
              >账号<input
                v-model="account"
                placeholder="QQ 号 / 角色名"
                aria-label="QQ 号 / 角色名"
                required
                maxlength="200"
                :disabled="loginLoading"
                autocomplete="username" /></label
            ><label
              >密码<input
                v-model="password"
                type="password"
                placeholder="输入密码"
                aria-label="密码"
                required
                :disabled="loginLoading"
                autocomplete="current-password"
            /></label>
            <div v-if="loginError" class="error-box" role="alert">
              {{ loginError }}
            </div>
            <button class="btn-primary" type="submit" :disabled="loginLoading">
              {{ loginLoading ? "登录中…" : "登录并参与" }}
            </button>
          </form>
        </div>
      </div></Teleport
    >
  </div>
</template>

<style scoped>
* {
  box-sizing: border-box;
}
.vote-page {
  min-height: 100vh;
  padding: 36px 24px;
  background: #f3f5f4;
  color: #24342e;
  font-family:
    Inter,
    -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    "Microsoft YaHei",
    sans-serif;
  font-size: 14px;
  line-height: 1.5;
}
.vote-body {
  width: min(760px, 100%);
  margin: 0 auto;
}
button,
input {
  font: inherit;
}
button {
  cursor: pointer;
}
button:disabled {
  cursor: default;
}
button,
a,
input {
  outline-offset: 4px;
}
button:focus-visible,
a:focus-visible,
summary:focus-visible {
  outline: 2px solid #287d60;
}
.public-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 0 2px 30px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 750;
  color: #24342e;
  text-decoration: none;
  letter-spacing: 0.03em;
}
.brand > span:not(.brand-icon) {
  font-weight: 400;
}
.brand i {
  font-weight: 400;
  font-style: normal;
  color: #bac5be;
  margin: 0 10px;
}
.brand-icon {
  display: grid;
  place-items: center;
  background: #267458;
  color: #fff;
  width: 25px;
  height: 25px;
  border-radius: 7px;
  margin-right: 4px;
  font-size: 18px;
}
.preview-label {
  color: #7e8c83;
  font-size: 11px;
}
.round-switcher {
  display: flex;
  gap: 8px;
  overflow: auto;
  margin-bottom: 18px;
  padding: 0 0 6px;
}
.round-switcher button {
  flex-shrink: 0;
  background: #fff;
  border: 1px solid #dfe6e1;
  border-radius: 7px;
  padding: 8px 12px;
  color: #6d7c72;
  font-size: 12px;
}
.round-switcher button.cur {
  color: #216c51;
  border-color: #83af99;
  background: #eaf2ec;
}
.round-switcher button span {
  font-size: 10px;
  color: #829087;
  margin-left: 8px;
}
.vote-card {
  border: 1px solid #e0e6e1;
  border-radius: 16px;
  background: #fff;
  padding: 36px 40px;
  box-shadow: 0 8px 32px #1e3a2910;
}
.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}
.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #28765a;
  font-size: 11px;
  font-weight: 650;
}
.status-badge i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.status-badge.closed {
  color: #8a7755;
}
.due {
  font-size: 11px;
  color: #7c8a81;
}
.title {
  font-size: 30px;
  line-height: 1.4;
  letter-spacing: -0.04em;
  font-weight: 750;
  margin: 0 0 10px;
  overflow-wrap: anywhere;
}
.round-meta {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: #7a877e;
}
.round-meta i {
  font-style: normal;
  color: #bac5bd;
}
.details {
  font-size: 12px;
  color: #78867c;
}
.details summary {
  cursor: pointer;
  list-style: none;
}
.details summary::after {
  content: "＋";
  font-size: 11px;
  margin-left: 10px;
  color: #93a397;
}
.details[open] summary::after {
  content: "−";
}
.details p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 8px 0 0;
  line-height: 1.9;
}
.description {
  margin-top: 15px;
}
.description summary {
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.description:not(:has(p)) summary {
  cursor: default;
  pointer-events: none;
}
.description:not(:has(p)) summary::after {
  display: none;
}
.participation {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  background: #f0f5f1;
  border: 1px solid #e1ebe3;
  border-radius: 9px;
  padding: 16px 18px;
  margin: 26px 0;
}
.participation > div {
  min-width: 0;
}
.participation b {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 13px;
  font-weight: 650;
}
.participation b small {
  font-size: 11px;
  font-weight: 400;
  color: #527a61;
  border-left: 1px solid #cbded0;
  padding-left: 14px;
}
.participation div > span {
  display: block;
  color: #7c8d80;
  font-size: 11px;
  margin-top: 5px;
}
.participation .user-name {
  max-width: 30%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #578168;
  font-size: 11px;
}
.btn-primary,
.propose-btn {
  border: 0;
  background: #267458;
  color: #fff;
  font-weight: 600;
  border-radius: 7px;
  padding: 10px 15px;
  font-size: 12px;
}
.btn-primary {
  flex-shrink: 0;
}
.btn-primary:disabled,
.propose-btn:disabled {
  opacity: 0.4;
}
.options-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: 0 0 12px;
}
.options-heading h2 {
  font-size: 13px;
  font-weight: 650;
  margin: 0;
}
.options-heading > span {
  font-size: 10px;
  color: #91a095;
}
.options {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.option-main {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 14px;
  text-align: left;
  color: inherit;
  background: #fff;
  border: 1px solid #e1e7e1;
  border-radius: 10px;
  padding: 18px 16px;
  transition:
    background 0.15s,
    border-color 0.15s;
}
.option-main:not(:disabled):hover {
  background: #f7faf7;
  border-color: #98b9a1;
}
.option-index {
  align-self: flex-start;
  margin-top: 1px;
  color: #a3aea5;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.option-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.opt-text {
  font-size: 15px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.inline-winner {
  display: inline-block;
  margin-left: 8px;
  color: #9b7d38;
  font-size: 10px;
  font-weight: 500;
  white-space: nowrap;
}
.proposer {
  font-size: 10px;
  color: #8a988c;
  overflow-wrap: anywhere;
}
.option-bar {
  height: 4px;
  background: #eef2ec;
  width: 100%;
  border-radius: 9px;
  overflow: hidden;
  margin-top: 7px;
  display: block;
}
.option-bar i {
  height: 100%;
  display: block;
  background: #88aa96;
  border-radius: 9px;
  transition: width 0.3s;
}
.option-score {
  min-width: 94px;
  text-align: right;
  display: flex;
  flex-direction: column;
  align-self: stretch;
  justify-content: center;
  gap: 7px;
}
.option-score b {
  font-size: 22px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.option-score b small {
  font-size: 10px;
  font-weight: 400;
  color: #8a978e;
  margin-left: 4px;
}
.option-score > span {
  font-size: 10px;
  color: #8c998f;
  white-space: nowrap;
}
.option-state {
  width: 30px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
}
.choice-circle {
  width: 17px;
  height: 17px;
  border: 1px solid #d5dfd6;
  border-radius: 50%;
}
.option-main:disabled .choice-circle {
  display: none;
}
.voted .option-main {
  border-color: #a5c6af;
  background: #f3f8f2;
}
.voted-mark {
  display: flex;
  align-items: center;
  flex-direction: column;
  color: #377451;
  font-size: 18px;
  line-height: 1;
}
.voted-mark small,
.winner-mark small {
  font-size: 9px;
  white-space: nowrap;
  margin-top: 6px;
}
.voted .option-bar i {
  background: #5f966d;
}
.option-main.selected {
  border-color: #337e5d;
  background: #eaf3e9;
}
.confirm-hint {
  font-size: 10px;
  color: #267458;
  font-weight: 700;
  line-height: 1.5;
}
.winner-mark {
  display: flex;
  flex-direction: column;
  align-items: center;
  color: #a48137;
  font-size: 18px;
  line-height: 1;
}
.leading .option-main {
  border-color: #dacb9e;
  background: #fcf9f0;
}
.leading .option-bar i {
  background: #b49b56;
}
.state-symbol {
  color: #58936a;
  font-size: 22px;
}
.proposal {
  padding-top: 23px;
  margin-top: 24px;
  border-top: 1px solid #edf0eb;
}
.proposal > label:first-child {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 10px;
}
.proposal > label span {
  font-size: 10px;
  font-weight: 400;
  color: #91a092;
}
.proposal-input-row {
  display: flex;
  gap: 8px;
}
.proposal-input-row input {
  min-width: 0;
  flex: 1;
  border: 1px solid #dfe6dd;
  background: #fafcf9;
  border-radius: 7px;
  padding: 11px 12px;
  color: #283c2d;
  font-size: 12px;
}
.proposal-input-row input::placeholder {
  color: #a2afa4;
}
.propose-btn {
  background: #eaf1e9;
  color: #477653;
  font-size: 11px;
  white-space: nowrap;
}
.propose-btn span {
  margin-left: 8px;
}
.propose-anon {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  color: #8c9a8e;
  margin-top: 10px;
}
.propose-anon input {
  accent-color: #387f5b;
  margin: 0;
}
.vote-footer {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  border-top: 1px solid #edf0eb;
  margin-top: 26px;
  padding-top: 18px;
}
.vote-footer > span {
  color: #bac3b9;
  font-size: 9px;
  letter-spacing: 0.08em;
}
.logout {
  color: #96a395;
  background: transparent;
  border: 0;
  font-size: 11px;
  padding: 0;
  white-space: nowrap;
}
.rule-content {
  padding: 8px 0;
  max-width: 470px;
  font-size: 11px;
}
.page-footnote {
  text-align: center;
  font-size: 10px;
  color: #a1aea4;
  margin: 22px 0 0;
  letter-spacing: 0.05em;
}
.state-box {
  text-align: center;
  padding: 70px 20px;
  background: white;
  border: 1px solid #e1e7e0;
  border-radius: 12px;
  color: #7b8b7e;
}
.state-box b {
  font-size: 20px;
  color: #354c3c;
}
.state-box p {
  font-size: 12px;
}
.success-note,
.error-box {
  padding: 11px 14px;
  font-size: 12px;
  line-height: 1.7;
  border-radius: 7px;
  margin-bottom: 16px;
  overflow-wrap: anywhere;
}
.success-note {
  background: #eff6ec;
  color: #507e4e;
}
.error-box {
  background: #fff0ee;
  color: #ab5044;
  border: 1px solid #f2d4cd;
}
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: #142b2066;
  backdrop-filter: blur(5px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.modal {
  position: relative;
  background: #fff;
  border-radius: 14px;
  width: min(400px, 100%);
  padding: 32px;
  box-shadow: 0 20px 80px #122a2844;
}
.modal-close {
  position: absolute;
  right: 16px;
  top: 12px;
  border: 0;
  background: transparent;
  font-size: 24px;
  color: #94a098;
}
.modal-kicker {
  font-size: 10px;
  letter-spacing: 0.15em;
  color: #7c9d86;
}
.modal h3 {
  font-size: 23px;
  margin: 12px 0 8px;
}
.modal-sub {
  color: #95a095;
  font-size: 12px;
  margin-bottom: 24px;
}
.modal form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.modal form label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: #677b6b;
  font-size: 12px;
}
.modal input {
  padding: 11px 12px;
  border: 1px solid #dce5db;
  border-radius: 7px;
  background: #fafcf9;
  color: #2b4030;
  min-width: 0;
}
.modal .btn-primary {
  padding: 12px;
}
.opt-move {
  transition: transform 0.25s;
}
@media (min-width: 1200px) {
  .vote-page {
    padding-top: 52px;
  }
  .vote-card {
    padding: 38px 44px;
  }
  .title {
    font-size: 32px;
  }
}
@media (max-width: 600px) {
  .vote-page {
    padding: 22px 14px;
  }
  .public-header {
    margin-bottom: 24px;
  }
  .preview-label {
    display: none;
  }
  .vote-card {
    padding: 24px 20px;
    border-radius: 12px;
  }
  .title {
    font-size: 26px;
  }
  .participation {
    padding: 14px;
    margin: 22px 0;
    gap: 12px;
    flex-wrap: wrap;
  }
  .participation .btn-primary {
    width: 100%;
  }
  .participation b {
    gap: 8px;
  }
  .participation b small {
    padding-left: 8px;
  }
  .participation .user-name {
    display: none;
  }
  .option-main {
    gap: 10px;
    padding: 16px 12px;
  }
  .opt-text {
    font-size: 14px;
  }
  .option-score {
    min-width: 74px;
  }
  .option-score b {
    font-size: 21px;
  }
  .option-state {
    width: 24px;
  }
  .option-index {
    font-size: 10px;
  }
  .option-score > span {
    font-size: 9px;
  }
  .option-bar {
    margin-top: 8px;
  }
  .due {
    font-size: 10px;
  }
  .round-meta {
    font-size: 11px;
    gap: 8px;
  }
  .vote-footer {
    margin-top: 22px;
  }
  .proposal-input-row {
    flex-wrap: wrap;
  }
  .proposal-input-row input {
    flex-basis: 150px;
  }
  .propose-btn {
    padding: 10px;
  }
  .public-header .brand {
    font-size: 12px;
  }
  .brand i {
    margin: 0 5px;
  }
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition: none !important;
    animation: none !important;
  }
}
</style>
