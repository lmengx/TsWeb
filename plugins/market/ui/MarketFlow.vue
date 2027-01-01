<script setup>
import { onMounted, onUnmounted, ref } from 'vue';

const canvas = ref(null);
const width = 800, height = 300;
const tau = Math.PI * 2;
const strands = [];
const ripples = [];
const plucks = [];
const lifetime = 1.5;
const pulls = [];
let grip = null;
let elapsed = 0, frame = 0;

function hover(event) {
  if (!frame || grip || event.pointerType !== 'mouse' || event.buttons) return;
  const { offsetX: x, offsetY: y } = event;
  const prev = ripples.at(-1);
  if (plucks.length && elapsed-plucks.at(-1).start < .16) return;
  if (prev && (elapsed-prev.start < .19 || Math.hypot(x-prev.x,y-prev.y) < 35)) return;
  ripples.push({ x, y, start: elapsed });
}

// Bind each impulse to a strand in the last rendered surface, even between folds.
function press(event) {
  if (!frame || grip || !strands.length || event.button !== 0 || !event.isPrimary) return;
  const sx = canvas.value.clientWidth / width, sy = canvas.value.clientHeight / height;
  const px = event.offsetX, py = event.offsetY;
  let best = Infinity, hit;
  strands.forEach((points, index) => {
    for (let j = 0; j < points.length; j += 2) {
      const x = points[j], y = points[j+1];
      if (x > width || y < 0 || y > height) continue;
      const distance = (x*sx-px)**2 + (y*sy-py)**2;
      if (distance >= best) continue;
      best = distance;
      hit = { index, x, y, direction: py-y*sy < -3 ? -1 : 1 };
    }
  });
  if (!hit) return;
  canvas.value.setPointerCapture(event.pointerId);
  grip = {
    ...hit, id: event.pointerId, originX: event.clientX, originY: event.clientY,
    dx: 0, dy: 0, vx: 0, vy: 0, moveX: 0, moveY: 0, dragging: false, start: elapsed
  };
  if (pulls.length >= 4) pulls.shift();
  pulls.push(grip);
  // Fade overlapping impulses instead of stacking displacement on rapid clicks.
  for (const p of plucks) {
    if (Math.abs(p.index-hit.index) < 15 && p.release == null) p.release = elapsed;
  }
}

function move(event) {
  if (!grip) return hover(event);
  if (event.pointerId !== grip.id) return;
  const x = event.clientX - grip.originX, y = event.clientY - grip.originY;
  if (!grip.dragging && Math.hypot(x,y) < 3) return;
  grip.dragging = true;
  grip.moveX = x * width / canvas.value.clientWidth;
  grip.moveY = y * height / canvas.value.clientHeight;
}

function release(event) {
  if (!grip || (event.pointerId != null && event.pointerId !== grip.id)) return;
  const pull = grip;
  grip = null;
  pull.end = elapsed;
  // Limit the momentum of a flick without changing the position on release.
  const speed = Math.hypot(pull.vx,pull.vy);
  if (speed > 1050) {
    pull.vx *= 1050/speed;
    pull.vy *= 1050/speed;
  }
  if (canvas.value?.hasPointerCapture(pull.id)) canvas.value.releasePointerCapture(pull.id);
  if (event.type === 'pointerup') {
    if (plucks.length >= 4) plucks.shift();
    plucks.push({
      index: pull.index, x: pull.x, start: elapsed,
      direction: pull.dragging ? -.45 * Math.sign(pull.dy) : pull.direction
    });
  }
  if (!pull.dragging) pulls.pop();
}

function reset() {
  if (grip) release({ type: 'cancel' });
  pulls.length = ripples.length = plucks.length = 0;
}

// Follow the pointer with a critically damped spring. After release use the
// same position and velocity with less damping, independent of frame rate.
function spring(value, velocity, target, dt, held) {
  const x = value-target;
  const decay = held ? 62 : 7.8;
  const fade = Math.exp(-decay*dt);
  const frequency = held ? 0 : 14;
  const c = Math.cos(frequency*dt);
  const s = held ? dt : Math.sin(frequency*dt)/frequency;
  const next = x*c + (velocity+decay*x)*s;
  const speed = velocity*c - (decay*velocity+(decay*decay+frequency*frequency)*x)*s;
  return [target+next*fade, speed*fade];
}

function ordinate(points, x) {
  for (let j = 2; j < points.length; j += 2) {
    if (points[j] < x) continue;
    const fraction = (x-points[j-2])/(points[j]-points[j-2]);
    return points[j-1] + (points[j+1]-points[j-1])*fraction;
  }
  return points.at(-1);
}

function elasticLimit(value, free, extra) {
  const beyond = Math.abs(value) - free;
  return beyond <= 0 ? value : Math.sign(value) * (free + extra*Math.tanh(beyond/extra));
}

function pullStrands(pull, dt, highlights) {
  const held = pull === grip;
  let tx = 0, ty = 0;
  if (held) {
    const drift = ordinate(strands[pull.index],pull.x) - pull.y;
    tx = elasticLimit(pull.moveX,130,138);
    ty = elasticLimit(pull.moveY-drift,76,82);
  }
  [pull.dx,pull.vx] = spring(pull.dx,pull.vx,tx,dt,held);
  [pull.dy,pull.vy] = spring(pull.dy,pull.vy,ty,dt,held);
  const stretch = Math.hypot(pull.dx,pull.dy);
  const spread = 112 + .88*stretch;
  const glow = Math.min(1,(elapsed-pull.start)*12) * (held ? 1 : Math.exp(-8*(elapsed-pull.end)));
  for (let i=0; i<strands.length; i++) {
    const offset = (i-pull.index)/(strands.length*.15);
    if (Math.abs(offset)>2.5) continue;
    const points = strands[i];
    const weight = Math.exp(-offset*offset);
    const dx = pull.dx*weight, dy = pull.dy*weight;
    const edge = dx > 0 ? points[0] : points.at(-2);
    for (let j=0; j<points.length; j+=2) {
      const delta = points[j]-pull.x;
      const u = delta/spread;
      let falloff = Math.exp(-u*u);
      // Anchor the trailing end so a long pull cannot expose the cut ends.
      if (delta*dx < 0) {
        const t = delta/(edge-pull.x);
        falloff *= 1-t*t*(3-2*t);
      }
      points[j] += dx*falloff;
      points[j+1] += dy*falloff;
    }
    const amount = glow * weight**6 * (.46+.24*Math.min(1,stretch/90));
    if (amount > .01) highlights.push({points, amount, offset, x: pull.x+dx+offset*24, distance: 0});
  }
}

function hoverFronts(sx, sy) {
  while (ripples.length && elapsed - ripples[0].start >= 1.18) ripples.shift();
  return ripples.map(({x, y, start}) => {
    const age = elapsed - start, radius = age * 106;
    const fade = (1-age/1.18)**2 * Math.min(1,age*10);
    return { x, y, radius, strength: 3.2*fade, fade,
      reach: (radius+58)**2, cx: x/sx, cy: y/sy };
  });
}

function drawHighlights(ctx, waves, sx, sy) {
  ctx.save();
  ctx.scale(1/sx,1/sy);
  ctx.globalCompositeOperation = 'source-atop';
  for (const { x, y, radius, fade } of waves) {
    const outer = radius+32;
    const light = ctx.createRadialGradient(x,y,Math.max(0,radius-32),x,y,outer);
    light.addColorStop(0, '#9485ff00');
    light.addColorStop(.5, '#e4ecff');
    light.addColorStop(1, '#89caff00');
    ctx.globalAlpha = fade * .26;
    ctx.fillStyle = light;
    ctx.fillRect(x-outer,y-outer,2*outer,2*outer);
  }
  ctx.restore();
}

function crest(d) {
  return Math.abs(d) < 3 ? (1-2*d*d)*Math.exp(-d*d) : 0;
}

// A plucked band releases two travelling crests. Neighbouring strands respond
// later and travel at slightly different speeds so the light fans out.
function deform(points, i, pulse, highlights) {
  const offset = (i-pulse.index) / (strands.length*.11);
  if (Math.abs(offset) > 1.5) return;
  const age = elapsed - pulse.start;
  const t = (age - .034*offset*offset) / lifetime;
  if (t <= 0 || t >= 1) return;
  const release = pulse.release == null ? 1 : Math.max(0,1-(elapsed-pulse.release)/.23);
  const attack = Math.min(1,t*19);
  const amount = release * Math.exp(-1.6*offset*offset) * (1-t)**1.5 * attack*attack*(3-2*attack);
  if (amount < .005) return;
  const travel = Math.max(0,(t-.05)/.95);
  const distance = (2*travel-travel*travel) * (455 + 56*offset);
  const spread = 54 + 32*t;
  const amplitude = pulse.direction * amount * 11 / (1 + Math.exp(-((distance/spread)**2)));
  for (let j = 0; j < points.length; j += 2) {
    const d = points[j]-pulse.x;
    points[j+1] += amplitude * (crest((d-distance)/spread) + crest((d+distance)/spread));
  }
  highlights.push({ points, amount, distance, x: pulse.x, offset });
}

function drawPlucks(ctx, highlights) {
  ctx.save();
  const peak = getComputedStyle(ctx.canvas).color;
  for (const {points, amount, distance, x, offset} of highlights) {
    for (const side of [-1,1]) {
      const head = x+distance*side;
      const tail = distance === 0 ? 55 : Math.min(120,distance+24);
      if (head < -tail || head > width+tail) continue;
      const shine = ctx.createLinearGradient(head-side*tail,0,head+side*30,0);
      shine.addColorStop(0,'#7367ff00');
      shine.addColorStop(.36,'#8a89ff80');
      shine.addColorStop(tail/(tail+30),peak);
      shine.addColorStop(1,'#809eff00');
      ctx.beginPath();
      for (let j = 0; j < points.length; j += 2) {
        const d = side*(points[j]-head);
        if (d >= -tail-12 && d <= 42) ctx.lineTo(points[j],points[j+1]);
      }
      ctx.strokeStyle = shine;
      ctx.lineWidth = 9;
      ctx.globalAlpha = amount*.12;
      ctx.stroke();
      ctx.lineWidth = 1.55;
      ctx.globalAlpha = amount*(.84+.16*Math.cos(offset*18));
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Use the same samples at rest and in motion to avoid a visible jump on hover.
function strand(points, waves, sx, sy, x0, y0) {
  points.length = 0;
  points.push(x0,y0);
  return (x1,y1,x2,y2,x3,y3) => {
    const count = Math.ceil((x3-x0)*sx/4) + 16;
    for (let i = 1; i <= count; i++) {
      const t = i/count, u = 1-t;
      const a = u*u*u, b = 3*u*u*t, c = 3*u*t*t, d = t*t*t;
      const x = a*x0 + b*x1 + c*x2 + d*x3;
      const y = a*y0 + b*y1 + c*y2 + d*y3;
      let dx = 0, dy = 0;
      for (const wave of waves) {
        const rx = x-wave.cx, ry = y-wave.cy;
        const r2 = (rx*sx)**2 + (ry*sy)**2;
        if (r2 > wave.reach) continue;
        const r = Math.sqrt(r2);
        const delta = r - wave.radius;
        if (delta < -58) continue;
        const bend = wave.strength * Math.cos(delta*.089) * Math.exp(-delta*delta/840) / Math.max(16,r);
        dx += rx*bend;
        dy += ry*bend;
      }
      points.push(x+dx,y+dy);
    }
    x0 = x3;
    y0 = y3;
  };
}

function render(ctx, dt = 0) {
  const sx = ctx.canvas.clientWidth/width, sy = ctx.canvas.clientHeight/height;
  if (!sx || !sy) return;
  const waves = hoverFronts(sx,sy);
  while (plucks.length && elapsed - plucks[0].start >= lifetime+.08) plucks.shift();
  const highlights = [];
  const phase = elapsed * tau / 16;
  const lift = 21*Math.sin(phase);
  const drift = 28*Math.sin(phase+.8);
  ctx.clearRect(0,0,width,height);
  const color = ctx.createLinearGradient(50,0,width,0);
  color.addColorStop(0, '#5c54ed00');
  color.addColorStop(.25, '#5b48fb');
  color.addColorStop(.52, '#a576fd');
  color.addColorStop(.75, '#6369fe');
  color.addColorStop(1, '#52a7fc');
  const glint = ctx.createLinearGradient(0,0,width,0);
  glint.addColorStop(0,'#928bfa00');
  glint.addColorStop(.32,'#cbb4ff');
  glint.addColorStop(.58+.15*Math.sin(phase),'#fcfaff');
  glint.addColorStop(1,'#aae1ff');
  const lines = Math.max(44, Math.min(86, Math.round(sy*100)));
  strands.length = lines+1;
  for (let i = 0; i <= lines; i++) {
    const t = i/lines;
    const turn = Math.sin(t*Math.PI);
    const x = 300 + 144*t + drift;
    const y = 224 - 128*turn + 23*t + lift*Math.cos(t*Math.PI);
    const rightX = 562 + 92*t + drift*.35;
    const rightY = 43 + 142*turn + 63*t - lift;
    const slope = 88*Math.cos(Math.PI*t) - 34*turn;
    const points = strands[i] ??= [];
    const curve = strand(points,waves,sx,sy,0,400-235*t);
    curve(174,369-218*t, x-115,y+slope, x,y);
    curve(x+115,y-slope, rightX-99,rightY+16-20*t, rightX,rightY);
    curve(rightX+99,rightY-16+20*t, 805,167-255*t+lift, 914,208-231*t);
  }
  while (pulls.length && pulls[0] !== grip && elapsed - pulls[0].end > 1.1) pulls.shift();
  for (const pull of pulls) pullStrands(pull,dt,highlights);
  for (let i=0; i<strands.length; i++) {
    const t = i/lines, points = strands[i];
    for (const pulse of plucks) deform(points,i,pulse,highlights);
    ctx.beginPath();
    for (let j = 0; j < points.length; j += 2) ctx.lineTo(points[j],points[j+1]);
    const sheen = (.5+.5*Math.cos(phase*2-t*10))**5;
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = color;
    ctx.globalAlpha = .088 + .054*sheen;
    ctx.stroke();
    ctx.strokeStyle = glint;
    ctx.lineWidth = .86;
    ctx.globalAlpha = .15+.18*sheen+.25*(1-t);
    ctx.stroke();
  }
  if (waves.length) drawHighlights(ctx,waves,sx,sy);
  if (highlights.length) drawPlucks(ctx,highlights);
}

let dispose;
onMounted(() => {
  const el = canvas.value;
  if (!window.ResizeObserver || !window.IntersectionObserver) return;
  const ctx = el.getContext('2d');
  if (!ctx) return;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false, last = 0;
  function tick(now) {
    if (!last || now-last >= (ripples.length || plucks.length || pulls.length ? 15 : 32)) {
      const dt = last ? Math.min(now-last,100)/1000 : 0;
      elapsed += dt;
      last = now;
      render(ctx,dt);
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    if (visible && !motion.matches) frame = requestAnimationFrame(tick);
    else if (ripples.length || plucks.length || pulls.length) {
      reset();
      render(ctx);
    }
  }
  const resize = new ResizeObserver(() => {
    reset();
    const scale = Math.min(2, 1700/el.clientWidth);
    el.width = Math.round(el.clientWidth * scale);
    el.height = Math.round(el.clientHeight * scale);
    ctx.setTransform(el.width/width,0,0,el.height/height,0,0);
    render(ctx);
  });
  const view = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
  view.observe(el);
  resize.observe(el);
  motion.addEventListener('change',sync);
  window.addEventListener('blur',release);
  dispose = () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    view.disconnect();
    motion.removeEventListener('change',sync);
    window.removeEventListener('blur',release);
  };
});
onUnmounted(() => dispose?.());
</script>

<template>
  <div class="flow">
    <canvas ref="canvas" aria-hidden="true" @pointerenter="hover" @pointermove="move"
      @pointerdown="press" @pointerup="release" @pointercancel="release" @lostpointercapture="release"/>
  </div>
</template>

<style scoped>
.flow {
  position: absolute; inset: 0 0 0 max(30%,300px);
  background:
    radial-gradient(ellipse 53% 95% at 66% 84%, #7946fa35, transparent),
    radial-gradient(ellipse 42% 98% at 99% 18%, #3573fa22, transparent);
}
.flow canvas {
  display: block; width: 100%; height: 100%; color: light-dark(#4847ce,#dbfaff);
  mask-image: linear-gradient(to right,transparent,#000 42%); -webkit-tap-highlight-color: transparent;
}
@media (prefers-reduced-motion:no-preference) {
  .flow canvas { cursor: grab; touch-action: pan-y pinch-zoom; user-select: none; }
  .flow canvas:active { cursor: grabbing; }
}
.flow::before {
  content: ''; position: absolute; inset: 0; pointer-events: none;
  background: radial-gradient(circle, var(--subtle) .7px, transparent 1px) 0 0/20px 20px;
  mask-image: linear-gradient(115deg,transparent 12%,black 78%); opacity: .16;
}
:global([data-theme=light] .market-about .flow canvas) { filter: saturate(1.45) brightness(.77); }
@container market (max-width: 655px) {
  .flow { inset: auto 0 0; height: 37cqw; mask-image: linear-gradient(transparent,#000 26%); }
  .flow canvas { mask-image: linear-gradient(to bottom,transparent,#000 29%); }
}
</style>
