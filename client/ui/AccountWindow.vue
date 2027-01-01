<script setup>
import { onMounted, onUnmounted, ref } from "vue";

const windowCanvas = ref(null);
const tau = Math.PI * 2;
let dispose;

// Cache the lit sphere, including the latitude bands and atmospheric scattering.
// The camera and ring plane move independently, without per-frame pixel reads.
function planetTexture() {
  const surface = document.createElement("canvas");
  const size = 320;
  surface.width = surface.height = size;
  const ctx = surface.getContext("2d");
  const pixels = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const x = (((i % size) + 0.5) * 2) / size - 1;
    const y = ((Math.floor(i / size) + 0.5) * 2) / size - 1;
    const r = Math.hypot(x, y);
    if (r > 1) continue;
    const z = Math.sqrt(1 - r * r);
    const light = -0.63 * x - 0.77 * y + 0.12 * z;
    const rim = (1 - z) ** 3;
    const latitude = Math.asin(0.976 * y + 0.216 * z);
    const u = latitude + 0.022 * Math.sin(12 * x + 6 * latitude) + 0.009 * Math.cos(27 * x - 20 * latitude);
    const bands = 0.8 + 0.12 * Math.sin(18 * u) + 0.07 * Math.cos(45 * u) + 0.04 * Math.sin(120 * u);
    const lit = Math.max(0, light + 0.12) ** 0.72 * bands;
    const blue = Math.max(0, light) ** 3;
    const dusk = Math.max(0, -x + y * 0.38) * (1 - z);
    const edge = Math.exp((r - 1) * 60);
    pixels.data.set(
      [
        17 + 92 * lit + 76 * rim + 94 * dusk + 60 * edge,
        13 + 64 * lit + 110 * blue + 95 * rim + 40 * edge,
        48 + 200 * lit + 95 * blue + 150 * rim + 80 * dusk + 70 * edge,
        255 * Math.min(1, ((1 - r) * size) / 2),
      ],
      i * 4,
    );
  }
  ctx.putImageData(pixels, 0, 0);
  return surface;
}

function start(canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const frame = canvas.parentElement;
  const planet = planetTexture();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const stars = Array.from({ length: 210 }, () => ({
    x: Math.random(),
    y: Math.random(),
    depth: Math.random(),
    phase: Math.random() * tau,
  }));
  let width,
    height,
    visible = true,
    raf = 0,
    last = 0,
    time = 0;
  let targetX = 0,
    targetY = 0,
    mouseX = 0,
    mouseY = 0;

  function glow(x, y, radius, color) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0, color);
    g.addColorStop(1, "transparent");
    ctx.fillStyle = g;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function sky(cx, cy, radius) {
    ctx.globalCompositeOperation = "lighter";
    glow(cx - radius * 0.75, cy - radius * 0.45, radius * 2.9, "#374fc4bb");
    glow(cx + radius * 1.3, cy + radius * 0.7, radius * 3.6, "#7022bc8a");
    glow(cx - radius * 3.2, cy + radius * 1.3, radius * 2.6, "#1b65ab66");
    for (const star of stars) {
      const d = star.depth;
      const x = ((star.x * width + time * (3 + 23 * d ** 3)) % width) + mouseX * (6 + 48 * d ** 2);
      const y = star.y * (height + 40) - 20 + mouseY * (3 + 16 * d) + Math.sin(time + star.phase) * d * 4;
      const size = 0.35 + 0.88 * d ** 4;
      ctx.globalAlpha = 0.52 + 0.32 * Math.sin(time * 2 + star.phase);
      ctx.fillStyle = "#cae1ff";
      ctx.beginPath();
      ctx.arc(x, y, size, 0, tau);
      ctx.fill();
      if (d > 0.95) glow(x, y, 5, "#85aaffaa");
    }
    ctx.globalAlpha = 1;
    // A short meteor crossing the distant layer.
    const progress = ((time + 0.25) % 4.5) / 1.35;
    if (progress < 1) {
      const x = cx - width * (0.12 + progress * 0.25);
      const y = height * (0.04 + progress * 0.92);
      const trail = ctx.createLinearGradient(x, y, x + width * 0.1, y - height * 0.37);
      trail.addColorStop(0, "#dceaff");
      trail.addColorStop(1, "transparent");
      ctx.globalAlpha = Math.sin(progress * Math.PI);
      ctx.strokeStyle = trail;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + width * 0.1, y - height * 0.37);
      ctx.stroke();
      glow(x, y, 7, "#9be8ff");
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = "source-over";
  }

  // Orthographic projection of the circular orbits. Draw the far half before the globe.
  function orbits(r, tilt, near) {
    ctx.save();
    ctx.scale(1, tilt);
    const gradient = ctx.createLinearGradient(-r * 3, 0, r * 3, 0);
    gradient.addColorStop(0, "#4a76ff66");
    gradient.addColorStop(0.23, "#7de7ff");
    gradient.addColorStop(0.47, "#cecdff");
    gradient.addColorStop(0.76, "#a078ff");
    gradient.addColorStop(1, "#f1a2ff77");
    ctx.strokeStyle = gradient;
    const start = near ? 0 : Math.PI;
    for (const [distance, thickness, opacity] of [
      [1.46, 0.02, 0.52],
      [1.85, 0.5, 0.17],
      [1.93, 0.26, 0.34],
      [1.76, 0.06, 0.8],
      [2.02, 0.035, 0.95],
      [2.19, 0.015, 0.9],
      [2.31, 0.055, 0.45],
      [2.72, 0.018, 0.58],
      [3.4, 0.012, 0.36],
    ]) {
      ctx.lineWidth = r * thickness;
      ctx.globalAlpha = opacity * (near ? 1 : 0.65);
      ctx.beginPath();
      ctx.arc(0, 0, distance * r, start, start + Math.PI);
      ctx.stroke();
    }
    ctx.restore();
    for (let i = 0; i < 6; i++) {
      const distance = [1.76, 2.02, 2.19, 2.31, 2.72, 3.4][i];
      const angle = i * 2.3 + (time * 2.8) / distance ** 1.5;
      if (Math.sin(angle) >= 0 !== near) continue;
      const x = r * distance * Math.cos(angle);
      const y = r * distance * tilt * Math.sin(angle);
      glow(x, y, 11, i % 2 ? "#c787ff" : "#72cfff");
      ctx.fillStyle = "#ecfaff";
      ctx.beginPath();
      ctx.arc(x, y, i === 4 ? 2.7 : 1.65, 0, tau);
      ctx.fill();
    }
  }

  function draw() {
    const small = width <= 520;
    const r = Math.min(54, height * 0.34, width * 0.105);
    const cx = width * (small ? 0.77 : 0.574) + r * (0.3 * Math.sin(time * 0.84) + 0.68 * mouseX);
    const cy = height * (small ? 0.47 : 0.5) + r * (0.13 * Math.cos(time * 1.23) + 0.26 * mouseY);
    ctx.clearRect(0, 0, width, height);
    sky(cx, cy, r);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.23 + Math.sin(time * 0.78) * 0.105 + mouseX * 0.13);
    const tilt = 0.28 + Math.sin(time * 0.98) * 0.08 + mouseY * 0.095;
    orbits(r, tilt, false);
    glow(-0.5 * r, -0.64 * r, r * 1.3, "#74cfffce");
    ctx.drawImage(planet, -r, -r, 2 * r, 2 * r);
    orbits(r, tilt, true);
    ctx.restore();
  }

  function tick(now) {
    const delta = Math.min((now - last) / 1000, 0.05);
    if (delta >= 0.016) {
      last = now;
      time += delta;
      const easing = 1 - Math.exp(-delta * 7);
      mouseX += (targetX - mouseX) * easing;
      mouseY += (targetY - mouseY) * easing;
      draw();
    }
    raf = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(raf);
    if (!visible || document.hidden || !width || !height) return;
    if (reduced.matches) {
      time = mouseX = mouseY = 0;
      draw();
    } else {
      draw();
      raf = requestAnimationFrame(tick);
    }
  }
  function resize() {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    sync();
  }
  function move(event) {
    if (reduced.matches || event.pointerType === "touch") return;
    const bounds = canvas.getBoundingClientRect();
    targetX = (2 * (event.clientX - bounds.left)) / bounds.width - 1;
    targetY = (2 * (event.clientY - bounds.top)) / bounds.height - 1;
  }
  function reset() {
    targetX = targetY = 0;
  }
  const size = new ResizeObserver(resize);
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  });
  size.observe(canvas);
  visibility.observe(canvas);
  frame.addEventListener("pointermove", move);
  frame.addEventListener("pointerleave", reset);
  reduced.addEventListener("change", sync);
  document.addEventListener("visibilitychange", sync);
  return () => {
    cancelAnimationFrame(raf);
    size.disconnect();
    visibility.disconnect();
    frame.removeEventListener("pointermove", move);
    frame.removeEventListener("pointerleave", reset);
    reduced.removeEventListener("change", sync);
    document.removeEventListener("visibilitychange", sync);
  };
}

onMounted(() => {
  if (window.ResizeObserver && window.IntersectionObserver && window.matchMedia)
    dispose = start(windowCanvas.value);
});
onUnmounted(() => dispose?.());
</script>

<template>
  <canvas ref="windowCanvas" aria-hidden="true" />
</template>

<style scoped>
canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: -2;
}
</style>
