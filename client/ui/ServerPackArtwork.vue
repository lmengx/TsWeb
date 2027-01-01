<script setup>
defineProps({
  cardOnly: Boolean,
  name: String,
  address: String,
  connected: Boolean,
});
</script>

<template>
  <div
    class="server-pack-artwork"
    :class="{ 'card-only': cardOnly }"
    aria-hidden="true"
  >
    <div v-if="!cardOnly" class="pack-sleeve-back" />
    <div class="pack-fresh-card">
      <div class="pack-card-brand"><span>TSWeb</span><i /></div>
      <div class="pack-card-emblem"><i /><i /></div>
      <div class="pack-card-writing"><i /><i /><i /></div>
      <span class="pack-card-name">{{ name }}</span>
      <span class="pack-card-address">{{ address }}</span>
      <div class="pack-card-footer">
        <span>WORLD ACCESS</span><span>{{ connected ? "LINKED" : "NEW" }}</span>
      </div>
      <div class="pack-card-sheen" />
      <div class="pack-card-edge" />
    </div>
    <div v-if="!cardOnly" class="pack-sleeve">
      <div class="pack-sleeve-label">
        <span class="pack-sleeve-brand">TSWeb</span>
        <div class="pack-sleeve-emblem"><i /><i /></div>
        <span class="pack-sleeve-caption">A NEW WORLD AWAITS</span>
      </div>
      <div class="pack-sleeve-spine" />
      <span class="pack-sleeve-edition">01 / CONNECT</span>
    </div>
  </div>
</template>

<style scoped>
.server-pack-artwork {
  position: relative;
  width: 126px;
  height: 186px;
  perspective: 700px;
}
.pack-fresh-card {
  position: absolute;
  left: 7px;
  top: 7px;
  width: 111px;
  height: 171px;
  z-index: 1;
  transform: translateX(14px) rotate(2deg);
  overflow: hidden;
  border-radius: 10px;
  color: #fff;
  background: linear-gradient(
    145deg,
    var(--card-start, #8748ff),
    var(--card-mid, #8295ff) 55%,
    var(--card-end, #007aff)
  );
  box-shadow:
    2px 4px 9px #0002,
    inset 0 0 0 1px #ffffff35;
}
.card-only {
  width: 111px;
  height: 171px;
}
.card-only .pack-fresh-card {
  inset: 0;
  transform: none;
}
.pack-card-brand {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  font-size: 9px;
  letter-spacing: 0.5px;
}
.pack-card-brand i {
  width: 15px;
  height: 12px;
  border: 1px solid #fff9;
  border-radius: 3px;
  background: repeating-linear-gradient(
    90deg,
    #fff3 0 1px,
    transparent 1px 5px
  );
}
.pack-card-emblem,
.pack-sleeve-emblem {
  position: absolute;
  width: 55px;
  height: 67px;
  left: 30px;
  top: 51px;
  transform: rotate(-12deg);
}
.pack-card-emblem i,
.pack-sleeve-emblem i {
  position: absolute;
  width: 32px;
  height: 49px;
  border: 6px solid #ffffffb3;
  border-radius: 10px;
}
.pack-card-emblem i + i,
.pack-sleeve-emblem i + i {
  left: 19px;
  top: 13px;
}
.pack-card-name {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 43px;
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pack-card-address {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 29px;
  font-size: 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.85;
}
.pack-card-footer {
  position: absolute;
  bottom: 12px;
  left: 12px;
  right: 12px;
  display: flex;
  justify-content: space-between;
  font-size: 7px;
  letter-spacing: 0.5px;
}
.pack-card-writing {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 67px;
  display: grid;
  gap: 5px;
}
.pack-card-writing i {
  height: 2px;
  background: #fffc;
  transform: scaleX(0);
  transform-origin: left;
}
.pack-card-sheen {
  position: absolute;
  inset: -45%;
  background: linear-gradient(
    112deg,
    transparent 35%,
    #ffffff55 48%,
    #ffffff15 55%,
    transparent 68%
  );
  transform: translateX(-110%);
  opacity: 0;
  pointer-events: none;
}
.pack-card-edge {
  position: absolute;
  inset: 1px;
  border-radius: 9px;
  box-shadow:
    inset 0 0 0 1.5px #ffffffbb,
    inset 0 0 20px #ffffff33;
  opacity: 0;
  pointer-events: none;
}
.pack-sleeve-back,
.pack-sleeve {
  position: absolute;
  inset: 2px 9px 2px 0;
  border-radius: 3px;
}
.pack-sleeve-back {
  background: #262b37;
  box-shadow:
    1px 3px 5px #0002,
    3px 12px 18px #0001;
}
.pack-sleeve {
  z-index: 2;
  overflow: hidden;
  color: #ddd9cc;
  background: #343b49;
  border: 1px solid #5b6069;
  /* A thumb notch and fine folded seams give the sleeve a paper edge. */
  clip-path: polygon(
    0 0,
    100% 0,
    100% 39%,
    95% 42%,
    92% 47%,
    92% 53%,
    95% 58%,
    100% 61%,
    100% 100%,
    0 100%
  );
}
.pack-sleeve::before {
  content: "";
  position: absolute;
  inset: 0;
  opacity: 0.23;
  background-image:
    repeating-linear-gradient(0deg, #e4dfce18 0 1px, transparent 1px 3px),
    repeating-linear-gradient(90deg, #070c161a 0 1px, transparent 1px 4px);
  pointer-events: none;
}
.pack-sleeve::after {
  content: "";
  position: absolute;
  inset: 6px 0;
  border-block: 1px solid #c9c4af26;
  pointer-events: none;
}
.pack-sleeve-label {
  position: absolute;
  inset: 15px 10px 27px 14px;
  overflow: hidden;
  border: 1px solid #c9c4af35;
}
.pack-sleeve-brand {
  position: absolute;
  left: 9px;
  top: 11px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 1.8px;
}
.pack-sleeve-emblem {
  top: 38px;
  left: 16px;
  transform: rotate(-8deg) scale(0.7);
}
.pack-sleeve-emblem i {
  border: 1px solid #d1c5a1;
  border-radius: 5px;
}
.pack-sleeve-caption {
  position: absolute;
  bottom: 10px;
  left: 9px;
  right: 5px;
  font-size: 6px;
  letter-spacing: 1px;
  line-height: 1.5;
}
.pack-sleeve-spine {
  position: absolute;
  left: 5px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: #c9c4af30;
}
.pack-sleeve-edition {
  position: absolute;
  left: 15px;
  bottom: 12px;
  font-size: 6px;
  letter-spacing: 1.5px;
  color: #bbb7a7;
}
</style>
