<script setup>
import { onMounted, onUnmounted, ref } from 'vue'

const scene = ref(null)
let observer

// Draw at a fixed pixel pitch. Narrow screens show less sky around the island.
function paint() {
  const canvas = scene.value
  const ratio = canvas.clientWidth / canvas.clientHeight
  if (!ratio || !Number.isFinite(ratio)) return
  const h = Math.max(128, Math.round(404 / ratio))
  const w = Math.round(h * ratio)
  if (canvas.width === w && canvas.height === h) return
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  let seed = 357
  const rand = n => Math.floor(((seed = seed * 16807 % 2147483647) / 2147483647) * n)
  function rect(x, y, width, height, color) {
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x), Math.round(y), width, height)
  }
  function disk(x, y, radius, color, stretch = 1) {
    for (let i = -radius; i <= radius; i++) {
      const r = Math.round(Math.sqrt(radius * radius - i * i) * stretch)
      rect(x - r, y + i, r * 2 + 1, 1, color)
    }
  }
  function halo(x, y, radius, color) {
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius)
    light.addColorStop(0, color)
    light.addColorStop(1, 'transparent')
    rect(x - radius, y - radius, radius * 2, radius * 2, light)
  }
  function star(x, y, color, r = 1) {
    rect(x - r, y, 2 * r + 1, 1, color)
    rect(x, y - r, 1, 2 * r + 1, color)
    rect(x, y, 1, 1, '#fff9f1')
  }

  const sky = ctx.createLinearGradient(0, 0, 0, h)
  const colors = ['#151444', '#373990', '#8565c9', '#ec95cd', '#7956b3']
  colors.forEach((c, i) => sky.addColorStop(i / 4, c))
  rect(0, 0, w, h, sky)
  halo(w * .8, 38, 124, '#8a66efab')
  for (let i = 0; i < w * .55; i++) {
    const x = rand(w), y = rand(Math.round(h * .57))
    if (rand(17) === 0) star(x, y, '#e9ccfd')
    else rect(x, y, 1, 1, ['#ab9ff8', '#827ee3', '#ffd9f0'][rand(3)])
  }
  const moon = Math.round(w * .605), top = Math.round(h * .25)
  halo(moon, top, 40, '#b8defd90')
  disk(moon, top, 10, '#bfbcff')
  disk(moon, top - 1, 9, '#ecf6ff')
  disk(moon + 3, top + 2, 3, '#d7dcff')
  disk(moon - 4, top - 4, 2, '#d7dcff')
  for (const [x, y, n] of [[w * .49, 27, 25], [w * .91, 30, 32], [w * .66, 17, 13]]) {
    for (let i = 0; i < n; i++) rect(x + i, y - Math.floor(i / 2), 1, 1, 'rgba(199,218,255,' + (1 - i / n) + ')')
    star(x, y, '#d0ecff')
  }
  for (let i = 0; i < w / 24; i++) {
    const x = rand(w), y = Math.round(h * .3) + rand(Math.round(h * .35))
    for (let j = 0; j < 7; j++) rect(x + rand(31), y - rand(5), 5 + rand(25), 1 + rand(3), '#ffc2ec29')
  }
  // Each ridge uses a different wavelength and silhouette, with conifers at the front.
  for (const [layer, ink] of ['#7161b9', '#504899', '#343775', '#202659', '#111735'].entries()) {
    for (let x = 0; x < w; x++) {
      const t = x / (18 - layer * 1.7) + layer * 2.6
      const crest = Math.abs(Math.sin(t * .51)) * 22 + Math.sin(t * 2.1) * 3 + Math.sin(t * .12) * 7
      const y = Math.round(h * (.47 + layer * .104) + crest + rand(3))
      rect(x, y, 1, h, ink)
      if (layer >= 2 && !rand(5)) {
        const size = 4 + rand(3 * layer)
        for (let j = 0; j < size; j++) {
          const side = Math.floor(j * .23 + (j % 4) * .32)
          rect(x - side, y - size + j, 1 + side * 2, 1, ink)
        }
      }
    }
  }

  ctx.save()
  ctx.translate(Math.min(w - 92, Math.round(w * .79)), Math.round(h * .62))
  // The lower edge of the island is made of fractured, tapered basalt columns.
  for (let x = -80; x < 80;) {
    const width = 3 + rand(6)
    const depth = Math.round((1 - Math.abs(x) / 81) * 32 + rand(10) + 3)
    rect(x, 0, width, depth, '#211b48')
    rect(x, 3, width - 1, depth - 5, '#392759')
    rect(x, 5, 1, depth - 6, '#65407c')
    for (let i = 0; i < depth / 3; i++) {
      rect(x + rand(width - 1), rand(depth), 2, 2, rand(2) ? '#241b45' : '#502d61')
    }
    x += width
  }
  for (let x = -83; x <= 83; x++) {
    const y = rand(3) - 2
    rect(x, y, 1, 4 + rand(5), '#133851')
    rect(x, y, 1, 2 + rand(4), '#167780')
    rect(x, y, 1, 1 + rand(2), '#39c6a8')
    if (rand(3) === 0) rect(x, y - rand(3), 1, 2, '#94fbbf')
    if (!rand(5)) {
      const end = 8 + rand(18)
      rect(x, 2, 1, end, '#156175')
      for (let i = 4; i < end; i += 3) rect(x - rand(3), i, 2, 2, rand(3) ? '#1f9490' : '#51deac')
    }
  }
  for (let x = -22; x < -13; x++) {
    const water = ctx.createLinearGradient(0, 0, 0, 48)
    water.addColorStop(0, ['#a1fafa', '#3dbfe6', '#53e4ec'][rand(3)])
    water.addColorStop(1, '#35a4e300')
    rect(x, 0, 1, 48, water)
    rect(x, rand(23), 1, 2 + rand(5), '#dcffff82')
  }
  halo(-18, 4, 16, '#75fff870')

  // Timber cottage, shingled roof, chimney, warm windows and porch lanterns.
  rect(-57, -21, 30, 19, '#27152f')
  for (let y = -19; y < -2; y += 3) rect(-55, y, 26, 2, '#80435b')
  rect(-51, -30, 5, 10, '#552745')
  rect(-52, -31, 7, 2, '#bc6881')
  for (let i = 0; i < 5; i++) disk(-49 - i * 2, -35 - i * 3, i + 1, '#ffd8fc37')
  for (let i = 0; i < 17; i++) {
    const y = -33 + i
    rect(-44 - i, y, 5 + i * 2, 1, '#351c42')
    rect(-43 - i, y, 3 + i * 2, 1, i % 3 ? '#ac496e' : '#74315b')
    rect(-43 - i, y, 3, 1, '#ff9397')
    if (i > 3) rect(-38 - i, y, i * 2 - 7, 1, '#613147')
  }
  rect(-46, -13, 8, 11, '#361932')
  rect(-45, -12, 6, 10, '#aa4d42')
  rect(-41, -7, 1, 1, '#ffd780')
  for (const [x, y] of [[-52, -11], [-32, -11], [-42, -21]]) {
    halo(x, y, 10, '#ff9934aa')
    rect(x - 3, y - 3, 7, 7, '#50223b')
    rect(x - 2, y - 2, 5, 5, '#fff1a4')
    rect(x, y - 2, 1, 5, '#b95035')
    rect(x - 2, y, 5, 1, '#b95035')
  }

  // A branching cherry tree lit from above. Dappled clusters overlap at different depths.
  halo(24, -42, 56, '#fa5be49c')
  function branch(x, y, dx, dy, width) {
    const n = Math.max(Math.abs(dx), Math.abs(dy))
    for (let i = 0; i <= n; i++) {
      const r = Math.ceil(width * (1 - .8 * i / n))
      const px = x + dx * i / n, py = y + dy * i / n
      disk(px, py, r, '#371b4d')
      rect(px - r + 1, py, 2, 2, '#a44380')
    }
  }
  branch(19, -4, -14, 0, 3)
  branch(23, -4, 12, 1, 3)
  branch(20, -8, 7, -26, 6)
  branch(22, -16, -25, -22, 4)
  branch(22, -13, 29, -23, 4)
  branch(26, -23, -8, -32, 3)
  for (const [x, y, size] of [[-5,-36,11],[52,-37,12],[9,-46,13],[38,-49,15],[23,-57,13],[20,-39,12],[5,-33,7],[39,-34,8]]) {
    for (let i = 0; i < 21; i++) {
      const px = x + rand(size * 2) - size, py = y - Math.floor(i / 1.65) + 6
      const r = 3 + rand(6)
      disk(px, py, r, '#862d86', 1.4)
      disk(px, py - 2, r - 1, '#d33d9d', 1.5)
      disk(px, py - 4, r - 2, '#ff70bf', 1.45)
      for (let j = 0; j < 7; j++) rect(px - r + rand(2 * r), py - r - rand(3), 2, 1, '#ffc5e6')
    }
  }
  for (let i = 0; i < 110; i++) {
    const x = rand(102) - 29, y = -rand(67) - 4
    rect(x, y, rand(2) + 1, 1, rand(2) ? '#ffc1f4' : '#f474d2')
  }
  for (const x of [-70, -24, -5, 46, 65]) {
    const y = x === -5 || x === 46 ? -14 : -7
    rect(x, y, 1, x === -5 || x === 46 ? -15 : 6, '#362044')
    halo(x, y, 10, '#ffb650be')
    rect(x - 1, y - 2, 3, 5, '#ff964e')
    rect(x, y - 1, 1, 3, '#fffd99')
  }
  ctx.restore()

  const shade = ctx.createLinearGradient(0, 0, w, 0)
  shade.addColorStop(0, '#090e2be8')
  shade.addColorStop(.32, '#101436ca')
  shade.addColorStop(.62, '#19113800')
  rect(0, 0, w, h, shade)
}

onMounted(() => {
  paint()
  if (typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(paint)
  observer.observe(scene.value)
})
onUnmounted(() => observer?.disconnect())
</script>

<template>
  <canvas ref="scene" class="night-sky" aria-hidden="true" />
</template>

<style scoped>
.night-sky {
  position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none;
  image-rendering: pixelated;
}
</style>
