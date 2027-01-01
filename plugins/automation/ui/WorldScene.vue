<script setup>
import { useId } from "vue";

const prefix = "range-" + useId().replace(/[^a-zA-Z0-9_-]/g, "-") + "-";
const paint = name => "url(#" + prefix + name + ")";
const symbol = name => "#" + prefix + name;

// Stable, irregular silhouettes across re-renders and multiple instances.
let seed = 479;
function random() {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}
const rounded = n => Math.round(n * 10) / 10;
const ripples = Array.from({ length: 54 }, () => ({
  x: Math.floor(315 + random() * 540), y: Math.floor(168 + random() * 80),
  w: Math.ceil(3 + random() ** 2 * 54), opacity: rounded(.1 + random() * .45),
}));
const reflection = Array.from({ length: 26 }, (_, i) => ({
  x: Math.floor((random() - .5) * (28 + i * 2)), y: Math.floor(168 + i * 2.6),
  w: Math.ceil(random() * 30 + 7), opacity: rounded(.25 + random() * .65),
}));
function pines(points, spacing, height) {
  const trees = [];
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1], [right, bottom] = points[i];
    for (let j = x; j < right; j += spacing * (.6 + random())) {
      const size = height * (.3 + .8 * random()) / 80;
      const base = y + (bottom - y) * (j - x) / (right - x);
      trees.push("translate(" + rounded(j) + " " + rounded(base) + ") scale(" + size.toFixed(2) + ")");
    }
  }
  return trees;
}
const bluffs = pines([[275, 151], [350, 171], [421, 166], [490, 181]], 6, 37);
const shore = pines([[612, 186], [675, 171], [731, 165], [785, 150], [890, 137]], 6, 23);
const near = pines([[145, 177], [275, 192], [401, 219], [461, 252]], 15, 79);
const edge = pines([[765, 215], [813, 184], [902, 151], [972, 155]], 14, 85);
</script>

<template>
  <svg width="100%" height="100%" viewBox="0 0 960 252" preserveAspectRatio="xMidYMid slice"
    aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg"
    style="display:block;overflow:hidden;pointer-events:none">
    <defs>
      <linearGradient :id="prefix+'sky'" x2="0" y2="1">
        <stop stop-color="#078390"/><stop offset=".32" stop-color="#5fb8ad"/>
        <stop offset=".58" stop-color="#f9d39a"/><stop offset="1" stop-color="#ef8947"/>
      </linearGradient>
      <linearGradient :id="prefix+'lake'" x2=".04" y2="1">
        <stop stop-color="#ffcb77"/><stop offset=".22" stop-color="#95c9ad"/>
        <stop offset=".72" stop-color="#2a9294"/><stop offset="1" stop-color="#1d686e"/>
      </linearGradient>
      <linearGradient :id="prefix+'fade'">
        <stop stop-color="#062e33" stop-opacity=".94"/>
        <stop offset=".27" stop-color="#0a2a32" stop-opacity=".78"/>
        <stop offset=".48" stop-color="#0e333b" stop-opacity=".33"/>
        <stop offset=".72" stop-color="#21394b" stop-opacity="0"/>
      </linearGradient>
      <radialGradient :id="prefix+'light'">
        <stop stop-color="#fffbe2"/><stop offset=".24" stop-color="#ffeb96" stop-opacity=".8"/>
        <stop offset="1" stop-color="#fbaa45" stop-opacity="0"/>
      </radialGradient>
      <path :id="prefix+'pine'" d="M0 -80L-4 -62l2 -2 -6 14 5 -3 -8 16 6 -2 -4 8 -5 6 7 -2 -10 16 8 -3 -4 6 11 -4L-1 0H1L2 -12 14 -9 10 -15 17 -12 9 -23 13 -21 5 -36 11 -32 5 -45 9 -43 3 -57 6 -55Z"/>
      <path :id="prefix+'gull'" d="M-12 -4Q-4 -5 0 0Q5 -7 13 -6Q6 -5 0 3Q-4 -2 -12 -4"/>
      <path :id="prefix+'cloud'" d="M0 0h28l9 -4 8 1 10 -6 16 1 14 -9 9 1 3 -2 9 3 7 -1 9 8 7 -1 9 4 19 -2 19 6 18 1 -57 2 -36 -2 -11 2 -41 -1 -8 2Z"/>
    </defs>

    <g>
      <path :fill="paint('sky')" d="M0 0H960V252H0Z"/>
      <ellipse cx="578" cy="110" rx="208" ry="134" :fill="paint('light')"/>
      <circle cx="578" cy="110" r="37" fill="#ffe594" opacity=".45"/>
      <circle cx="578" cy="110" r="31" fill="#fff5b7"/>
      <g fill="#fff5c7">
        <use :href="symbol('cloud')" transform="translate(335 65) scale(1 .82)" opacity=".56"/>
        <use :href="symbol('cloud')" transform="translate(602 54) scale(.49 .32)" opacity=".62"/>
        <use :href="symbol('cloud')" transform="translate(702 73) scale(1.25 1.45)" opacity=".45"/>
        <use :href="symbol('cloud')" transform="translate(517 118) scale(.76 .17)" opacity=".88"/>
        <path d="M393 74h77l-34 2zm295 8h64l-38 2zm-123 13h-45l-14 2z" opacity=".7"/>
      </g>
      <path fill="#97ad94" d="M0 138L183 34 342 103 396 86 443 104 474 92 513 121 525 118 547 131 596 124 619 108 631 112 657 86 666 94 700 73 758 113 832 74 960 99V172H0Z"/>
      <path fill="#ffd891" opacity=".7" d="M396 86l47 18 31 -12 40 29 -43 -20 -19 13zm222 22 13 4 26 -26 -6 12 -19 20zm48 -14 34 -21 -19 20 -9 1 -14 7z"/>
      <path fill="#589488" d="M0 67l289 20 32 30 46 -17 38 20 19 -1 48 20 30 -10 35 14 54 3 44 -15 47 -28 51 7 34 -13 32 7 66 -38 34 37 61 -14v82H0Z"/>
      <path fill="#367e76" d="M0 146l289 -44 41 17 39 11 30 6 23 -3 23 9 31 4 32 -1 32 8 39 6 57 -7 83 -28 36 -11 42 5 83 -22 80 -8v82H0Z"/>
      <path fill="#e5ce86" opacity=".67" d="M488 151l56 4 85 -6 -67 8zm62 10 41 -1 32 -3 -24 5z"/>
      <path :fill="paint('lake')" d="M0 165H960V252H0Z"/>
      <g fill="#fff0b5">
        <rect v-for="(r,i) in reflection" :key="i" :x="570+r.x" :y="r.y" :width="r.w" height="1.6" :opacity="r.opacity"/>
        <rect v-for="(r,i) in ripples" :key="'l'+i" :x="r.x" :y="r.y" :width="r.w" :opacity="r.opacity" height="1.3"/>
      </g>
      <path fill="#267068" d="M0 84L264 129 275 151 348 170 420 165 509 182 444 188 0 215ZM603 185l61 -15 60 -5 97 -32 139 -8v65l-231 1z"/>
      <g fill="#21695d">
        <use v-for="(t,i) in bluffs" :key="i" :href="symbol('pine')" :transform="t"/>
        <use v-for="(t,i) in shore" :key="'r'+i" :href="symbol('pine')" :transform="t"/>
      </g>
      <path fill="#164b46" d="M960 87l-108 45 -78 11 -31 -3 -58 6 -48 25 -15 24 53 8 89 19H960Z"/>
      <path fill="#8e8d4f" d="M619 196l18 -26 48 -26 59 -5 24 3 -14 6 -59 6 -21 13 -14 -1 -26 23z"/>
      <path fill="#f5b64c" d="M630 179l7 -10 49 -26 54 -5 -52 9 -17 11z"/>
      <g transform="translate(705 143)">
        <path d="M-20 3l7 -52h28l7 49m-39 -15h35m-32 -33 32 33 -36 17m37 -3 -35 -15 30 -31" fill="none" stroke="#273f37" stroke-width="3"/>
        <path d="M-14 -47h28L5 -58h-12z" fill="#8c553a"/>
        <path d="M-18 -67h36v21h-36z" fill="#a3512d"/>
        <path d="M-17 -65H9v12h-26z" fill="#fedb83"/>
        <path d="M9 -66h9v19H9zM-19 -53h38v3h-38z" fill="#4d4232"/>
        <path stroke="#623d2f" stroke-width="2" d="M-11 -66v14m7 -14v14m7 -14v14M0 -76v-13"/>
        <path d="M-25 -66l19 -11 19 2 12 10z" fill="#283f39"/>
        <path d="M-24 -66l17 -12 15 1 -10 9zM1 -89l11 3 -11 3z" fill="#ee753b"/>
        <path stroke="#302e29" stroke-width="2" fill="none" d="M-24 -46v-8h48v8m-51 0h54m-48 49 36 -48"/>
      </g>
      <g fill="#164b46">
        <use :href="symbol('pine')" transform="translate(746 147) scale(.86)"/>
        <use :href="symbol('pine')" transform="translate(770 154) scale(1.14)"/>
        <use :href="symbol('pine')" transform="translate(664 167) scale(.51)"/>
        <use :href="symbol('pine')" transform="translate(645 180) scale(.33)"/>
      </g>
      <path fill="#133f3f" d="M0 106L309 149l67 36 60 24 28 43H0ZM620 196l37 -14 51 -22 57 -7 64 -27 131 -4v130H845l-56 -11 -32 -24z"/>
      <g fill="#123c3d">
        <use :href="symbol('pine')" transform="translate(377 198) scale(1.43)"/>
        <use :href="symbol('pine')" transform="translate(421 213) scale(.85)"/>
        <use :href="symbol('gull')" transform="translate(534 80) scale(.76)"/>
        <use :href="symbol('gull')" transform="translate(514 92) scale(.46)"/>
        <use :href="symbol('gull')" transform="translate(633 64) scale(.47)"/>
      </g>
    </g>

    <g fill="#082f36">
      <path d="M0 87l189 60 91 37 70 8 52 22 49 14 28 15 32 9H0ZM666 252l46 -17 36 -8 31 -30 58 -34 49 -22 74 -32v143Z"/>
      <use v-for="(t,i) in near" :key="i" :href="symbol('pine')" :transform="t"/>
      <use v-for="(t,i) in edge" :key="'e'+i" :href="symbol('pine')" :transform="t"/>
      <use :href="symbol('pine')" transform="translate(325 215) scale(2.18)"/>
      <use :href="symbol('pine')" transform="translate(264 206) scale(2.61)"/>
      <use :href="symbol('pine')" transform="translate(867 195) scale(2.26)"/>
      <use :href="symbol('pine')" transform="translate(829 197) scale(1.78)"/>
    </g>
    <path :fill="paint('fade')" d="M0 0H960V252H0Z"/>
  </svg>
</template>
