<script setup>
import NavIcon from "../../../client/ui/NavIcon.vue";
defineProps({
  plan: Object, names: Object, startTime: String, strategy: Function, affected: Function,
});
</script>

<template>
  <div class="plan-review">
    <div class="timing-summary">
      <NavIcon name="clock" />
      <span>{{ plan.due ? startTime + " 开始" : "确认后开始" }} · {{ plan.notice ? "广播 " + plan.notice + " 秒后停服" : "不广播，直接停服" }}</span>
    </div>
    <p v-if="plan.preset" class="preset">开档方案<strong>{{ plan.preset }}</strong></p>
    <p v-if="plan.rollback">先备份当前服，再恢复所选的整服备份。</p>
    <p v-else-if="plan.kind === 'reset'">启动核验失败时{{ plan.restore ? "自动尝试恢复旧服" : "需手动处理" }}。</p>
    <article v-for="t in plan.targets" :key="t.id">
      <strong>{{ names[t.id] || t.id }} · {{ t.old }}<template v-if="plan.kind !== 'backup'"> → {{ t.world }}</template></strong>
      <p v-if="t.installVersion">地图副本将从 {{ t.sourceVersion }} 转为 {{ t.installVersion }}，移除旧引擎不支持的无蜘蛛标记。</p>
      <p v-if="t.reusedWorldId">新旧地图的世界 ID 相同，保留的房屋等数据仍会关联到新图。</p>
      <dl>
        <dt>本地备份</dt>
        <dd><span v-if="t.storage?.folder" class="path-note">{{ t.storage.folder }}</span>
          预计 {{ (t.bytes / 1048576).toFixed(1) }} MiB<template v-if="t.storage"> · 可用 {{ (t.storage.free / 1073741824).toFixed(2) }} GiB</template>
          <div v-if="t.storage">{{ t.storage.keep ? "保留最近 " + t.storage.keep + " 份" : "保留全部" }}</div>
        </dd>
        <template v-if="strategy">
          <dt>Cloudflare R2</dt><dd>{{ strategy(t.id,plan.kind) }}</dd>
        </template>
        <template v-if="plan.kind === 'reset'">
          <dt>预计清理</dt>
          <dd>
            <div v-for="row in affected(t.counts)" :key="row">{{ row }}</div>
            <div v-if="plan.groups.length && plan.actions.includes('dimensions.characters')">重置共享角色</div>
            <span v-if="!affected(t.counts).length && !plan.actions.length">未选择清理项</span>
          </dd>
        </template>
      </dl>
    </article>
    <p v-if="plan.due && strategy">预约任务按执行时的 Cloudflare 设置上传。</p>
    <p v-if="plan.groups.length">涉及共享组 {{ plan.groups.join("、") }}</p>
  </div>
</template>
<style scoped>
.plan-review { line-height:1.6; font-size:14px; overflow-wrap:anywhere; }
.plan-review p { color:var(--muted); margin:8px 0; }
.preset strong { margin-left:12px; color:var(--text); }
.timing-summary { display:flex; align-items:center; gap:9px; background:var(--tint); padding:12px 14px; margin-bottom:12px; border-radius:10px; }
.timing-summary .nav-icon { flex:none; color:var(--accent); }
article { padding:16px 0 4px; margin-top:16px; border-top:1px solid var(--border); }
article strong { font-size:16px; }
dl { display:grid; grid-template-columns:100px minmax(0,1fr); gap:9px; margin:14px 0 0; }
dt, .path-note { color:var(--muted); }
dd { margin:0; }
.path-note { display:block; font-size:13px; }
@container(max-width:490px) { dl { grid-template-columns:1fr; gap:2px; } dt { margin-top:6px; } }
@media(max-width:470px) { dl { grid-template-columns:1fr; gap:2px; } dt { margin-top:6px; } }
</style>
