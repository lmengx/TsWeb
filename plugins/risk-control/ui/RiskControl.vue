<script setup>
import { computed } from 'vue';
import { useHost, useDirtyGuard, UiModal } from '@tsweb/client';
import { useRiskControl, TARGETS, targetLabels, sameTargets } from './use-risk-control.js';
const host = useHost();
const { config, settings, settingsDirty, settingsConflict, resetSettings, snapshot, selected, expanded, loading, busy, error, listError, success,
  players, hitPlayers, hits, affected, canAct, canWrite, entryUnsupported, stale, kickConfirm, load, refreshPlayers,
  setRule, confirmKick, executeKick, saveSettings, refreshProxy } = useRiskControl(host);
useDirtyGuard(() => settingsDirty.value);
const countStatus = status => players.value.filter(p => p.proxyStatus === status).length;
const statusText = s => ({ normal: '正常', proxy: '海外/代理', unknown: config.value?.proxy.includeUnknown ? '未知（拦截）' : '未知（放行）',
  unavailable: '检测不可用（放行）', pending: '检测中', disabled: '检测关闭' }[s] || '未知');
const textField = field => computed({ get: () => settings.value?.[field]?.join(', ') || '',
  set: value => { settings.value[field] = value.split(/[,，]/).map(s => s.trim()).filter(Boolean); } });
const groupsText = textField('exemptGroups');
const ispText = computed({ get: () => settings.value?.proxy.allowIsps.join(', ') || '',
  set: v => { settings.value.proxy.allowIsps = v.split(/[,，]/).map(s => s.trim()).filter(Boolean); } });
const keywordText = computed({ get: () => settings.value?.proxy.proxyKeywords.join(', ') || '',
  set: v => { settings.value.proxy.proxyKeywords = v.split(/[,，]/).map(s => s.trim()).filter(Boolean); } });
</script>

<template>
  <div class="risk-page">
    <div v-if="!host.state.serverId" class="notice">请先选择服务器</div>
    <div v-else-if="loading" class="notice" role="status">正在加载实时风控…</div>
    <div v-if="error" class="notice error" role="alert">{{ error }} <button v-if="!config" @click="load">重试</button></div>
    <div v-if="success" class="notice success" role="status">{{ success }}</div>
    <template v-if="config && !loading">
      <div v-if="listError" class="notice error" role="alert">{{ listError }} <button :disabled="!!busy" @click="refreshPlayers">重新读取</button></div>
      <div v-if="snapshot?.apiHealth === 'degraded'" class="notice warning">ip.sb 服务异常，检测不可用的 IP 临时放行；其他群体条件继续生效。</div>
      <div v-if="snapshot?.historyError" class="notice warning">{{ snapshot.historyError }}</div>
      <div v-if="config.qqBindExempt && snapshot?.qqAvailable === false" class="notice warning">QQ 绑定插件不可用：无法核实的已登录玩家暂受保护，定向限制与踢出跳过这些玩家。全员禁入不受此保护。</div>
      <div v-if="stale && snapshot" class="notice warning">配置与名单版本不一致，请重新读取后操作。</div>

      <section class="section-card">
        <header><h2>选择玩家群体</h2><button class="link-btn" :disabled="!!busy" @click="refreshPlayers">刷新名单</button></header>
        <p class="section-desc">多选群体，任一命中即选中，重复玩家只计算一次。</p>
        <div v-for="t in TARGETS" :key="t.key" class="target-row">
          <div class="target-main">
            <label class="target-check"><input v-model="selected" :value="t.key" type="checkbox" :disabled="!!busy" /><span>{{ t.label }}</span></label>
            <span class="target-hint">{{ t.hint }}</span>
            <div class="target-meta"><span class="target-count">{{ snapshot ? hitPlayers(t.key).length : '—' }} 人</span>
              <button class="link-btn" :aria-expanded="expanded === t.key" @click="expanded = expanded === t.key ? '' : t.key">{{ expanded === t.key ? '收起' : '名单' }}</button></div>
          </div>
          <div v-if="expanded === t.key" class="target-list">
            <div v-if="!hitPlayers(t.key).length" class="empty">{{ snapshot ? '无命中玩家' : '正在读取名单' }}</div>
            <div v-for="p in hitPlayers(t.key)" :key="p.id" class="player-row">
              <span class="p-name">{{ p.name || '(未登录)' }}<small v-if="p.protectedPlayer">保护</small></span>
              <span class="p-ip">{{ p.ip }}</span><span class="p-geo">{{ [p.geo?.country, p.geo?.isp].filter(Boolean).join(' · ') || '暂无归属信息' }}</span>
              <span class="badge" :class="p.proxyStatus">{{ statusText(p.proxyStatus) }}</span>
            </div>
          </div>
        </div>
        <footer aria-live="polite">命中 {{ hits.length }} 人<span>保护 {{ hits.length - affected.length }} 人</span><span>可踢出 {{ affected.length }} 人</span></footer>
      </section>

      <section class="section-card">
        <h2>执行操作</h2><p class="section-desc">开启开关时保存当前选区；之后改变勾选，不会改变已生效规则。</p>
        <div class="action-row">
          <div class="action-info"><strong>踢出选中群体</strong><span>仅对当前在线玩家执行一次 · 预估 {{ affected.length }} 人</span></div>
          <button class="action-btn danger" :disabled="!canAct || !selected.length || !affected.length" @click="confirmKick">{{ busy === 'kick' ? '执行中…' : '执行踢出' }}</button>
        </div>
        <div v-for="[key, title] in [['blockEnter', '禁止进入'], ['blockChat', '禁言']]" :key="key" class="action-row">
          <div class="action-info"><strong>{{ title }}</strong>
            <span v-if="config[key].enabled" class="active-rule">拦截中：{{ targetLabels(config[key].targets) }}</span><span v-else>未开启</span>
            <span v-if="config[key].enabled && !sameTargets(config[key].targets, selected)" class="changed">当前选区已变化 <button class="link-btn" :disabled="!canAct || !selected.length || key === 'blockEnter' && entryUnsupported" @click="setRule(key, true)">更新为当前选区</button></span>
            <span v-if="key === 'blockEnter' && (selected.includes('all') || config.blockEnter.enabled && config.blockEnter.targets.includes('all'))" class="changed">全员禁入在连接阶段拦截，不接受账号或用户组豁免。</span>
            <span v-if="key === 'blockEnter' && entryUnsupported" class="changed">未登录群体仅支持禁言或踢出。</span>
          </div>
          <label class="switch"><input :checked="config[key].enabled" :aria-label="title" type="checkbox" :disabled="config[key].enabled ? !canWrite : !canAct || !selected.length || key === 'blockEnter' && entryUnsupported" @change="setRule(key, $event.target.checked); $event.target.checked = config[key].enabled" /><span class="slider"></span></label>
        </div>
        <p class="section-note">定向禁入在账号登录后判定。禁言仅限制普通聊天，登录和其他命令继续放行。高级设置中的保护对定向禁入、禁言和踢出生效。</p>
      </section>

      <section class="section-card">
        <header><h2>代理检测状态</h2><button class="action-btn warning-btn" :disabled="!canAct || !config.proxy.enabled" @click="refreshProxy">{{ busy === 'refresh' ? '重新检测中…' : '重新检测' }}</button></header>
        <div class="status-summary"><span>海外/代理 {{ countStatus('proxy') }} 人</span><span>未知 {{ countStatus('unknown') }} 人</span><span>检测中 {{ countStatus('pending') }} 人</span><span>不可用 {{ countStatus('unavailable') }} 人</span></div>
        <p class="section-note">{{ config.proxy.enabled ? `信息不足时${config.proxy.includeUnknown ? '拦截' : '放行'}；请求失败时放行。检测基于 IP 归属，不能证明玩家使用了代理。` : '代理检测已关闭' }}</p>
      </section>

      <section class="section-card">
        <h2>高级设置</h2>
        <div v-if="settingsConflict" class="notice warning" role="alert">高级设置已被其他管理员修改，当前草稿不能覆盖新设置。<button :disabled="!!busy" @click="resetSettings">放弃草稿并载入最新设置</button></div>
        <details><summary>展开设置<span v-if="settingsDirty"> · 尚未保存</span></summary>
          <fieldset :disabled="!!busy">
            <label class="setting-check"><span>绑定 QQ 玩家直接放行<small>定向禁入、禁言及踢出均豁免；全员禁入除外</small></span><input v-model="settings.qqBindExempt" type="checkbox" /></label>
            <label class="field">豁免组（逗号分隔）<input v-model="groupsText" type="text" /></label>
            <label class="setting-check"><span>代理检测（ip.sb）<small>关闭后不发起新的检测请求</small></span><input v-model="settings.proxy.enabled" type="checkbox" /></label>
            <label class="setting-check"><span>信息不足的 IP 也纳入限制</span><input v-model="settings.proxy.includeUnknown" type="checkbox" /></label>
            <label class="field">检测缓存时长（小时）<input v-model.number="settings.proxy.cacheTtlHours" type="number" min="1" max="168" /></label>
            <label class="field">允许 ISP 白名单（逗号分隔）<textarea v-model="ispText" rows="2"></textarea></label>
            <label class="field">代理特征关键字（逗号分隔）<textarea v-model="keywordText" rows="2"></textarea></label>
            <button class="action-btn" :disabled="!canAct || !settingsDirty || settingsConflict" @click="saveSettings">{{ busy === 'settings' ? '保存中…' : '保存高级设置' }}</button>
          </fieldset>
        </details>
      </section>
    </template>
    <UiModal v-if="kickConfirm" title="确认踢出选中群体" contained :close-on-backdrop="!busy" @close="!busy && (kickConfirm = false)">
      <div class="kick-dialog"><p>{{ targetLabels(selected) }}</p><p>按执行时的在线名单复核，当前可踢出 {{ affected.length }} 人，保护 {{ hits.length - affected.length }} 人。</p>
        <p class="kick-names">{{ affected.map(p => p.name).join('、') }}</p>
        <div class="dialog-actions"><button class="action-btn" :disabled="!!busy" @click="kickConfirm = false">取消</button><button class="action-btn danger" :disabled="!canAct || !affected.length" @click="executeKick">{{ busy === 'kick' ? '执行中…' : '确认踢出' }}</button></div></div>
    </UiModal>
  </div>
</template>

<style scoped>
.risk-page{max-width:800px;width:100%;color:var(--text);font-size:14px;box-sizing:border-box}
.section-card{background:var(--surface-solid);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:16px}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
h2{font-size:16px;font-weight:600;margin:0}.section-desc{color:var(--muted);font-size:13px;line-height:1.6;margin:8px 0 12px}
.target-row{border-bottom:1px solid var(--border-light);padding:12px 0}.target-row:last-of-type{border-bottom:0}
.target-main{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.target-check{display:flex;align-items:center;gap:8px;font-weight:600;min-width:158px;cursor:pointer}
input[type=checkbox]{accent-color:var(--primary);width:16px;height:16px;flex-shrink:0}
.target-hint{color:var(--muted);font-size:12px;flex:1;min-width:150px;line-height:1.5}.target-meta{display:flex;align-items:center;gap:8px;margin-left:auto}
.target-count{font-variant-numeric:tabular-nums;color:var(--muted);font-size:12px;white-space:nowrap}.link-btn{border:0;background:transparent;color:var(--accent);padding:4px;font:inherit;font-size:12px;cursor:pointer}
.target-list{background:var(--surface-raised);border-radius:6px;padding:6px;margin-top:8px}.empty{padding:8px;color:var(--muted)}
.player-row{display:flex;align-items:center;gap:10px;padding:7px 4px;flex-wrap:wrap;font-size:12px;overflow-wrap:anywhere}.p-name{min-width:90px;font-weight:600;display:flex;gap:6px;align-items:center}.p-name small{font-weight:400;color:var(--ok)}.p-ip{font-family:var(--mono);color:var(--muted)}.p-geo{flex:1;color:var(--muted);min-width:100px}
.badge{border-radius:4px;padding:3px 6px;background:var(--surface-solid);color:var(--muted)}.badge.proxy{color:var(--danger)}.badge.unknown{color:var(--warn)}.badge.normal{color:var(--ok)}
footer{display:flex;gap:16px;flex-wrap:wrap;color:var(--muted);font-size:12px;margin-top:12px;padding-top:12px;border-top:1px solid var(--border)}
.action-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid var(--border-light)}.action-row:last-of-type{border-bottom:0}
.action-info{display:flex;flex-direction:column;gap:5px;min-width:0;flex:1}.action-info strong{font-weight:600}.action-info>span{font-size:12px;color:var(--muted);line-height:1.6}.action-info .active-rule{color:var(--danger)}.action-info .changed{color:var(--warn)}
.action-btn{font:inherit;font-size:13px;border:1px solid var(--border);background:var(--surface-raised);color:var(--text);border-radius:7px;padding:8px 14px;cursor:pointer;flex-shrink:0;line-height:1.4}.action-btn.danger{color:var(--danger);background:color-mix(in srgb,var(--danger) 10%,var(--surface-solid));border-color:color-mix(in srgb,var(--danger) 35%,var(--border))}.warning-btn{color:var(--warn)}button:disabled{opacity:.5;cursor:not-allowed}
.switch{display:inline-flex;position:relative;flex-shrink:0;width:42px;height:24px}.switch input{position:absolute;opacity:0;width:42px;height:24px;margin:0;z-index:1;cursor:pointer}.slider{width:42px;height:24px;border-radius:14px;background:var(--surface-raised);border:1px solid var(--border);box-sizing:border-box}.slider:before{content:'';display:block;width:16px;height:16px;background:var(--muted);border-radius:50%;transform:translate(3px,3px)}.switch input:checked+.slider{background:var(--primary);border-color:var(--primary)}.switch input:checked+.slider:before{background:var(--text);transform:translate(21px,3px)}.switch input:focus-visible+.slider{outline:2px solid var(--accent);outline-offset:3px}.switch input:disabled+.slider{opacity:.5}
.section-note{font-size:12px;color:var(--muted);line-height:1.6;margin:12px 0 0}.status-summary{display:flex;gap:16px;flex-wrap:wrap;margin-top:16px;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
summary{color:var(--accent);cursor:pointer;font-size:13px;margin-top:12px}fieldset{padding:0;border:0;min-width:0;margin:10px 0 0}.field{display:flex;flex-direction:column;gap:7px;padding:10px 0;font-size:13px}.field input,.field textarea{font:inherit;background:var(--input);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:8px;width:100%;box-sizing:border-box}.field input[type=number]{max-width:140px}.field textarea{resize:vertical}.setting-check{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;font-size:13px;cursor:pointer;border-bottom:1px solid var(--border-light)}.setting-check span{display:flex;flex-direction:column;gap:5px}.setting-check small{color:var(--muted);font-size:12px;line-height:1.5}fieldset>.action-btn{margin-top:12px}
.notice{padding:12px 14px;background:var(--surface-solid);border:1px solid var(--border);border-radius:8px;margin-bottom:12px;font-size:13px;line-height:1.6}.notice.error{color:var(--danger)}.notice.warning{color:var(--warn)}.notice.success{color:var(--ok)}.notice button{font:inherit;color:var(--accent);border:0;background:transparent;cursor:pointer}
.risk-page .target-check,.risk-page .setting-check,.risk-page .field,.risk-page .switch{margin-bottom:0}
.risk-page .target-check{font-size:14px;color:var(--text);gap:8px}
.risk-page .switch{display:inline-flex;gap:0}
.risk-page .switch input{width:42px;height:24px;padding:0;border:0}
.risk-page .switch input:checked+.slider:before{background:#fff}
.kick-dialog{color:var(--text);font-size:14px;line-height:1.6}.kick-names{overflow-wrap:anywhere;color:var(--muted)}.dialog-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
@media(max-width:560px){.section-card{padding:16px}.target-hint{flex-basis:100%;order:3}.target-main{gap:5px 10px}.target-check{min-width:0}.target-meta{margin-left:auto}.action-row{gap:10px}.action-btn{padding:8px 10px}.p-geo{flex-basis:100%}}
@media(pointer:coarse){button,summary,.target-check,.setting-check{min-height:44px;box-sizing:border-box}.risk-page .switch{width:44px;height:44px;align-items:center}.risk-page .switch input{height:44px;width:44px}.field input,.field textarea{font-size:16px}}
</style>
