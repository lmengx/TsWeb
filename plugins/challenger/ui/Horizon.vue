<script setup>
const stars = Array.from({length: 116}, (_,i)=>({ x: (i * 183.13) % 1080, y: (i*i * 47.75)%116, r: i%5===0?1:.55 }))
const grove = Array.from({length: 100}, (_,i)=>({x:i*11+5, y: 165-24*Math.cos(i/8)-14*Math.sin(i/3), s: .4+((i*73)%29)*.04 }))
</script>
<template>
<svg class="sky" viewBox="0 0 1100 174" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
  <defs>
    <linearGradient id="ch-night" x2="0" y2="1">
      <stop stop-color="#252350"/><stop offset=".53" stop-color="#6955a8"/><stop offset=".82" stop-color="#f09287"/><stop offset="1" stop-color="#fabb8c"/>
    </linearGradient>
    <radialGradient id="ch-glow"><stop stop-color="#ffe8bd"/><stop offset=".4" stop-color="#ffad88" stop-opacity=".6"/><stop offset="1" stop-color="#ef819b" stop-opacity="0"/></radialGradient>
    <linearGradient id="ch-veil"><stop stop-color="#141830"/><stop offset=".25" stop-color="#191938" stop-opacity=".94"/><stop offset=".56" stop-color="#282453" stop-opacity=".3"/><stop offset=".75" stop-color="#362463" stop-opacity="0"/></linearGradient>
    <path id="ch-fir" d="M0 0V-40L-5-26H-2L-8-16H-4L-11-5H-6L-12 1H12L6-5H11L4-16H8L2-26H5L0-40"/>
    <g id="ch-tower"><path d="M-9 0v-43h-2v-6h-2l9-19 4-18 4 18 9 19h-2v6h-2V0Z"/><path fill="#ffbe94" d="M-4-38h2v6h-2zm6 0h2v6H2zm-3 14h2v4h-2z"/></g>
  </defs>
  <path fill="url(#ch-night)" d="M0 0h1100v174H0z"/>
  <circle v-for="(s,i) in stars" :key="i" :cx="s.x" :cy="s.y" :r="s.r" fill="#fff4de" opacity=".8"/>
  <circle cx="824" cy="94" r="187" fill="url(#ch-glow)"/>
  <circle cx="824" cy="92" r="60" fill="#ffdfb0"/>
  <g opacity=".42" stroke="#fff0cd" fill="none">
    <circle cx="824" cy="92" r="66"/><circle cx="824" cy="92" r="78" stroke-dasharray="1 6"/>
    <path d="m530 76 96-45m-4 43 47-22m284-25 30-14"/>
  </g>
  <path fill="#ffc9a1" opacity=".45" d="m528 97 101-4 72 5 125 2-134 3zm305-17 70-3 55 5H830zm-145-8 35-2 61 4h-126z"/>
  <path fill="#775795" d="m0 85 220 5 98-60 121 70 69-35 29 18 23-6 76 45 33-6 49-25 22 13 45 6 39 19 55-22 30-4 49-42 32 12 27-18 83 44v76H0Z"/>
  <path fill="#55467e" d="m0 92 280-20 96 38 23-28 33 7 65-32 48 51 27-14 81 36 33-6 81 18 51-2 72-26 57-3 79-58 74-11v134H0z"/>
  <path fill="#372e63" d="m0 99 326 3 90-8 81 43 42-16 53 10 26-14 60 19 32 2 43 19 91-14 36-23 55-7 42-36 123 13v85H0z"/>
  <g fill="#302345">
    <use href="#ch-tower" transform="translate(885,113) scale(.78)"/>
    <use href="#ch-tower" transform="translate(906,110) scale(1.14)"/>
    <use href="#ch-tower" transform="translate(924,113) scale(.72)"/>
    <use href="#ch-tower" transform="translate(947,109) scale(.55)"/>
    <path d="M865 125V86l5 4 4-4v5h17v-8h40v11h13V84l12 7v20zm41-108V1l21 4-6 3 6 3-20-2v8z"/>
    <path fill="#fcac74" d="M876 96h2v7h-2zm31-8h3v6h-3zm6 0h3v6h-3zm18 12h2v4h-2z"/>
  </g>
  <path fill="#221c3d" d="m0 113 354-22 100 49 123-6 113 35 75-1 53-19 20-21 13-3 11-19 43-6 19 4 32-12 48 29 96-50v106H0z"/>
  <g fill="#19182f"><use v-for="(t,i) in grove" :key="i" href="#ch-fir" :transform="'translate('+t.x+' '+t.y+') scale('+t.s+')'"/>
    <path d="M0 120 382 107 588 169 755 166 930 145 1029 120 1100 91V180H0Z"/>
    <use href="#ch-fir" transform="translate(1055,138) scale(2.8)"/><use href="#ch-fir" transform="translate(1090,134) scale(3.7)"/>
  </g>
  <path fill="url(#ch-veil)" d="M0 0h1100v174H0z"/>
</svg>
</template>
