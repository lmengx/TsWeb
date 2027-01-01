<script setup>
const props = defineProps({ modelValue: { type: Object, required: true }, disabled: Boolean, mode: String })
const emit = defineEmits(['update:modelValue'])
const update = (key, value) => emit('update:modelValue', { ...props.modelValue, [key]: value })
</script>

<template>
  <section class="ob-behavior" aria-labelledby="ob-behavior-heading">
    <div class="ob-section-heading"><div><h2 id="ob-behavior-heading">群内功能</h2><p>分别开启，统一保存。仅作用于「群管理」中已启用的群。</p></div><span class="ob-scope">OneBot 专属设置</span></div>
    <p v-if="mode === 'official'" class="ob-mode-note">当前为官方模式，以下配置会保留，切换到 OneBot 或混合模式后按功能范围生效。</p>
    <article class="ob-feature" data-testid="lottery-card">
      <header><div><span class="ob-feature-kicker">群内活动 · 仅 OneBot 模式</span><h3>在线抽奖</h3><p>发送 <code>在线抽奖</code>，从实时在线玩家中随机抽取一名。</p></div>
        <label class="ob-toggle"><input type="checkbox" data-testid="lottery-enabled" :checked="modelValue.lotteryEnabled" :disabled="disabled" @change="update('lotteryEnabled', $event.target.checked)" /><span>{{ modelValue.lotteryEnabled ? '已开启' : '未开启' }}</span><span class="sr-only">在线抽奖</span></label>
      </header>
      <div class="ob-feature-body"><label class="ob-field">谁可以发起<select data-testid="lottery-permission" :value="modelValue.lotteryAdminsOnly ? 'admins' : 'everyone'" :disabled="disabled" @change="update('lotteryAdminsOnly', $event.target.value === 'admins')"><option value="admins">仅群主和管理员（推荐）</option><option value="everyone">所有群成员</option></select></label>
        <p class="ob-detail">每次开奖重新查询已启用游戏服；未响应的服不计入，并在结果中注明。按在线连接入池，奖励由管理员发放。</p>
        <p v-if="mode === 'hybrid'" class="ob-mode-note">混合模式不处理 OneBot 抽奖指令，请切换到 OneBot 模式使用。</p>
      </div>
    </article>
    <article class="ob-feature" data-testid="welcome-card">
      <header><div><span class="ob-feature-kicker">成员入群 · OneBot / 混合模式</span><h3>入群 @欢迎</h3><p>自动 @新成员，再发送你填写的欢迎语。</p></div>
        <label class="ob-toggle"><input type="checkbox" data-testid="welcome-enabled" :checked="modelValue.welcomeEnabled" :disabled="disabled" @change="update('welcomeEnabled', $event.target.checked)" /><span>{{ modelValue.welcomeEnabled ? '已开启' : '未开启' }}</span><span class="sr-only">入群欢迎</span></label>
      </header>
      <div class="ob-feature-body ob-welcome-grid"><div><label class="ob-field" for="ob-welcome-text">欢迎语</label><textarea id="ob-welcome-text" data-testid="welcome-text" :value="modelValue.welcomeText" maxlength="500" rows="4" :disabled="disabled" @input="update('welcomeText', $event.target.value)"></textarea><div class="ob-text-meta"><span>自动添加 @，无需手动填写 QQ 号。</span><span>{{ modelValue.welcomeText.length }} / 500</span></div></div>
        <div class="ob-preview" aria-label="入群欢迎本地预览"><span class="ob-feature-kicker">消息预览 · 不会发送</span><div class="ob-message"><strong>@新成员</strong><span>{{ modelValue.welcomeText || '填写欢迎语后在这里预览' }}</span></div></div>
        <p v-if="mode === 'hybrid'" class="ob-detail ob-wide">混合模式下请避免在官方机器人或其他插件中同时开启欢迎，防止重复发送。</p>
      </div>
    </article>
    <article class="ob-feature" data-testid="recall-card">
      <header><div><span class="ob-feature-kicker">账号保护 · OneBot / 混合模式</span><h3>撤回误发密码</h3><p>检测群内的改密码指令，尝试撤回并提醒用户私聊。</p></div>
        <label class="ob-toggle"><input type="checkbox" data-testid="recall-enabled" :checked="modelValue.recallPasswordEnabled" :disabled="disabled" @change="update('recallPasswordEnabled', $event.target.checked)" /><span>{{ modelValue.recallPasswordEnabled ? '已开启' : '未开启' }}</span><span class="sr-only">撤回误发密码</span></label>
      </header>
      <div class="ob-feature-body"><div class="ob-recall-flow"><code>改密码 ········</code><span aria-hidden="true">→</span><strong>尝试撤回</strong><span aria-hidden="true">→</span><strong>@发送者，提醒私聊</strong></div>
        <p class="ob-detail">支持「改密码 新密码」和「password 新密码」。需要机器人具有撤回权限（通常需群管理员）；失败会提示用户自行撤回。群内不会执行改密，也不会回显密码。</p>
      </div>
    </article>
  </section>
</template>

<style scoped>
.ob-behavior{margin-top:26px;display:grid;gap:16px}.ob-section-heading,.ob-feature header{display:flex;align-items:flex-start;justify-content:space-between;gap:20px}.ob-section-heading{align-items:center}.ob-scope,.ob-feature-kicker{font-size:11px;color:var(--muted)}.ob-scope{white-space:nowrap;border:1px solid var(--border);border-radius:20px;padding:5px 10px}.ob-feature{border:1px solid var(--border);border-radius:10px;background:var(--surface-solid);overflow:hidden}.ob-feature header{padding:20px}.ob-feature h3{font-size:17px;margin:7px 0 6px}.ob-feature header p{margin:0}.ob-toggle{display:flex!important;align-items:center;gap:9px;white-space:nowrap;font-size:12px;padding:4px 0;cursor:pointer}.ob-behavior .ob-toggle input[type=checkbox]{width:32px;height:18px;appearance:none;position:relative;background:var(--muted);border:0;border-radius:12px;cursor:pointer;margin:0}.ob-behavior .ob-toggle input[type=checkbox]:after{content:'';position:absolute;left:3px;top:3px;width:12px;height:12px;border-radius:50%;background:white}.ob-behavior .ob-toggle input[type=checkbox]:checked{background:var(--accent)}.ob-behavior .ob-toggle input[type=checkbox]:checked:after{left:17px}.ob-behavior .ob-toggle input[type=checkbox]:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.ob-behavior .ob-toggle input[type=checkbox]:disabled{opacity:.5;cursor:wait}.ob-feature-body{padding:18px 20px;border-top:1px solid var(--border);background:color-mix(in srgb,var(--surface-raised) 35%,var(--surface-solid))}.ob-field{display:grid;gap:9px;font-size:12px;font-weight:600}.ob-field select{max-width:340px}.ob-feature select,.ob-feature textarea{background:var(--input);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:10px 12px;font:inherit;width:100%;min-width:0}.ob-feature textarea{margin-top:9px;resize:vertical;line-height:1.7;font-size:13px}.ob-welcome-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}.ob-welcome-grid>div{min-width:0}.ob-text-meta{display:flex;justify-content:space-between;gap:10px;font-size:11px;color:var(--muted);line-height:1.7}.ob-text-meta span:last-child{white-space:nowrap}.ob-preview{background:var(--surface-solid);border:1px dashed var(--border);border-radius:8px;padding:14px}.ob-message{margin-top:13px;border-left:3px solid var(--accent);padding:9px 12px;font-size:13px;line-height:1.8;overflow-wrap:anywhere}.ob-message strong{display:block;color:var(--accent)}.ob-message span{white-space:pre-wrap}.ob-recall-flow{display:flex;align-items:center;flex-wrap:wrap;gap:12px;font-size:12px}.ob-recall-flow>span{color:var(--muted)}.ob-detail{margin-top:12px!important}.ob-mode-note{border-left:3px solid var(--accent);padding:6px 10px}.ob-wide{grid-column:1/-1}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media(max-width:680px){.ob-welcome-grid{grid-template-columns:1fr}.ob-scope{display:none}.ob-feature header,.ob-feature-body{padding:16px}.ob-feature header{gap:12px}.ob-toggle{flex-direction:column;gap:5px!important}.ob-text-meta{font-size:10px}}
</style>
