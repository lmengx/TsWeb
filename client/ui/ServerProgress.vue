<script setup>
import { computed, ref, watch, onUnmounted } from "vue";
import { useHost } from "@tsweb/client";
import { bossImage } from "../core/boss-images.js";
const props = defineProps({ serverId: String, revision: Number });
const host = useHost();
const bosses = ref(null),
  loading = ref(false),
  error = ref(""),
  failedImages = ref(new Set());
const defeated = computed(
  () => bosses.value?.filter((boss) => boss.Downed) || [],
);
const latest = computed(() => defeated.value.at(-1));
const percent = computed(() =>
  bosses.value?.length
    ? Math.round((defeated.value.length / bosses.value.length) * 100)
    : 0,
);
let request,
  generation = 0;
function imageFailed(name) {
  failedImages.value = new Set([...failedImages.value, name]);
}
async function load() {
  request?.abort();
  request = new AbortController();
  const current = ++generation;
  bosses.value = null;
  error.value = "";
  failedImages.value = new Set();
  if (!props.serverId) return;
  loading.value = true;
  try {
    const data = await host.api(
      `/api/servers/${encodeURIComponent(props.serverId)}/progress`,
      { signal: request.signal },
    );
    if (current !== generation) return;
    if (
      !Array.isArray(data?.Bosses) ||
      data.Bosses.some(
        (boss) =>
          !boss ||
          typeof boss.Name !== "string" ||
          typeof boss.Downed !== "boolean",
      )
    )
      throw new Error("服务器未返回有效的 Boss 进度");
    bosses.value = data.Bosses;
  } catch (err) {
    if (current === generation) error.value = err.message;
  } finally {
    if (current === generation) loading.value = false;
  }
}
watch([() => props.serverId, () => props.revision], load, { immediate: true });
onUnmounted(() => {
  generation++;
  request?.abort();
});
</script>
<template>
  <section class="server-progress" aria-label="服务器进度" :aria-busy="loading">
    <div class="progress-heading">
      <h3>世界进度</h3>
      <span v-if="bosses?.length"
        >已击败 {{ defeated.length }} / {{ bosses.length }}</span
      ><button type="button" :disabled="loading" @click="load">
        {{ loading ? "读取中…" : "刷新进度" }}
      </button>
    </div>
    <p v-if="error" class="progress-error" role="alert">{{ error }}</p>
    <p v-else-if="loading" class="progress-empty">正在读取世界进度…</p>
    <p v-else-if="!bosses?.length" class="progress-empty">暂无 Boss 进度</p>
    <template v-else>
      <div class="progress-summary">
        <img
          v-if="
            latest && bossImage(latest.Name) && !failedImages.has(latest.Name)
          "
          :src="bossImage(latest.Name)"
          :alt="latest.Name"
          @error="imageFailed(latest.Name)"
        />
        <div class="progress-current">
          <span>当前进度</span
          ><strong>{{ latest?.Name || "尚未击败 Boss" }}</strong>
        </div>
        <div class="progress-completion">
          <div>
            <span>Boss 击败进度</span
            ><strong>{{ percent }}<small>%</small></strong>
          </div>
          <div
            class="progress-track"
            role="progressbar"
            :aria-valuenow="percent"
            aria-valuemin="0"
            aria-valuemax="100"
            aria-label="Boss 击败进度"
          >
            <i :style="{ width: percent + '%' }" />
          </div>
        </div>
      </div>
      <div class="boss-milestones">
        <div
          v-for="(boss, index) in bosses"
          :key="boss.Name"
          class="boss-milestone"
          :class="{ downed: boss.Downed, latest: boss === latest }"
          :style="{ '--boss-delay': Math.min(index * 25, 300) + 'ms' }"
          :title="boss.Name + (boss.Downed ? ' · 已击败' : ' · 未击败')"
          :aria-label="boss.Name + (boss.Downed ? '：已击败' : '：未击败')"
        >
          <span class="boss-portrait"
            ><img
              v-if="bossImage(boss.Name) && !failedImages.has(boss.Name)"
              :src="bossImage(boss.Name)"
              :alt="boss.Name"
              loading="lazy"
              @error="imageFailed(boss.Name)"
            /><span v-else class="boss-fallback">{{
              boss.Name.slice(0, 1)
            }}</span
            ><i>{{ boss.Downed ? "✓" : "·" }}</i></span
          ><span class="boss-name">{{ boss.Name }}</span>
        </div>
      </div>
    </template>
  </section>
</template>
<style scoped>
.server-progress {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface-solid);
  padding: 16px 18px;
  margin-bottom: 16px;
}
.progress-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}
.progress-heading h3 {
  font-size: 18px;
  margin: 0;
}
.progress-heading > span {
  color: var(--muted);
  font-size: 13px;
}
.progress-heading button {
  margin-left: auto;
  background: transparent;
  border: 0;
  color: var(--accent);
  font-size: 13px;
  padding: 2px;
}
.progress-summary {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin: 14px 0;
}
.progress-summary > img {
  width: 48px;
  height: 48px;
  object-fit: contain;
  image-rendering: pixelated;
  animation: boss-appear 0.35s ease both;
}
.progress-current {
  display: grid;
  gap: 5px;
}
.progress-current > span {
  font-size: 13px;
  color: var(--subtle);
}
.progress-current > strong {
  font-size: 17px;
  font-weight: 600;
}
.progress-completion {
  margin-left: auto;
  width: 100%;
}
.progress-completion > div:first-child {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.progress-completion span {
  color: var(--muted);
  font-size: 13px;
}
.progress-completion strong {
  font: 21px var(--mono);
}
.progress-completion small {
  font-size: 11px;
  color: var(--subtle);
  margin-left: 2px;
}
.progress-track {
  height: 4px;
  border-radius: 4px;
  background: var(--surface-raised);
  overflow: hidden;
  margin-top: 8px;
}
.progress-track i {
  display: block;
  height: 100%;
  background: linear-gradient(
    90deg,
    var(--card-start, var(--accent)),
    var(--card-end, var(--primary))
  );
  border-radius: inherit;
  transform-origin: left;
  animation: progress-fill 0.6s ease both;
}
.boss-milestones {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(60px, 1fr));
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.boss-milestone {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  animation: boss-appear 0.3s ease both;
  animation-delay: var(--boss-delay);
}
.boss-portrait {
  position: relative;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: var(--surface-raised);
}
.boss-portrait > img {
  width: 32px;
  height: 32px;
  object-fit: contain;
  image-rendering: pixelated;
  filter: grayscale(1);
  opacity: 0.4;
  transition:
    filter 0.25s,
    opacity 0.25s,
    transform 0.25s;
}
.downed .boss-portrait > img {
  filter: none;
  opacity: 1;
}
.boss-milestone:hover .boss-portrait > img {
  transform: translateY(-3px) scale(1.12);
}
.latest .boss-portrait {
  background: color-mix(
    in srgb,
    var(--card-start, var(--accent)) 14%,
    var(--surface-raised)
  );
}
.boss-portrait i {
  position: absolute;
  bottom: -2px;
  right: -2px;
  width: 13px;
  height: 13px;
  display: grid;
  place-items: center;
  background: var(--surface-solid);
  border-radius: 50%;
  color: var(--subtle);
  font: 10px var(--mono);
}
.downed .boss-portrait i {
  color: var(--ok);
}
.boss-name {
  font-size: 12px;
  color: var(--subtle);
  text-align: center;
  overflow-wrap: anywhere;
}
.downed .boss-name {
  color: var(--muted);
}
.boss-fallback {
  font-size: 16px;
  color: var(--subtle);
}
.progress-error {
  color: var(--danger);
  font-size: 12px;
}
.progress-empty {
  color: var(--muted);
  font-size: 12px;
}
@keyframes boss-appear {
  from {
    opacity: 0;
    transform: translateY(5px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes progress-fill {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}
@media (max-width: 680px) {
  .server-progress {
    padding: 14px;
  }
  .progress-summary {
    gap: 10px;
    flex-wrap: wrap;
  }
  .progress-completion {
    width: 100%;
  }
  .boss-milestones {
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 10px 4px;
  }
  .boss-portrait {
    width: 36px;
    height: 36px;
  }
  .boss-portrait > img {
    width: 28px;
    height: 28px;
  }
}
@media (max-width: 360px) {
  .boss-milestones {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
}
@media (prefers-reduced-motion: reduce) {
  .boss-milestone,
  .progress-track i,
  .progress-summary > img {
    animation: none;
  }
  .boss-portrait > img {
    transition: none;
  }
}
</style>
