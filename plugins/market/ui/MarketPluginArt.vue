<script setup>
import { useId } from 'vue';
import MarketIcon from './MarketIcon.vue';

defineProps({ icon: { type: String, required: true }, active: Boolean });
const id = useId();
const paint = key => 'url(#' + id + '-' + key + ')';
const shapes = {
  crown: 'M22 30 43 46 60 20 77 46 98 30 90 76H30Z',
  moon: 'M70 16A35 35 0 1 0 94 62 33 33 0 0 1 70 16Z',
  backup: 'M38 74a18 18 0 0 1-3-36 26 26 0 0 1 50 2 17 17 0 0 1-2 34Z',
  verified: 'M60 12 92 24V46Q92 72 60 87 28 72 28 46V24Z',
  spark: 'M65 11 30 54H54L48 87 91 39H66L75 11Z',
};
shapes.shield = shapes.verified;
</script>

<template>
  <svg class="plugin-art" viewBox="0 0 120 112" fill="none" aria-hidden="true">
    <defs>
      <linearGradient :id="id+'-face'" x2=".75" y2="1">
        <stop stop-color="white"/><stop offset=".46" stop-color="var(--ice)"/><stop offset="1" stop-color="var(--glow)"/>
      </linearGradient>
      <linearGradient :id="id+'-body'" x2=".8" y2="1">
        <stop stop-color="var(--ice)"/><stop offset=".52" stop-color="var(--glow)"/><stop offset="1" stop-color="var(--ink)"/>
      </linearGradient>
      <linearGradient :id="id+'-side'" x2="1" y2=".2">
        <stop stop-color="var(--glow)"/><stop offset=".34" stop-color="var(--ink)"/><stop offset=".8" stop-color="var(--glow)"/><stop offset="1" stop-color="var(--ink)"/>
      </linearGradient>
      <radialGradient :id="id+'-orb'" cx=".32" cy=".2" r=".84">
        <stop stop-color="white"/><stop offset=".25" stop-color="var(--ice)"/><stop offset=".68" stop-color="var(--glow)"/><stop offset="1" stop-color="var(--ink)"/>
      </radialGradient>
      <g :id="id+'-user'">
        <path d="M-25 16C-24-10 24-10 25 16Q25 26 0 26T-25 16Z" :fill="paint('body')"/>
        <circle cy="-20" r="16" :fill="paint('orb')"/>
      </g>
    </defs>
    <ellipse cx="60" cy="88" rx="43" ry="15" :fill="paint('body')" fill-opacity=".12" stroke="var(--glow)" stroke-opacity=".36"/>
    <ellipse cx="60" cy="88" rx="34" ry="11" stroke="var(--glow)" stroke-dasharray="2 4" opacity=".6"/>
    <ellipse class="trail" :class="{ active }" cx="60" cy="88" rx="43" ry="15" pathLength="100" stroke="var(--glow)" stroke-linecap="round" stroke-width="2" stroke-dasharray="6 94"/>
    <g class="float" stroke="#ffffff85" stroke-linejoin="round" stroke-width=".9">
      <template v-if="icon === 'chart'">
        <g v-for="(height,i) in [25,43,62]" :key="i" :transform="'translate('+(38+i*22)+' '+(82-i*4)+')'">
          <g class="bar" :style="{ animationDelay: -i * .8 + 's' }">
            <path :d="'M-10 0 0 5V'+(5-height)+'l-10-5Z'" :fill="paint('body')"/>
            <path :d="'M10 0 0 5V'+(5-height)+'l10-5Z'" :fill="paint('side')"/>
            <path :transform="'translate(0 '+(-height)+')'" d="M0-5 10 0 0 5-10 0Z" :fill="paint('face')"/>
          </g>
        </g>
      </template>
      <template v-else-if="icon === 'users'">
        <use :href="'#'+id+'-user'" transform="translate(78 54) scale(.82)" opacity=".9" class="friend"/>
        <use :href="'#'+id+'-user'" transform="translate(48 59)"/>
      </template>
      <g v-else-if="Object.hasOwn(shapes,icon)" transform="translate(0 8) skewY(-8)">
        <path :d="shapes[icon]" transform="translate(4 5)" :fill="paint('side')" stroke-width="3"/>
        <path :d="shapes[icon]" :fill="paint('body')" stroke-width="2"/>
        <template v-if="icon==='verified' || icon==='shield'">
          <path d="M60 20 85 29V46Q85 67 60 79 35 67 35 46V29Z" fill="#ffffff16"/>
          <path d="M60 20 35 29V46Q35 67 60 79Z" fill="#fff" opacity=".15"/>
          <path v-if="icon==='verified'" class="tick" d="m46 48 10 10 18-20" stroke="white" stroke-linecap="round" stroke-width="6" pathLength="1"/>
          <path v-else d="M52 47V41a8 8 0 0 1 16 0V47M48 47H72V62H48Z" fill="#ffffff46" stroke="white" stroke-width="3.5"/>
        </template>
        <path v-else-if="icon==='backup'" class="upload" d="M60 81V41M46 55 60 41 74 55" stroke="white" stroke-width="6" stroke-linecap="round"/>
        <path v-else-if="icon==='crown'" d="M60 43 69 54 60 65 51 54Z M31 67H89" :fill="paint('face')" stroke-width="2"/>
        <path v-else-if="icon==='moon'" d="M81 17 84 29 95 32 84 35 81 47 78 35 67 32 78 29Z" :fill="paint('face')" class="glint"/>
      </g>
      <g v-else-if="icon==='box' || icon==='layers'">
        <path d="M24 32 60 50 96 32V69L60 87 24 69Z" :fill="paint('body')"/>
        <path d="M60 50 96 32V69L60 87Z" :fill="paint('side')"/>
        <g class="lid">
          <path d="M22 31 60 12 98 31 60 50Z" :fill="paint('face')"/>
          <path d="M22 31 60 50 98 31V41L60 60 22 41Z" :fill="paint('body')"/>
          <path d="M39 22 76 41V52L84 48V38L47 19Z" fill="#ffffff99"/>
        </g>
      </g>
      <g v-else transform="translate(0 12) skewY(-12)">
        <template v-if="icon==='grid'">
          <g v-for="i in 4" :key="i" :transform="'translate('+(i%2 ? 27 : 62)+' '+(i<3 ? 15 : 50)+')'">
            <g class="tile" :style="{animationDelay: -i * .5 + 's'}">
              <rect x="4" y="4" width="29" height="29" rx="7" :fill="paint('side')"/>
              <rect width="29" height="29" rx="7" :fill="paint(i===1?'face':'body')"/>
            </g>
          </g>
        </template>
        <template v-else>
          <rect x="32" y="20" width="64" height="64" rx="15" :fill="paint('side')"/>
          <rect x="25" y="15" width="64" height="64" rx="15" :fill="paint('body')" stroke-width="1.8"/>
          <rect x="30" y="20" width="54" height="54" rx="11" fill="var(--ink)" fill-opacity=".18"/>
          <template v-if="icon==='scan'">
            <circle cx="57" cy="47" r="19" :fill="paint('side')" stroke-width="2"/>
            <circle cx="57" cy="47" r="13" :fill="paint('orb')"/>
            <path class="laser" d="M22 47H92" stroke="white" stroke-width="3" stroke-linecap="round"/>
          </template>
          <template v-else-if="icon==='settings'">
            <path d="M40 37H74M40 57H74" stroke="white" stroke-width="4" stroke-linecap="round"/>
            <circle class="knob" cx="46" cy="37" r="7" :fill="paint('orb')"/>
            <circle class="knob reverse" cx="46" cy="57" r="7" :fill="paint('orb')"/>
          </template>
          <MarketIcon v-else :name="icon" width="41" height="41" x="36.5" y="26.5" color="white" class="glyph"/>
        </template>
      </g>
    </g>
    <path class="glint" d="M100 15 102 22 109 24 102 26 100 33 98 26 91 24 98 22Z" :fill="paint('face')"/>
    <circle class="glint" cx="15" cy="59" r="2.2" fill="var(--glow)"/>
  </svg>
</template>

<style scoped>
.plugin-art { display: block; width: 100%; overflow: visible; }
@media (prefers-reduced-motion: no-preference) {
  .float { animation: hover-art 5s var(--phase) ease-in-out infinite; }
  .trail { animation: orbit 7s var(--phase) linear infinite; }
  .trail.active { animation-duration: 1.2s; stroke-dasharray: 24 26; }
  .glint, .bar, .glyph { transform-box: fill-box; transform-origin: center; }
  .glint { animation: gleam 3.6s var(--phase) ease-in-out infinite; }
  .bar { transform-origin: bottom; animation: meter 3.8s ease-in-out infinite; }
  .tick { stroke-dasharray: 1; animation: draw 5s infinite; }
  .laser { animation: scan 2.6s ease-in-out infinite alternate; filter: drop-shadow(0 0 3px white); }
  .knob { animation: slide 4s ease-in-out infinite alternate; }
  .reverse { animation-direction: alternate-reverse; }
  .upload, .tile, .lid { animation: lift 3.6s infinite; }
  .friend { animation: nod 4s infinite; }
  @keyframes hover-art { 50% { transform: translateY(-4px); } }
  @keyframes orbit { to { stroke-dashoffset: -100; } }
  @keyframes gleam { 50% { opacity: .4; transform: scale(.68) rotate(15deg); } }
  @keyframes meter { 40% { transform: scaleY(.72); } 70% { transform: scaleY(1.04); } }
  @keyframes draw { 0%, 72% { stroke-dashoffset: 0; } 84% { stroke-dashoffset: 1; } 97% { stroke-dashoffset: 0; } }
  @keyframes scan { from { transform: translateY(-20px); } to { transform: translateY(20px); } }
  @keyframes slide { 12% { transform: translateX(0); } 88%,100% { transform: translateX(22px); } }
  @keyframes lift { 18% { transform: translateY(-7px); } 42% { transform: translateY(0); } }
  @keyframes nod { 35% { translate: 3px -3px; } 60% { translate: 0 0; } }
}
</style>
