<script setup>
const props = defineProps({ modelValue: null, cards: { type: Array, default: () => [] }, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'next'])
function pick(card) {
  if (props.disabled) return
  if (props.modelValue === card.key) emit('next')
  else emit('update:modelValue', card.key)
}
</script>
<template>
  <p class="vote-hint">单击选项选中，再点一次确认并进入下一步。</p>
  <div class="vote-list">
    <button v-for="card in cards" :key="String(card.key)" type="button" class="vote-card"
      :class="{ picked: modelValue === card.key, danger: card.danger, 'hl-on': modelValue === card.key && card.warn }" :disabled="disabled" @click="pick(card)">
      <svg v-if="card.icon" class="card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <template v-if="card.icon === 'users'"><circle cx="9" cy="8" r="3.2"/><path d="M2.5 19c.6-3.1 3.2-5 6.5-5s5.9 1.9 6.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.4c2.4.2 4.3 1.6 5 4.1"/></template>
        <template v-else><circle cx="12" cy="12" r="8.5"/><path d="M3.6 12h16.8M12 3.5c2.7 2.2 4 5.3 4 8.5s-1.3 6.3-4 8.5c-2.7-2.2-4-5.3-4-8.5s1.3-6.3 4-8.5z"/></template>
      </svg>
      <span v-if="card.badge" class="mini-badge" :class="card.badge.cls">{{ card.badge.text }}</span>
      <span class="card-title">{{ card.title }}
        <span v-if="modelValue === card.key && card.warn" class="danger-badge"><span class="danger-pulse"/>危险</span>
        <span v-if="card.current" class="mini-tag">当前状态</span>
      </span>
      <ul v-if="card.items" class="card-subs"><li v-for="item in card.items" :key="item">{{ item }}</li></ul>
      <span v-if="card.desc" class="card-desc"><template v-if="Array.isArray(card.desc)"><span v-for="(part, index) in card.desc" :key="index" :class="{ hl: part.highlight }">{{ part.text }}</span></template><template v-else>{{ card.desc }}</template></span>
      <span v-if="modelValue === card.key" class="confirm-hint">再点一次确认</span>
    </button>
  </div>
</template>
<style scoped>
.vote-hint { font-size: .76rem; color: var(--text-muted); margin: 6px 0 18px; }
.vote-list { display: flex; flex-direction: column; gap: 12px; }

/* 投票卡片（两段式：单击选中变蓝实底，再点一次确认进入下一步） */
.vote-list .vote-card {
  position: relative;
  display: flex; flex-direction: column; gap: 5px;
  padding: 16px 18px;
  background: var(--bg-tertiary);
  border: 1.5px solid var(--border-color);
  border-radius: 14px;
  cursor: pointer;
  user-select: none;
  transition: transform .16s ease, border-color .16s ease, box-shadow .16s ease, background .16s ease, color .16s ease;
  text-align: left;
}
.vote-list .vote-card:hover {
  transform: translateY(-1px);
  border-color: var(--border-light);
}
/* 选中态：项目主题色描边 + 淡背景（不变蓝/不变白字），带轻量弹跳动画 */
.vote-list .vote-card.picked {
  border-color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 9%, var(--bg-tertiary));
  box-shadow: 0 0 0 1.5px var(--accent-primary), 0 8px 24px rgba(99, 102, 241, .14);
  animation: cardPop .25s ease;
}
@keyframes cardPop {
  0% { transform: scale(.985); }
  55% { transform: scale(1.012); }
  100% { transform: scale(1); }
}
.vote-list .vote-card.danger:not(.picked) {
  border-color: rgba(239, 68, 68, .65);
  background: color-mix(in srgb, rgba(239, 68, 68, .07), var(--bg-tertiary));
}
.vote-list .vote-card.danger.picked {
  border-color: #ef4444;
  background: color-mix(in srgb, rgba(239, 68, 68, .13), var(--bg-tertiary));
  box-shadow: 0 0 0 1.5px #ef4444, 0 8px 24px rgba(239, 68, 68, .15);
  animation: cardPop .25s ease;
}
.card-icon { width: 26px; height: 26px; color: var(--accent-primary); margin-bottom: 4px; }
.card-title {
  font-size: .98rem; font-weight: 700; color: var(--text-primary);
  display: flex; align-items: center; gap: 8px;
  padding-right: 4px;
}
.card-desc { font-size: .82rem; color: var(--text-muted); line-height: 1.6; }
.card-subs { margin: 2px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.card-subs li {
  font-size: .78rem; color: var(--text-secondary, var(--text-muted));
  padding-left: 16px; position: relative; line-height: 1.5;
}
.card-subs li::before {
  content: ''; position: absolute; left: 2px; top: 8px;
  width: 5px; height: 5px; border-radius: 50%;
  background: var(--accent-primary); opacity: .75;
}
.card-state { font-size: .76rem; color: var(--accent-primary); }

/* 选中确认徽标（仅屏 1 玩家群体卡使用，投票同款 confirm-hint：再点一次确认） */
.confirm-hint {
  align-self: flex-start;
  color: #2563eb;
  font-size: .72rem;
  font-weight: 800;
  background: rgba(59, 130, 246, 0.12);
  border: 1px solid rgba(59, 130, 246, 0.35);
  padding: 3px 10px;
  border-radius: 6px;
  white-space: nowrap;
  animation: cdTick .3s ease;
  margin-top: 2px;
}
@keyframes cdTick {
  0% { transform: scale(.8); opacity: 0; }
  100% { transform: scale(1); opacity: 1; }
}

/* 红色动态「危险」徽标（仅红框选项被选中时，出现在标题右侧） */
.danger-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #ef4444;
  font-size: .72rem;
  font-weight: 800;
  background: rgba(239, 68, 68, .1);
  border: 1.5px solid rgba(239, 68, 68, .55);
  padding: 1px 10px;
  border-radius: 999px;
  white-space: nowrap;
  animation: dangerBlink 1.1s ease-in-out infinite, badgeIn .38s cubic-bezier(0.34, 1.56, 0.64, 1) both;
  flex-shrink: 0;
}
.danger-pulse {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: #ef4444;
  box-shadow: 0 0 0 0 rgba(239, 68, 68, .6);
  animation: dangerPulse 1.1s ease-in-out infinite;
  flex-shrink: 0;
}
@keyframes badgeIn {
  0% { opacity: 0; transform: translateX(-6px) scale(.7); }
  100% { opacity: 1; transform: translateX(0) scale(1); }
}
@keyframes dangerPulse {
  0% { box-shadow: 0 0 0 0 rgba(239, 68, 68, .55); }
  70% { box-shadow: 0 0 0 6px rgba(239, 68, 68, 0); }
  100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0); }
}
@keyframes dangerBlink {
  0%, 100% { border-color: rgba(239, 68, 68, .55); background: rgba(239, 68, 68, .1); }
  50% { border-color: rgba(239, 68, 68, 1); background: rgba(239, 68, 68, .22); }
}

/* 关键文本标红：v-html 注入的内容不受 scoped 约束，需 :deep() 才能命中；
   仅在该危险选项被选中（hl-on）时，描述内 .hl 词条标红加粗，带扫光进场动画 */
.card-desc :deep(.hl) { color: inherit; font-weight: inherit; }
.vote-list .vote-card.hl-on .card-desc :deep(.hl) {
  color: #dc2626;
  font-weight: 800;
  text-decoration: underline;
  text-decoration-color: rgba(220, 38, 38, .45);
  text-underline-offset: 3px;
  animation: hlIn .5s ease both;
  position: relative;
}
@keyframes hlIn {
  0% { opacity: .4; text-shadow: 0 0 0 transparent; }
  45% { color: #ef4444; text-shadow: 0 0 14px rgba(239, 68, 68, .8); }
  70% { text-shadow: 0 0 0 transparent; }
  100% { opacity: 1; }
}

/* 徽标 */
.mini-badge {
  align-self: flex-start;
  font-size: .64rem; font-weight: 800; letter-spacing: .04em;
  padding: 2px 9px; border-radius: 999px; line-height: 1.6;
}
.mini-badge.green { background: rgba(34, 197, 94, .15); color: #4ade80; border: 1px solid rgba(34, 197, 94, .35); }
.mini-badge.gray { background: rgba(148, 163, 184, .15); color: #94a3b8; border: 1px solid rgba(148, 163, 184, .3); }
.mini-badge.flow {
  color: #fff;
  background: linear-gradient(90deg, #4f46e5, #7c3aed, #d946ef, #f472b6, #f59e0b, #4f46e5);
  background-size: 300% 100%;
  animation: flow 3.2s linear infinite;
  border: none;
}
@keyframes flow {
  0% { background-position: 0% 50%; }
  100% { background-position: 300% 50%; }
}
.mini-tag {
  font-size: .62rem; font-weight: 700;
  padding: 1px 8px; border-radius: 999px;
  background: var(--border-color); color: var(--text-muted);
  white-space: nowrap;
}
.mini-tag.ok { background: rgba(34, 197, 94, .15); color: #4ade80; }


.vote-list .vote-card { width: 100%; font-family: inherit; }
.vote-list .vote-card:disabled { opacity: .55; cursor: default; }
.vote-list .vote-card:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 3px; }
@media (prefers-reduced-motion: reduce) { *, *::before { animation: none !important; transition: none !important; } }
</style>
