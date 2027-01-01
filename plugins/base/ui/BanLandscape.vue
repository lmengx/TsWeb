<script setup>
// Small, decorative pixel landscape. Keep the text area on the left quiet.
const stars = Array.from({ length: 64 }, (_, i) => ({
  x: (i * 59 + i * i * 13 + 19) % 251, y: (i * 33 + i * i * 7) % 34,
  light: [0.18, 0.32, 0.5, 0.68][i % 4],
}))
</script>
<template>
  <svg class="ban-landscape" viewBox="0 0 260 50" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">
    <defs>
      <linearGradient id="ban-dusk" x2=".1" y2="1">
        <stop stop-color="#182345" /><stop offset=".52" stop-color="#41457f" />
        <stop offset=".8" stop-color="#956087"/><stop offset="1" stop-color="#f5907d" />
      </linearGradient>
      <linearGradient id="ban-shade">
        <stop stop-color="#151f40"/><stop offset=".42" stop-color="#182445" stop-opacity=".94"/>
        <stop offset=".72" stop-color="#1c2444" stop-opacity=".08"/><stop offset="1" stop-color="#192647" stop-opacity="0"/>
      </linearGradient>
      <radialGradient id="ban-glow">
        <stop stop-color="#fda365" stop-opacity=".76"/><stop offset="1" stop-color="#fa7354" stop-opacity="0"/>
      </radialGradient>
      <g id="ban-pine">
        <path d="M-1 0h2v-5h6v-1H5v-2H4v-2h1v-1H3v-2H2v-2h2v-1H2v-2H1v-3h-2v3h-1v2h-2v1h2v2h-1v2h-2v1h1v2h-1v2h-2v1h6z"/>
      </g>
    </defs>
    <rect width="260" height="50" fill="url(#ban-dusk)"/>
    <g shape-rendering="crispEdges">
      <g fill="#fdf4d8">
        <rect v-for="(s,i) in stars" :key="i" v-bind="s" width=".7" height=".7" :opacity="s.light"/>
        <path d="M170 10h1v1h1v1h-1v1h-1v-1h-1v-1h1zm58-4h1v1h1v1h-1v1h-1v-1h-1V7h1zm-98 10h1v1h1v1h-1v1h-1v-1h-1v-1h1z"/>
        <path fill="#fff1d1" d="M198 5h4v1h2v2h1v2h1v4h-1v2h-2v1h-2v1h-4v-1h-2v-1h-1v-2h-1v-4h1V8h1V7h1V6h2Z"/>
        <path fill="#ffddb0" d="M195 14h1v1h3v1h4v1h-2v1h-4v-1h-2zm6-6h2v2h-2zm-4 3h2v2h-2z"/>
      </g>
      <path fill="#d298af" opacity=".52" d="M168 21h13v-2h4v-1h8v1h5v1h-3v1h-8v1h-19zm44-7h8v-2h6v1h5v1h4v1h-23zm-68 10h15v1h-15zm48 0h10v1h-10z"/>
      <path fill="#595087" d="M80 50V29h37v-2h12v-3h8v2h6v3h8v2h9v2h8v-3h5v-2h4v-2h4v2h4v3h6v3h7v-3h5v-2h3v-3h4v-2h5v2h3v2h4v2h7v-2h10v-3h21v25z"/>
      <path fill="#343968" d="M113 50V34h11v-3h11v-2h8v-3h4v-3h4v-2h4v3h3v2h3v2h3v3h4v2h3v2h7v3h13v-2h8v-2h9v-2h11v-2h20v-7h21v27z"/>
      <g fill="#242d58">
        <use v-for="x in [130,136,141,147,151,158,163,170,175,181,185,191,196,200,204,230,238,246,255]" :key="x" href="#ban-pine" :transform="`translate(${x} ${x%3+44}) scale(${.35+x%7*.07})`"/>
      </g>
      <path fill="#141e3b" d="M91 50V39h31v-3h16v4h12v-1h12v3h12v2h11v3h14v-1h4v-3h6v-2h9v-1h7v-1h13v-2h22v13z"/>
      <g fill="#121c37">
        <use href="#ban-pine" transform="translate(141 43) scale(1.25)"/>
        <use href="#ban-pine" transform="translate(155 43) scale(.9)"/>
        <use href="#ban-pine" transform="translate(245 42) scale(1.2)"/>
        <use href="#ban-pine" transform="translate(257 42) scale(1.7)"/>
      </g>
      <path fill="#743e52" d="M203 43h6v-2h9v-1h7v-1h12v2h-10v1h-7v1h-11v2h-6z"/>
      <path fill="#e08162" d="M209 41h9v-1h7v1h-5v1h-11z"/>
      <path fill="#3c2541" d="M223 38V27h12v2h2v3h2v4h2v4h-20z"/>
      <path fill="#ee7553" d="M221 39v-4h2v-4h2v-4h2v-2h7v3h2v4h2v4h2v3z"/>
      <path fill="#ffa267" d="M216 39v-3h2v-4h2v-3h2v-3h2v-2h3v3h1v3h2v3h1v3h2v3z"/>
      <path fill="#462946" d="M220 39v-3h2v-3h2v-4h1v3h1v4h2v3z"/>
      <path fill="#fff0a0" d="M224 33h1v6h-3v-2h2z"/>
    </g>
    <circle cx="211" cy="37" r="12" fill="url(#ban-glow)"/>
    <g shape-rendering="crispEdges">
      <path fill="#fe6a32" d="M208 39v-4h1v1h1v-5h1v2h2v4h1v-2h1v4h-2v1h-4v-1z"/>
      <path fill="#ffeb81" d="M210 39v-3h1v-2h1v3h1v2zM209 29h1v1h-1zm4-2h1v1h-1z"/>
    </g>
    <rect width="260" height="50" fill="url(#ban-shade)"/>
  </svg>
</template>
<style scoped>
.ban-landscape{width:100%;height:100%;position:absolute;inset:0;pointer-events:none}
</style>
