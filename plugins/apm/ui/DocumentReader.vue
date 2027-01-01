<script setup>
import { ref, shallowRef, watch, nextTick, onBeforeUnmount } from "vue";
import { useHost } from "@tsweb/client";
import { renderDocument } from "./markdown.js";
const props = defineProps({
  src: { type: String, required: true },
  name: String,
});
const emit = defineEmits(["read"]);
const host = useHost();
const data = ref(),
  problem = ref(""),
  article = ref(),
  current = ref(0),
  attempt = ref(0);
const rendered = shallowRef(null);
let key;
function save() {
  if (!key || !article.value || !rendered.value) return;
  try {
    window.sessionStorage.setItem(key, String(article.value.scrollTop));
  } catch {}
}
function update() {
  if (!article.value) return;
  const top = article.value.getBoundingClientRect().top;
  const nodes = article.value.querySelectorAll("[data-heading]");
  let i = 0;
  while (
    i + 1 < nodes.length &&
    nodes[i + 1].getBoundingClientRect().top - top < 50
  )
    i++;
  if (
    article.value.scrollTop > 0 &&
    article.value.scrollTop + article.value.clientHeight >=
      article.value.scrollHeight - 2
  )
    i = nodes.length - 1;
  current.value = i;
}
function jump(i) {
  const el = article.value?.querySelector('[data-heading="' + i + '"]');
  if (el)
    article.value.scrollTop =
      i === 0
        ? 0
        : article.value.scrollTop +
          el.getBoundingClientRect().top -
          article.value.getBoundingClientRect().top -
          16;
}
watch(
  () => [props.src, host.state.serverId, host.state.token, attempt.value],
  async ([src, server], _, cleanup) => {
    save();
    const controller = new AbortController();
    cleanup(() => controller.abort());
    key = "apm:reading:" + server + ":" + src;
    data.value = null;
    rendered.value = null;
    problem.value = "";
    current.value = 0;
    try {
      const doc = await host.api(src, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (props.name && doc.assemblyName !== props.name)
        throw new Error("文档与所选插件不匹配");
      if (doc.markdown) rendered.value = renderDocument(doc);
      data.value = doc;
      if (!doc.markdown) {
        problem.value = doc.unavailable || "上游暂未提供文档";
        return;
      }
      emit("read", doc);
      await nextTick();
      if (controller.signal.aborted || !article.value) return;
      try {
        article.value.scrollTop =
          Number(window.sessionStorage.getItem(key)) || 0;
      } catch {}
      update();
    } catch (e) {
      if (!controller.signal.aborted) problem.value = e.message;
    }
  },
  { immediate: true },
);
onBeforeUnmount(save);
async function copy(event) {
  const btn = event.target.closest("button[data-copy]");
  if (!btn) return;
  const code = btn.closest(".apm-code").querySelector("code");
  try {
    await navigator.clipboard.writeText(code.textContent);
    btn.textContent = "已复制";
  } catch {
    window.getSelection()?.selectAllChildren(code);
    btn.textContent = "请手动复制";
  }
  setTimeout(() => {
    btn.textContent = "复制";
  }, 1700);
}
</script>
<template>
  <div class="apm-reader">
    <div v-if="problem" class="apm-empty" role="status">
      <p>暂时无法显示文档 · {{ problem }}</p>
      <button class="cad-text-btn" @click="attempt++">重新读取</button>
      <a v-if="data?.url" :href="data.url" target="_blank" rel="noreferrer"
        >在 GitHub 查看 ↗</a
      >
    </div>
    <div v-else-if="!rendered" role="status" class="apm-empty">
      正在读取插件文档…
    </div>
    <div class="apm-reading" v-else>
      <article
        class="apm-article"
        ref="article"
        tabindex="0"
        aria-label="文档正文"
        @scroll.passive="update"
      >
        <p v-if="data.stale || data.uncached" class="cad-notice">
          {{
            data.stale
              ? "上游暂不可用，正在阅读离线缓存"
              : "无法写入缓存，本次仅在线阅读"
          }}
        </p>
        <div class="apm-prose" @click="copy" v-html="rendered.html"></div>
        <footer>来自 GitHub · master 分支，内容可能与运行版本不同</footer>
      </article>
      <nav class="apm-toc" aria-label="文档目录">
        <strong>本页目录</strong>
        <button
          v-for="(h, i) in rendered.headings"
          :key="i"
          :class="{ active: i === current }"
          @click="jump(i)"
        >
          {{ i === 0 ? "概览" : h }}
        </button>
        <a :href="data.url" target="_blank" rel="noreferrer">查看原文 ↗</a>
      </nav>
    </div>
  </div>
</template>
