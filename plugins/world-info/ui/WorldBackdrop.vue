<script setup>
defineProps({ scene: { type: String, default: "forest" } });
</script>
<template>
  <span aria-hidden="true" class="backdrop" :class="scene"></span>
</template>
<style scoped>
.backdrop {
  --shade: #092636;
  --art: url("./forest-pixel.webp");
  --horizon: 66%;
  container-type: size;
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
  z-index: -1;
  background: var(--shade);
}
.islands {
  --shade: #102653;
  --art: url("./islands-pixel.webp");
  --horizon: 25%;
}
.village {
  --shade: #081d44;
  --art: url("./village-pixel.webp");
  --horizon: 43%;
}
.backdrop:before,
.backdrop:after {
  content: "";
  position: absolute;
  inset: 0;
}
.backdrop:before {
  left: auto;
  width: clamp(58%, 410cqh, 76%);
  mask-image: linear-gradient(to right, transparent, #000 35%);
  background: var(--art) right var(--horizon) / cover no-repeat;
  image-rendering: pixelated;
}
.backdrop:after {
  box-shadow: inset 0 0 0 1px #c7dcff20;
}
@container world (max-width:950px) {
  .backdrop:before {
    width: 90%;
  }
  .backdrop:after {
    background: linear-gradient(
      90deg,
      var(--shade) 10%,
      color-mix(in srgb, var(--shade) 85%, transparent) 35%,
      transparent 73%
    );
  }
}
@container world (max-width:650px) {
  .backdrop:before {
    width: 100%;
    mask-image: none;
    background-position: 82% var(--horizon);
  }
  .backdrop:after {
    background:
      linear-gradient(0deg, var(--shade), transparent 82%),
      linear-gradient(
        90deg,
        color-mix(in srgb, var(--shade) 80%, transparent),
        transparent 80%
      );
  }
  .forest:after {
    background:
      linear-gradient(0deg, var(--shade), #071b30a6 36%, transparent 81%),
      linear-gradient(90deg, #00172c8c, transparent 78%);
  }
}
</style>
