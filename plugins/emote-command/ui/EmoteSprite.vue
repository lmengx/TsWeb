<script setup>
import { computed } from 'vue';
import atlasUrl from './assets/game-emotes/atlas.png';
import { GAME_ATLAS, gameEmote } from './game-emotes.js';
const props = defineProps({ id: Number, large: Boolean });
const style = computed(() => {
  const item = gameEmote(props.id), scale = props.large ? 2 : 1;
  if (!item) return null;
  const [first, second] = item.frames;
  return { width: `${34 * scale}px`, height: `${28 * scale}px`, '--atlas': `url("${atlasUrl}")`, '--atlas-size': `${GAME_ATLAS.width * scale}px ${GAME_ATLAS.height * scale}px`, '--bubble-position': `${-GAME_ATLAS.bubble.x * scale}px 0px`, '--glyph-position': `${-first.x * scale}px ${-first.y * scale}px`, '--glyph-next': `${-second.x * scale}px ${-second.y * scale}px`, '--emote-cycle': `${GAME_ATLAS.frameDurationMs * item.frames.length}ms` };
});
</script>
<template><span v-if="style" class="emote-sprite" :style="style" aria-hidden="true"></span><span v-else class="emote-unknown" aria-hidden="true">#{{ id }}</span></template>
<style scoped>
.emote-sprite{display:inline-block;flex:none;position:relative;background-image:var(--atlas);background-size:var(--atlas-size);background-position:var(--bubble-position);image-rendering:pixelated}.emote-sprite::after{content:'';position:absolute;inset:0;background-image:var(--atlas);background-size:var(--atlas-size);background-position:var(--glyph-position);animation:emote-play var(--emote-cycle) steps(1,end) infinite}.emote-unknown{font-size:12px;color:var(--muted)}
@keyframes emote-play{0%,100%{background-position:var(--glyph-position)}50%{background-position:var(--glyph-next)}}
@media(prefers-reduced-motion:reduce){.emote-sprite::after{animation:none}}
</style>
