<script setup>
import { useId } from 'vue';

defineProps({ kind: { type: String, required: true } });
const id = useId();
const fill = name => `url(#${id}-${name})`;
</script>

<template>
  <svg viewBox="0 0 144 140" class="core-art" fill="none" aria-hidden="true">
    <defs>
      <linearGradient :id="id + '-face'" x1="0" y1="0" x2=".85" y2="1">
        <stop stop-color="white"/><stop offset=".48" stop-color="var(--ice)"/><stop offset="1" stop-color="var(--glow)"/>
      </linearGradient>
      <linearGradient :id="id + '-edge'" x1="0" y1="0" x2="1" y2=".4">
        <stop stop-color="var(--glow)"/><stop offset=".54" stop-color="var(--ink)"/><stop offset="1" stop-color="var(--glow)"/>
      </linearGradient>
      <linearGradient :id="id + '-glass'" x1=".2" y1="0" x2=".9" y2="1">
        <stop stop-color="var(--ice)"/><stop offset=".4" stop-color="var(--glow)"/><stop offset="1" stop-color="var(--ink)"/>
      </linearGradient>
      <g :id="id + '-cube'" stroke="#ffffff75" stroke-width=".8" stroke-linejoin="round">
        <path d="M0-20 21-9 0 2-21-9Z" :fill="fill('face')"/>
        <path d="M-21-9 0 2V25L-21 14Z" :fill="fill('glass')"/>
        <path d="M21-9 0 2V25L21 14Z" :fill="fill('edge')"/>
      </g>
    </defs>
    <g stroke="var(--glow)" stroke-width=".8">
      <ellipse cx="72" cy="101" rx="61" ry="26" opacity=".38"/>
      <ellipse cx="72" cy="101" rx="48" ry="19" opacity=".5" stroke-dasharray="2 4"/>
      <ellipse cx="72" cy="101" rx="61" ry="26" class="orbit" stroke-width="2" stroke-dasharray="9 280" pathLength="289" stroke-linecap="round"/>
    </g>
    <ellipse cx="72" cy="101" rx="32" ry="11" class="art-shadow" fill="var(--glow)" opacity=".45"/>
    <g class="float">
      <g v-if="kind === 'base'" stroke-linejoin="round" stroke="#ffffff92">
        <g v-for="(y, i) in [82, 63, 44]" :key="i" :transform="'translate(72 ' + y + ')'">
          <g class="plate" :style="{ '--lift': (1 - i) * 5 + 'px' }">
            <path d="M-43 0V7L0 30 43 7V0L0 22Z" :fill="fill('edge')"/>
            <path d="M0-23 43 0 0 23-43 0Z" :fill="fill(i === 2 ? 'face' : 'glass')"/>
            <path d="M0-16 30 0 0 16-30 0Z" stroke="white" opacity=".7"/>
            <path d="M0-7 13 0 0 7-13 0Z" :fill="fill('glass')"/>
            <path d="M-35 8l7 4" stroke="white" stroke-width="2" stroke-linecap="round"/>
          </g>
        </g>
      </g>
      <g v-else-if="kind === 'market'" transform="translate(72 55)">
        <use :href="'#'+id+'-cube'" y="-3"/>
        <use :href="'#'+id+'-cube'" class="left-block" x="-24" y="11"/>
        <use :href="'#'+id+'-cube'" class="right-block" x="24" y="11"/>
        <use :href="'#'+id+'-cube'" y="24"/>
        <use :href="'#'+id+'-cube'" class="top-block" y="-16"/>
      </g>
      <g v-else stroke="#fff" stroke-opacity=".7" stroke-linejoin="round">
        <g transform="translate(29 43) skewY(-15)">
          <rect x="8" y="7" width="83" height="62" rx="8" :fill="fill('edge')"/>
          <rect width="84" height="63" rx="8" :fill="fill('glass')"/>
          <path d="M0 15H84"/><path d="M9 8h.1M15 8h.1M21 8h.1" stroke-width="3" stroke-linecap="round"/>
          <rect x="7" y="22" width="15" height="34" rx="3" fill="#fff5"/>
          <rect x="29" y="22" width="48" height="34" rx="3" fill="var(--ink)" fill-opacity=".4"/>
          <path class="signal" pathLength="1" d="M34 42h7l6-12 8 20 6-15 4 7h7" stroke-width="2.5" stroke="white" stroke-opacity="1"/>
        </g>
        <path d="M72 101v9l15 6 20-6-15-6v-8" :fill="fill('face')"/>
      </g>
    </g>
    <g class="sparkles" fill="var(--ice)" stroke="var(--glow)" stroke-width=".6">
      <path d="m111 18 2 7 7 2-7 2-2 7-2-7-7-2 7-2Z"/>
      <path d="m19 64 1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5Z"/>
      <circle cx="37" cy="30" r="2.3"/><circle cx="124" cy="79" r="2"/>
    </g>
  </svg>
</template>

<style scoped>
.core-art { width: 100%; display: block; overflow: visible; }
.art-shadow { filter: blur(6px); }
@media (prefers-reduced-motion: no-preference) {
  .float { animation: bob 5s ease-in-out var(--offset) infinite; }
  .orbit { animation: orbit 8s linear var(--offset) infinite; }
  .sparkles { animation: glint 3.6s ease-in-out var(--offset) infinite; }
  .plate, .left-block, .right-block { transition: transform .48s cubic-bezier(.2,.7,.2,1.4); }
  .top-block { animation: bob 3s ease-in-out infinite; }
  .signal { stroke-dasharray: 1; animation: trace 4s ease-in-out infinite; }
  .core-art.is-active .plate { transform: translateY(var(--lift)); }
  .core-art.is-active .left-block { transform: translateX(-6px); }
  .core-art.is-active .right-block { transform: translateX(6px); }
  @keyframes bob { 50% { transform: translateY(-6px); } }
  @keyframes orbit { to { stroke-dashoffset: -289; } }
  @keyframes glint { 0%,100% { opacity: .35; } 50% { opacity: 1; transform: translateY(-3px); } }
  @keyframes trace { 0% { stroke-dashoffset: 1; } 32%,82% { stroke-dashoffset: 0; } 100% { stroke-dashoffset: -1; } }
}
</style>
