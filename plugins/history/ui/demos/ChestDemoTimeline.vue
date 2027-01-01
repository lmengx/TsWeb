<script setup>
import ChestDemoItem from "./ChestDemoItem.vue";
defineProps({ group: Object, change: Object, vertical: Boolean });
</script>
<template>
  <section
    class="cd-timeline"
    :class="{ vertical }"
    aria-label="所选格子的操作明细"
  >
    <header>
      <div>
        <span class="cd-eyebrow">SLOT HISTORY · 操作明细</span>
        <h3>
          第 {{ (change?.slot ?? 0) + 1 }} 格
          <small>{{ group.player }} · {{ change?.edits || 0 }} 次修改</small>
        </h3>
      </div>
      <span class="cd-safe" :class="{ warning: change?.conflict }">{{
        change?.conflict ? "存在后续冲突" : "无后续冲突"
      }}</span>
    </header>
    <div v-if="change" class="cd-slot-overview">
      <ChestDemoItem :item="change.before" /><span>→</span
      ><ChestDemoItem :item="change.after" />
    </div>
    <div class="cd-timeline-entries">
      <article
        v-for="r in change?.history || []"
        :key="r.id"
        :class="{ 'is-other': r.other }"
      >
        <div class="cd-time-dot" />
        <div>
          <span class="cd-entry-top"
            ><b>{{ r.time }}</b
            ><span>{{ r.other || group.player }} · {{ r.action }}</span
            ><small>#{{ r.id }}</small></span
          >
          <div class="cd-entry-items">
            <ChestDemoItem :item="r.before" /><span>→</span
            ><ChestDemoItem :item="r.after" />
          </div>
        </div>
      </article>
    </div>
    <p v-if="change?.conflict" class="cd-conflict-note">
      {{
        change.history.find((r) => r.other)?.other
      }}在此后修改了同一个格子。回退预览会单独列出这一格，由你决定是否强制覆盖。
    </p>
  </section>
</template>
