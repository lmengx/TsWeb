<script setup>
import { computed, onUnmounted, ref } from "vue";
import { useHost, useResource, useDirtyGuard } from "@tsweb/client";
const host = useHost(),
  state = ref(null),
  draft = ref(null),
  baseline = ref(""),
  busy = ref(false),
  message = ref(""),
  failure = ref("");
const scenario = ref("normal"),
  previews = ref({ home: [], account: [], servers: [], players: [] }),
  previewing = ref(false),
  previewError = ref("");
const previewLabels = {
  home: "机器人主页",
  account: "账户服务",
  servers: "服务器列表",
  players: "全服在线玩家",
};
const previewKind = ref("account");
const previewKinds = computed(
  () => (state.value?.supportedKinds || ["servers", "players"]).filter(kind => kind !== "home"),
);
let alive = true,
  controller,
  previewController,
  generation = 0;
const dirty = computed(
  () => Boolean(draft.value) && JSON.stringify(draft.value) !== baseline.value,
);
useDirtyGuard(() => dirty.value);
const themes = [
  {
    id: "space",
    number: 2,
    name: "深空面板",
    description: "深蓝网格 · 冷光控制台",
  },
  {
    id: "pixel",
    number: 3,
    name: "像素营地",
    description: "像素地景 · 默认风格",
  },
  {
    id: "cream",
    number: 4,
    name: "奶油便笺",
    description: "暖杏圆角 · 轻松友好",
  },
];
function accept(value) {
  state.value = value;
  if (value.loaded && !previewKinds.value.includes(previewKind.value))
    previewKind.value = previewKinds.value[0];
  draft.value = value.config
    ? {
        enabled: value.config.enabled,
        theme: value.config.theme,
        addresses: { ...value.config.addresses },
      }
    : null;
  baseline.value = JSON.stringify(draft.value);
}
const { loading, error, refresh } = useResource(async (signal) => {
  const result = await host.api("/api/qq-serve/rendering", { signal });
  if (alive && !signal.aborted) {
    accept(result);
    if (result.loaded) void preview();
  }
});
onUnmounted(() => {
  alive = false;
  generation++;
  controller?.abort();
  previewController?.abort();
});
async function action(name) {
  if (busy.value) return;
  busy.value = true;
  failure.value = "";
  message.value = "";
  controller = new AbortController();
  try {
    const result = await host.api("/api/qq-serve/rendering", {
      method: "POST",
      signal: controller.signal,
      json: {
        action: name,
        ...(name === "save"
          ? { config: draft.value, revision: state.value.config.revision }
          : {}),
      },
    });
    if (alive) {
      accept(result);
      message.value =
        name === "save"
          ? "渲染配置已保存，即时生效。"
          : name === "update"
            ? "图片渲染已更新，原有风格与地址配置保持。"
            : "图片渲染已安装并启用，默认使用 3 · 像素营地。";
      void preview();
    }
  } catch (error) {
    if (alive && error.name !== "AbortError") failure.value = error.message;
  } finally {
    if (alive) busy.value = false;
  }
}
async function preview() {
  if (!draft.value || !state.value?.loaded) return;
  const current = ++generation;
  previewController?.abort();
  previewController = new AbortController();
  const signal = previewController.signal,
    theme = draft.value.theme,
    selectedScenario = scenario.value;
  previewing.value = true;
  previewError.value = "";
  try {
    const kinds = [...previewKinds.value],
      result = [];
    for (const kind of kinds) {
      if (signal.aborted || !alive || current !== generation) return;
      result.push(
        await host.api("/api/qq-serve/rendering/preview", {
          method: "POST",
          signal,
          json: {
            kind,
            theme,
            scenario: selectedScenario === "live" ? "normal" : selectedScenario,
            live: selectedScenario === "live" && kind !== "account",
          },
        }),
      );
    }
    if (alive && current === generation)
      previews.value = Object.fromEntries(
        kinds.map((kind, index) => [kind, result[index].images]),
      );
  } catch (error) {
    if (alive && current === generation && error.name !== "AbortError") {
      previews.value = { home: [], account: [], servers: [], players: [] };
      previewError.value = error.message;
    }
  } finally {
    if (alive && current === generation) previewing.value = false;
  }
}
function choose(id) {
  draft.value.theme = id;
  void preview();
}
</script>
<template>
  <div class="qr-settings">
    <p v-if="loading" role="status">正在读取图片渲染配置…</p>
    <p v-if="error || failure" class="qs-error" role="alert">
      {{ error || failure }}
    </p>
    <button v-if="error" type="button" @click="refresh">重新读取</button>
    <p v-if="message" role="status" class="qs-feedback">{{ message }}</p>
    <section v-if="state && !state.loaded" class="qs-panel qr-install">
      <span class="qs-tag">可选插件</span>
      <h2>QQ 图片渲染</h2>
      <p>
        为账户服务、服务器列表和在线玩家生成图片。菜单只发送一条文字与按钮卡片。安装时从插件市场下载，包含三套可切换风格。
      </p>
      <div class="qr-mini-styles">
        <span>2 · 深空面板</span><strong>3 · 像素营地（默认）</strong
        ><span>4 · 奶油便笺</span>
      </div>
      <button
        type="button"
        class="primary"
        :disabled="busy"
        data-testid="render-install"
        @click="action(state.installed ? 'enable' : 'install')"
      >
        {{
          busy
            ? "正在下载并启用…"
            : state.installed
              ? "启用图片渲染插件"
              : "安装并启用图片渲染"
        }}
      </button>
    </section>
    <template v-if="state?.loaded && draft">
      <section class="qs-panel">
        <header class="qs-panel-heading">
          <div>
            <h2>消息图片渲染</h2>
            <p>
              菜单只发送一条文字与原生按钮卡片，不附加装饰封面。账户卡显示真实绑定资料；列表按内容分页，原生按钮跟随图片发送。
            </p>
          </div>
          <span class="qs-tag">qq-render {{ state.version }}</span>
        </header>
        <p v-if="!previewKinds.includes('account')" class="qs-caption">
          当前为旧版渲染器，更新后可使用账户状态卡。
        </p>
        <button
          v-if="!previewKinds.includes('account')"
          type="button"
          :disabled="busy || dirty"
          @click="action('update')"
        >
          {{ busy ? "正在更新…" : "更新图片渲染插件" }}
        </button>
        <label class="qr-enabled"
          ><input
            v-model="draft.enabled"
            type="checkbox"
            data-testid="render-enabled"
            :disabled="busy"
          />启用图片回复<small
            >关闭后恢复文字菜单，绑定和账号功能不受影响。</small
          ></label
        >
        <div class="qr-theme-grid" role="group" aria-label="图片风格">
          <button
            v-for="theme in themes"
            :key="theme.id"
            type="button"
            :disabled="busy"
            class="qr-theme"
            :class="'qr-theme-' + theme.id"
            :aria-pressed="draft.theme === theme.id"
            :data-theme="theme.id"
            @click="choose(theme.id)"
          >
            <span class="qr-swatch" aria-hidden="true"></span
            ><strong>{{ theme.number }} · {{ theme.name }}</strong
            ><small>{{ theme.description }}</small>
          </button>
        </div>
        <div class="qr-preview-tools">
          <label
            >预览数据<select v-model="scenario" @change="preview">
              <option value="normal">演示 · 正常在线 / 已绑定</option>
              <option value="empty">演示 · 无人在线 / 未绑定</option>
              <option value="partial">演示 · 部分未响应 / 等待验证</option>
              <option value="long">演示 · 长名字 / 多页</option>
              <option value="live">真实服务器 · 只读查询</option>
            </select></label
          ><button type="button" :disabled="previewing" @click="preview">
            {{ previewing ? "正在渲染…" : "刷新预览" }}</button
          ><small>切换仅预览；保存后用于机器人回复。</small>
        </div>
        <p v-if="previewError" class="qs-error" role="alert">
          {{ previewError }}
        </p>
        <div class="qr-preview-tabs" role="tablist" aria-label="消息类型预览">
          <button
            v-for="kind in previewKinds"
            :key="kind"
            type="button"
            role="tab"
            :id="'qr-' + kind + '-tab'"
            :aria-selected="previewKind === kind"
            :aria-controls="'qr-' + kind + '-preview'"
            @click="previewKind = kind"
          >
            {{ previewLabels[kind] }}
          </button>
        </div>
        <div class="qr-previews" :aria-busy="previewing">
          <section
            v-for="kind in previewKinds.filter(
              (value) => value === previewKind,
            )"
            :key="kind"
            role="tabpanel"
            :id="'qr-' + kind + '-preview'"
            :aria-labelledby="'qr-' + kind + '-tab'"
          >
            <h3>
              {{ previewLabels[kind]
              }}<small>{{
                kind === "account"
                  ? "演示资料 · 不读取其他用户账号"
                  : scenario === "live"
                    ? "真实只读预览"
                    : "演示数据"
              }}</small>
            </h3>
            <p v-if="previewing" role="status">正在更新图片…</p>
            <img
              v-for="(src, index) in previews[kind]"
              :key="src"
              :src="src"
              :alt="previewLabels[kind] + '预览第 ' + (index + 1) + ' 页'"
            />
          </section>
        </div>
      </section>
      <section class="qs-panel">
        <header class="qs-panel-heading">
          <div>
            <h2>公开游戏连接地址</h2>
            <p>
              填写玩家实际连接的 IP 或域名及游戏端口，不使用 REST 管理地址。
            </p>
          </div>
        </header>
        <div class="qr-addresses">
          <label v-for="server in state.servers" :key="server.id"
            ><span>{{ server.name }}</span
            ><input
              v-model="draft.addresses[server.id]"
              :disabled="busy"
              :aria-label="server.name + '游戏连接地址'"
              placeholder="play.example.com:7777"
              maxlength="200"
          /></label>
        </div>
        <p v-if="!state.servers.length" class="qs-caption">
          暂无启用的服务器。
        </p>
        <p class="qs-caption">
          未填写时图片明确显示“未配置游戏地址”。保存后可切换“真实服务器”核对。
        </p>
      </section>
      <footer class="qs-save">
        <span>{{ dirty ? "存在未保存的更改" : "配置已同步" }}</span
        ><button
          type="button"
          class="primary"
          data-testid="render-save"
          :disabled="busy || !dirty"
          @click="action('save')"
        >
          {{ busy ? "正在保存…" : "保存渲染设置" }}
        </button>
      </footer>
    </template>
  </div>
</template>
<style>
.qr-settings .qs-panel {
  margin-bottom: 18px;
  padding: 20px;
}
.qr-settings .qs-panel-heading {
  margin: -20px -20px 20px;
}
.qr-settings .qs-panel-heading p {
  line-height: 1.8;
}
.qr-settings .qr-theme {
  background: var(--surface-raised);
  color: var(--text);
}
.qr-settings .qr-theme[aria-pressed="true"] {
  outline-color: var(--accent);
}
.qr-settings small {
  color: var(--muted);
}
.qr-settings .qr-addresses input,
.qr-settings .qr-preview-tools select {
  background: var(--input);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px 12px;
  font: inherit;
}
.qr-enabled input {
  accent-color: var(--accent);
}
.qr-preview-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 16px 0;
}
.qr-preview-tabs button {
  background: var(--surface-raised);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 12px;
}
.qr-preview-tabs [aria-selected="true"] {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft, var(--surface-raised));
}
.qr-settings .qr-previews {
  grid-template-columns: minmax(0, 1fr);
}
.qr-settings .qr-previews img {
  display: block;
  width: 100%;
  max-width: 600px;
  height: auto;
  object-fit: contain;
  margin: 0 auto 12px;
}
.qr-install h2 {
  margin: 18px 0 10px;
}
.qr-install p {
  line-height: 1.8;
  color: var(--muted-foreground, #7c8290);
}
.qr-mini-styles {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  margin: 22px 0;
  font-size: 13px;
}
.qr-enabled {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 14px 0 22px;
}
.qr-enabled small {
  width: 100%;
  margin-left: 25px;
  color: var(--muted-foreground, #7c8290);
  font-size: 12px;
}
.qr-theme-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.qr-theme {
  padding: 12px;
  text-align: left;
  border: 1px solid var(--border, #ddd);
  border-radius: 12px;
  color: inherit;
  background: var(--card, transparent);
  cursor: pointer;
}
.qr-theme[aria-pressed="true"] {
  outline: 2px solid var(--primary, #587f69);
  outline-offset: 2px;
}
.qr-theme strong,
.qr-theme small {
  display: block;
}
.qr-theme strong {
  margin: 12px 0 6px;
  font-size: 14px;
}
.qr-theme small {
  color: var(--muted-foreground, #7c8290);
  font-size: 11px;
}
.qr-swatch {
  display: block;
  height: 64px;
  border-radius: 7px;
  background: linear-gradient(160deg, #111b34, #243b60);
}
.qr-theme-pixel .qr-swatch {
  border-radius: 0;
  background: linear-gradient(
    #34334c 58%,
    #455749 58% 73%,
    #87a45e 73% 80%,
    #705843 80%
  );
}
.qr-theme-cream .qr-swatch {
  background: linear-gradient(150deg, #fbf2e7, #edcdb8);
}
.qr-preview-tools {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
  margin: 24px 0 18px;
}
.qr-preview-tools label {
  display: flex;
  gap: 10px;
  align-items: center;
  font-size: 13px;
}
.qr-preview-tools small {
  font-size: 11px;
  color: var(--muted-foreground, #7c8290);
}
.qr-preview-tools select {
  max-width: 240px;
  padding: 8px;
  border-radius: 6px;
  background: var(--card);
  color: var(--foreground);
  border: 1px solid var(--border);
}
.qr-previews {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.qr-previews section {
  min-width: 0;
}
.qr-previews h3 {
  font-size: 13px;
  font-weight: 500;
  display: flex;
  gap: 8px;
  justify-content: space-between;
  flex-wrap: wrap;
  margin: 4px 0 12px;
}
.qr-previews h3 small {
  color: var(--muted-foreground, #7c8290);
  font-size: 10px;
  font-weight: 400;
}
.qr-previews img {
  display: block;
  width: 100%;
  height: auto;
  margin-bottom: 12px;
  border-radius: 4px;
}
.qr-addresses {
  display: grid;
  gap: 14px;
}
.qr-addresses label {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: 16px;
  align-items: center;
  font-size: 13px;
}
.qr-addresses input {
  width: 100%;
  min-width: 0;
}
@media (max-width: 900px) {
  .qr-previews {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 560px) {
  .qr-settings .qs-panel {
    padding: 16px;
  }
  .qr-settings .qs-panel-heading {
    margin: -16px -16px 18px;
    align-items: flex-start;
  }
  .qr-settings .qs-save {
    flex-wrap: wrap;
  }
  .qr-theme-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .qr-theme {
    display: grid;
    grid-template-columns: 60px minmax(0, 1fr);
    column-gap: 12px;
  }
  .qr-theme .qr-swatch {
    grid-row: span 2;
    height: 54px;
  }
  .qr-theme strong {
    margin-top: 4px;
  }
  .qr-addresses label {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
  .qr-preview-tools label {
    flex-wrap: wrap;
  }
}
</style>
