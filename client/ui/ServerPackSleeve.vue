<script setup>
defineProps({ layer: { type: String, default: "both" } });
</script>

<template>
  <div class="server-pack-metal" aria-hidden="true">
    <div v-if="layer !== 'front'" class="pack-sleeve-back" />
    <div v-if="layer !== 'back'" class="pack-sleeve">
      <div class="pack-metal-face">
        <span class="pack-metal-brand">TSWeb</span>
        <span class="pack-metal-mark" />
        <span class="pack-metal-engrave">WORLD / ACCESS</span>
        <span class="pack-metal-groove" />
        <span class="pack-metal-reflection" />
      </div>
      <div class="pack-metal-slot" />
    </div>
  </div>
</template>

<style scoped>
.server-pack-metal {
  position: relative;
  width: 148px;
  height: 216px;
}
.pack-sleeve-back,
.pack-sleeve {
  position: absolute;
  inset: 0;
  border-radius: 12px;
}
.pack-sleeve-back {
  background: linear-gradient(
    95deg,
    #424a55,
    #9ca6b0 4%,
    #49535f 8%,
    #a8b0ba 92%,
    #d9e0e5 97%,
    #65717e
  );
  box-shadow:
    0 2px 3px #0006,
    0 10px 18px #0003,
    inset 0 0 0 1px #f2f5f870;
}
.pack-sleeve {
  z-index: 2;
}
.pack-metal-face {
  position: absolute;
  inset: 2px 3px 3px 2px;
  border-radius: 10px;
  overflow: hidden;
  color: #353f4b;
  background:
    repeating-linear-gradient(
      0deg,
      #ffffff0c 0px,
      #ffffff0c 0.4px,
      #00000008 0.7px,
      transparent 1.5px
    ),
    linear-gradient(
      111deg,
      #75818e 0%,
      #e1e6eb 16%,
      #a7b0ba 34%,
      #cbd2d9 49%,
      #949faa 71%,
      #ccd4dc 87%,
      #7c8997 100%
    );
  box-shadow:
    inset 1px 1px 0 #fff9,
    inset -1px -1px 0 #35404f9c,
    inset 0 0 0 3px #dbe1e838;
  clip-path: polygon(
    0 0,
    100% 0,
    100% 35%,
    96% 39%,
    94% 45%,
    94% 55%,
    96% 61%,
    100% 65%,
    100% 100%,
    0 100%
  );
}
.pack-metal-face::before {
  content: "";
  position: absolute;
  inset: 6px;
  border: 1px solid #3f4d5d32;
  border-radius: 6px;
  box-shadow:
    0 1px 0 #fff7,
    inset 0 1px 0 #fff4;
}
.pack-metal-face::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(
    125deg,
    transparent 15%,
    #ffffff40 28%,
    transparent 42%,
    transparent 72%,
    #ffffff20 85%,
    transparent
  );
  opacity: 0.38;
  pointer-events: none;
}
.pack-metal-brand {
  position: absolute;
  top: 23px;
  left: 19px;
  font-size: 14px;
  font-weight: 500;
  letter-spacing: 1.4px;
  text-shadow:
    0 1px 0 #fff9,
    0 -1px 0 #34445445;
}
.pack-metal-mark {
  position: absolute;
  width: 48px;
  height: 59px;
  left: 48px;
  top: 78px;
  border: 1px solid #4b596872;
  border-radius: 9px;
  transform: rotate(-12deg);
  box-shadow:
    1px 1px 0 #ffffffb0,
    inset 1px 1px 0 #ffffff68;
}
.pack-metal-mark::after {
  content: "";
  position: absolute;
  width: 34px;
  height: 45px;
  left: 12px;
  top: 13px;
  border: 1px solid #4b596872;
  border-radius: 7px;
  box-shadow: 1px 1px 0 #ffffffa0;
}
.pack-metal-engrave {
  position: absolute;
  bottom: 23px;
  left: 19px;
  font-size: 7px;
  letter-spacing: 1.1px;
  text-shadow: 0 1px 0 #ffffffa0;
}
.pack-metal-groove {
  position: absolute;
  left: 18px;
  bottom: 44px;
  width: 27px;
  height: 2px;
  background: #5d6b7980;
  box-shadow: 0 1px 0 #fff8;
}
.pack-metal-slot {
  position: absolute;
  top: 27px;
  bottom: 27px;
  width: 3px;
  right: 0;
  border-radius: 100%;
  background: linear-gradient(270deg, #1c2630, #6d7b89, #ecf0f5);
  box-shadow: -1px 0 0 #eff3f680;
}
.pack-metal-reflection {
  position: absolute;
  inset: -45%;
  pointer-events: none;
  z-index: 2;
  background: linear-gradient(
    112deg,
    transparent 26%,
    #ffffff08 35%,
    #ffffff6b 45%,
    #ffffffe0 49%,
    #ffffff3d 52%,
    transparent 65%
  );
  opacity: 0;
  transform: translateX(-110%);
  will-change: transform, opacity;
  mix-blend-mode: screen;
}
</style>
