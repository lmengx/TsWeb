<script setup>
import { ref, computed } from 'vue'
const props = defineProps({ modelValue: null, data: Object, context: Object, disabled: Boolean, run: Function })
const emit = defineEmits(['next'])
const done = ref({}), pending = ref(''), error = ref(''), completed = new Set()
const common = ['tshock.npc.hurttown','tshock.npc.spawnpets','tshock.npc.startdd2','tshock.npc.startinvasion',
  'tshock.npc.summonboss','tshock.tp.demonconch','tshock.tp.magicconch','tshock.tp.pylon','tshock.tp.rod',
  'tshock.tp.tppotion','tshock.tp.wormhole','tshock.world.movenpc','tshock.world.time.usemoondial',
  'tshock.world.time.usesundial','tshock.world.worldupgrades']
const tp = ['tshock.tp.self','tshock.tp.block','tshock.tp.spawn','tshock.tp.home']
const cards = computed(() => props.context.values['base:audience'] === 'public'
  ? [{ group: 'default', title: '常规权限 → default 组', desc: '给所有新玩家发放召唤 boss / 晶塔 / 传送杖 / 移动 NPC 等常规权限', perms: common }, { group: 'vip', title: '传送权限 → vip 组', desc: '仅 vip 组获得传送权限', perms: tp }]
  : [{ group: 'default', title: '常规与传送权限 → default 组', desc: '给所有玩家发放常规玩法与传送权限，朋友开黑更顺', perms: [...common, ...tp] }])
const exists = group => props.data.groups.some(item => (item.GroupName || item.groupName || item.name) === group)
async function grant(card) {
  if (props.disabled || pending.value || done.value[card.group]) return
  pending.value = card.group; error.value = ''
  try {
    await props.run(async ({ request }) => {
      for (const permission of card.perms) {
        const key = `${card.group}:${permission}`
        if (completed.has(key)) continue
        await request('/api/base/groups/permission/add', { groupName: card.group, permission })
        completed.add(key)
      }
    })
    done.value[card.group] = true
  } catch (err) { if (err.name !== 'AbortError') error.value = err.message }
  finally { pending.value = '' }
}
</script>
<template>
  <p class="screen-note">点击“添加”立即授予权限；关闭引导不会撤销已添加权限。失败后重试只补未成功的权限。</p>
  <div v-for="card in cards" :key="card.group" class="vote-card perm-card" :class="{ done: done[card.group] }">
    <div class="perm-main"><div class="card-title">{{ card.title }}<span v-if="done[card.group]" class="mini-tag ok">已添加</span></div><div class="card-desc">{{ card.desc }}</div><p v-if="!exists(card.group)" class="screen-note">目标组不存在，请先创建。</p></div>
    <button class="perm-add-btn" :class="{ done: done[card.group] }" :disabled="disabled || !!pending || done[card.group] || !exists(card.group)" @click="grant(card)">{{ done[card.group] ? '已添加' : pending === card.group ? '添加中…' : '添加' }}</button>
  </div>
  <p v-if="error" role="alert" class="load-error">{{ error }}</p>
  <button class="btn primary" :disabled="disabled || !!pending" @click="emit('next')">{{ Object.keys(done).length ? '下一步' : '跳过权限添加' }}</button>
</template>
<style scoped>
.vote-list { display: flex; flex-direction: column; gap: 12px; }

/* 投票卡片（两段式：单击选中变蓝实底，再点一次确认进入下一步） */
.vote-card {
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
.vote-card:hover {
  transform: translateY(-1px);
  border-color: var(--border-light);
}
/* 选中态：项目主题色描边 + 淡背景（不变蓝/不变白字），带轻量弹跳动画 */
.vote-card.picked {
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
.vote-card.danger:not(.picked) {
  border-color: rgba(239, 68, 68, .65);
  background: color-mix(in srgb, rgba(239, 68, 68, .07), var(--bg-tertiary));
}
.vote-card.danger.picked {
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
.vote-card.hl-on .card-desc :deep(.hl) {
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

/* 快速权限 */
.perm-card {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  cursor: default;
}
.perm-card:hover { transform: none; border-color: var(--border-color); }
.perm-card.done { border-color: rgba(34, 197, 94, .55); }
.perm-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.perm-msg { font-size: .8rem; color: var(--text-muted); }
.perm-add-btn {
  flex-shrink: 0;
  border: none;
  border-radius: 10px;
  cursor: pointer;
  font-size: .86rem;
  font-weight: 700;
  padding: 9px 22px;
  color: #fff;
  background: linear-gradient(135deg, var(--accent-primary), #4f46e5);
  box-shadow: 0 2px 10px rgba(99, 102, 241, .3);
  transition: opacity .18s ease, transform .12s ease;
  white-space: nowrap;
}
.perm-add-btn:hover:not(:disabled) { opacity: .9; transform: translateY(-1px); }
.perm-add-btn:active:not(:disabled) { transform: translateY(0); }
.perm-add-btn:disabled { cursor: not-allowed; opacity: .55; box-shadow: none; }
.perm-add-btn.done {
  background: rgba(34, 197, 94, .14);
  color: #4ade80;
  box-shadow: none;
}

.btn {
  border: none; border-radius: 9px; cursor: pointer;
  padding: 8px 18px; font-size: .86rem; font-weight: 600;
  transition: all .18s ease;
}
.btn.ghost { background: transparent; border: 1px solid var(--border-color); color: var(--text-muted); }
.btn.ghost:hover { border-color: var(--accent-primary); color: var(--accent-primary); background: rgba(99, 102, 241, .05); }
.btn.ghost:disabled, .btn.primary:disabled { opacity: .45; cursor: not-allowed; }
.btn.primary {
  background: linear-gradient(135deg, var(--accent-primary), #4f46e5); color: #fff;
  box-shadow: 0 2px 8px rgba(99, 102, 241, .3);
}


.screen-note { font-size: .8rem; color: var(--text-muted); line-height: 1.6; margin: 0 0 14px; }
.perm-card { margin-bottom: 12px; }
.load-error { color: var(--danger); white-space: pre-line; }
</style>
