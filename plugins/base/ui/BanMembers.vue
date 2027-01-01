<script setup>
defineProps({
  members: { type: Array, required: true },
  total: { type: Number, required: true },
  pending: Boolean,
  canUnban: Boolean,
  accountHref: String,
});
defineEmits(["unban", "open-player"]);
</script>

<template>
  <section class="ban-members">
    <header>
      <span>{{ members.length < total ? "匹配标识" : "封禁标识" }}</span>
      <span>{{ members.length < total ? members.length + " / " : "" }}{{ total }} 条</span>
    </header>
    <ul tabindex="0" aria-label="封禁标识明细">
      <li v-for="member in members" :key="member.ticket">
        <span class="member-type" :class="'member-' + member.target.type.toLowerCase()">{{ member.target.type }}</span>
        <div class="member-info">
          <a v-if="accountHref && member.target.type === '账户'" class="member-value" :href="accountHref"
            @click="$emit('open-player', member.target.value, $event)">{{ member.target.value }} ↗</a>
          <span v-else class="member-value">{{ member.target.value }}</span>
          <small>#{{ member.ticket }}</small>
          <small v-if="member.releasedBy" class="member-release">{{ member.releasedBy }} · {{ new Date(member.releasedAt).toLocaleString('zh-CN') }} 解封</small>
        </div>
        <button v-if="canUnban && !member.expired" type="button" :disabled="pending"
          :aria-label="'仅解除 ' + member.identifier + ' 的封禁，票号 ' + member.ticket"
          @click="$emit('unban', member)">解封</button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.ban-members { margin: 18px 0 8px; font-size: 13px; }
header, li { display: flex; align-items: center; justify-content: space-between; gap: 9px; }
header { font-weight: 600; margin-bottom: 9px; }
header span:last-child, small { color: var(--muted); font-size: 12px; font-weight: 400; }
ul { list-style: none; margin: 0; padding: 0; }
li { padding: 7px 0; border-top: 1px solid var(--border-light); }
.member-type { width: 39px; flex: none; font-size: 11px; line-height: 21px; text-align: center;
  color: var(--accent); background: color-mix(in srgb, currentColor 10%, transparent); border-radius: 5px; }
.member-ip { color: var(--cyan); }
.member-uuid { color: var(--warn); }
.member-info { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
.member-value { font: 13px/1.5 var(--mono); overflow-wrap: anywhere; user-select: all; }
.member-info small { font: 11px var(--mono); margin-left: auto; }
a.member-value { color: var(--accent); font-weight: 600; text-decoration: none; user-select: auto; }
a.member-value:hover { text-decoration: underline; }
.member-release { flex-basis: 100%; overflow-wrap: anywhere; }
.ban-members button { flex: none; color: var(--danger); font-size: 12px; padding: 4px 9px; border-radius: 6px;
  background: transparent; border: 1px solid color-mix(in srgb, var(--danger) 24%, transparent); }
.ban-members button:hover { background: color-mix(in srgb, var(--danger) 8%, transparent); }
</style>
