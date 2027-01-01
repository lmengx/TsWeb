<script setup>
import { computed } from "vue";
import ServerConnectionBadge from "./ServerConnectionBadge.vue";
import { serverColours } from "../core/server-card-colours.js";
const props = defineProps({
  server: { type: Object, required: true },
  isCurrent: Boolean,
  selecting: Boolean,
  colours: Object,
  sortable: Boolean,
});
const emit = defineEmits(["open", "switch-current"]);
const colour = computed(
  () => props.colours || serverColours().get(props.server.id),
);
function activate(event) {
  if (event.target === event.currentTarget)
    emit("open", props.server, event.currentTarget);
}
</script>
<template>
  <article
    class="server-card"
    :class="{ current: isCurrent }"
    :style="colour"
    tabindex="0"
    role="button"
    :aria-label="'查看' + (server.name || server.host) + '的详情'"
    aria-haspopup="dialog"
    @click="emit('open', server, $event.currentTarget)"
    @keydown.enter.self.prevent="activate"
    @keydown.space.self.prevent="activate"
  >
    <div class="card-heading">
      <span class="server-category">TSHOCK SERVER</span>
      <ServerConnectionBadge :server="server" />
    </div>
    <div class="card-copy">
      <h3 class="card-name" :title="server.name || server.host">
        {{ server.name || server.host }}
      </h3>
      <p class="server-address" :title="server.host + ':' + server.port">
        {{ server.host }}:{{ server.port }}
      </p>
      <p class="server-note">{{ server.note || "查看服务器详情与配置" }}</p>
      <span v-if="server.enabled === false" class="disabled-label">已停用</span>
    </div>
    <span v-if="sortable" class="server-drag-grip" title="长按拖动排序" aria-hidden="true"><span v-for="n in 6" :key="n" /></span>
    <div class="physical-card" aria-hidden="true">
      <div class="plastic-top">
        <span class="plastic-brand"><i /> TSWeb</span
        ><svg viewBox="0 0 24 24">
          <path
            d="M10 8a6 6 0 0 1 0 8m4-11a10 10 0 0 1 0 14M6 11a2 2 0 0 1 0 2"
          />
        </svg>
      </div>
      <svg class="plastic-emblem" viewBox="0 0 100 100" fill="none">
        <rect
          x="24"
          y="16"
          width="39"
          height="59"
          rx="12"
          stroke="currentColor"
          stroke-width="9"
        />
        <rect
          x="42"
          y="31"
          width="34"
          height="54"
          rx="10"
          stroke="currentColor"
          stroke-width="9"
        />
      </svg>
      <div class="plastic-bottom">
        <span>WORLD ACCESS</span
        ><span
          >••
          {{
            String(server.id)
              .replace(/[^a-z0-9]/gi, "")
              .slice(-4)
              .toUpperCase()
          }}</span
        >
      </div>
    </div>
    <div class="card-footer">
      <button
        class="select-server"
        :class="{ selected: isCurrent }"
        :disabled="isCurrent || selecting"
        @click.stop="emit('switch-current', server.id, $event.currentTarget)"
      >
        <span class="selection-dot" />{{
          isCurrent ? "当前服务器" : "设为当前"
        }}
      </button>
      <span class="details-arrow" aria-hidden="true">↗</span>
    </div>
    <div class="server-arrival-sheen" aria-hidden="true" />
  </article>
</template>
<style scoped>
.server-card {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  min-height: 280px;
  padding: 24px;
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 20px;
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  transition:
    transform 0.25s,
    box-shadow 0.25s,
    border-color 0.25s;
}
.server-card::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: -1;
  background: radial-gradient(
    ellipse at 100% 100%,
    color-mix(in srgb, var(--card-start) 9%, transparent),
    transparent 65%
  );
}
.server-card:hover {
  transform: translateY(-4px);
  box-shadow: var(--shadow-md);
  border-color: color-mix(in srgb, var(--card-start) 45%, var(--border));
}
.server-card.current {
  border-color: color-mix(in srgb, var(--card-start) 55%, var(--border));
}
.server-arrival-sheen {
  position: absolute;
  inset: -25% -10%;
  z-index: 4;
  pointer-events: none;
  background: linear-gradient(
    105deg,
    transparent 34%,
    color-mix(in srgb, var(--card-mid) 40%, transparent) 44%,
    #ffffffa6 50%,
    color-mix(in srgb, var(--card-start) 20%, transparent) 56%,
    transparent 66%
  );
  transform: translateX(-120%) skewX(-18deg);
  opacity: 0;
}
.card-heading {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.server-category {
  color: var(--subtle);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 1.7px;
}
.card-copy {
  position: relative;
  z-index: 2;
  margin-top: 26px;
  width: 61%;
}
.card-name {
  margin: 0 0 9px;
  font-size: 22px;
  font-weight: 650;
  line-height: 1.4;
  color: var(--text);
  overflow-wrap: anywhere;
  letter-spacing: -0.5px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.server-address {
  margin: 0;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.server-note {
  color: var(--subtle);
  font-size: 11px;
  line-height: 1.8;
  margin: 18px 0 0;
  max-width: 170px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.disabled-label {
  display: inline-block;
  margin-top: 8px;
  font-size: 10px;
  color: var(--warn);
}
.physical-card {
  position: absolute;
  right: 32px;
  bottom: 32px;
  width: 111px;
  height: 171px;
  border-radius: 10px;
  background: linear-gradient(
    160deg,
    var(--card-start),
    var(--card-mid) 53%,
    var(--card-end)
  );
  transform: perspective(650px) rotateY(-16deg) rotateX(12deg) rotateZ(20deg);
  box-shadow:
    9px 14px 18px #0002,
    inset 0 1px 1px #ffffff8c,
    inset -1px -1px 1px #ffffff40;
  color: white;
  transition: transform 0.35s;
}
.server-card:hover .physical-card {
  transform: perspective(650px) rotateY(-10deg) rotateX(8deg) rotateZ(15deg)
    translateY(-4px);
}
.plastic-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 10px;
}
.plastic-brand {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 8px;
  letter-spacing: -0.2px;
  font-weight: 600;
}
.plastic-brand i {
  width: 7px;
  height: 7px;
  border: 1px solid white;
  border-radius: 2px;
  transform: rotate(45deg);
}
.plastic-top svg {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: white;
  stroke-width: 1.5;
  stroke-linecap: round;
}
.plastic-emblem {
  position: absolute;
  width: 80px;
  height: 80px;
  left: 15px;
  top: 46px;
  opacity: 0.23;
  transform: rotate(-12deg);
}
.plastic-bottom {
  position: absolute;
  inset: auto 10px 12px;
  display: flex;
  justify-content: space-between;
  gap: 4px;
  opacity: 0.8;
  font-size: 5px;
  letter-spacing: 0.5px;
}
.card-footer {
  position: absolute;
  bottom: 21px;
  left: 24px;
  right: 24px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  z-index: 3;
}
.server-card .select-server {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  border: 0;
  background: transparent;
  padding: 3px 0;
  color: var(--muted);
  opacity: 1;
}
.server-card .select-server:hover {
  color: var(--text);
  background: transparent;
}
.selection-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--subtle);
}
.selected .selection-dot {
  background: var(--ok);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 10%, transparent);
}
.details-arrow {
  color: var(--subtle);
  font-size: 17px;
}
@media (max-width: 430px) {
  .server-card {
    padding: 20px;
    min-height: 265px;
  }
  .card-name {
    font-size: 21px;
  }
  .server-category {
    letter-spacing: 1px;
    font-size: 8px;
  }
  .physical-card {
    right: 24px;
    width: 101px;
    height: 157px;
  }
  .card-footer {
    left: 20px;
    right: 20px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .server-card,
  .physical-card {
    transition: none;
  }
  .server-card:hover {
    transform: none;
  }
}
.server-drag-grip { position:absolute;right:17px;top:60px;width:30px;height:30px;display:grid;grid-template-columns:repeat(2,3px);grid-template-rows:repeat(3,3px);gap:3px;place-content:center;color:var(--subtle);touch-action:none;cursor:grab;z-index:3; }
.server-drag-grip > span { width:3px;height:3px;background:currentColor;border-radius:50%; }
@media(pointer:coarse) { .server-drag-grip { width:44px;height:44px;right:10px;top:50px; } }
</style>
