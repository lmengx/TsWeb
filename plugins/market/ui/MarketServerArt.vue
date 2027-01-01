<script setup>
import { useId } from 'vue';

defineProps({ online: Boolean, moving: Boolean });
const id = useId();
const fill = name => 'url(#' + id + '-' + name + ')';
</script>

<template>
  <svg viewBox="0 0 72 76" aria-hidden="true" class="rack" :class="{ online, moving }" fill="none">
    <defs>
      <linearGradient :id="id+'-top'" x2=".7" y2="1">
        <stop stop-color="white"/><stop offset="1" stop-color="var(--light)"/>
      </linearGradient>
      <linearGradient :id="id+'-front'" x2="1" y2=".2">
        <stop stop-color="var(--light)"/><stop offset=".77" stop-color="var(--lamp)"/><stop offset="1" stop-color="var(--shade)"/>
      </linearGradient>
      <linearGradient :id="id+'-side'" x2="1" y2=".3">
        <stop stop-color="var(--shade)"/><stop offset="1" stop-color="var(--lamp)"/>
      </linearGradient>
    </defs>
    <path d="M4 53 36 40 68 53 36 69Z" stroke="var(--lamp)" fill="var(--lamp)" fill-opacity=".15" opacity=".55"/>
    <g v-for="n in 3" :key="n" :transform="'translate(0 '+ (59 - 13 * n) +')'" stroke-linejoin="round">
      <g class="unit" :style="{ '--index': n }" stroke="#ffffff70" stroke-width=".85">
        <path d="M10 0 36 11 62 0 36-11Z" :fill="fill('top')"/>
        <path d="M10 0 36 11V22L10 11Z" :fill="fill('front')"/>
        <path d="M36 11 62 0V11L36 22Z" :fill="fill('side')"/>
        <path d="M43 13 56 7.5" stroke="var(--shade)" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M15 7.5 22 10.5" stroke="var(--shade)" stroke-width="2.5" stroke-linecap="round"/>
        <circle class="led" cx="30" cy="14" r="1.6" fill="white"/>
      </g>
    </g>
  </svg>
</template>

<style scoped>
.rack {
  --light: color-mix(in srgb,var(--lamp) 34%,white);
  --shade: color-mix(in srgb,var(--lamp) 56%,#132344);
  display: block; width: 100%;
}
.rack:not(.online) .led { fill: var(--shade); stroke: none; }
@media (prefers-reduced-motion:no-preference) {
  .online .led { animation: blink 3s ease-in-out calc(var(--index) * -.4s + var(--delay)) infinite; }
  .moving .unit { animation: pulse .95s calc(var(--index) * .12s) ease-in-out infinite; }
  @keyframes blink { 0%,40%,60%,100% { opacity: 1; } 50% { opacity: .25; } }
  @keyframes pulse { 50% { transform: translateY(-4px); } }
}
</style>
