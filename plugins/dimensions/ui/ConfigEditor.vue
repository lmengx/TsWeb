<script setup>
import DimensionToggle from './DimensionToggle.vue'
import DimensionSelect from './DimensionSelect.vue'
import { computed, ref } from 'vue'
import { UiModal } from '@tsweb/client'
import TargetEditor from './TargetEditor.vue'
import CaptchaWorldEditor from './CaptchaWorldEditor.vue'
import IdentityEditor from './IdentityEditor.vue'
import MainCitySettings from './MainCitySettings.vue'
const props = defineProps({ editor: Object, servers: Array, issues: { type: Array, default: () => [] }, runtime: Object, snapshot: Object, busy: Boolean, dirty: Boolean, error: String, request: Function })
const emit = defineEmits(['save', 'cancel', 'close', 'stop', 'remove', 'reload', 'admission-dirty', 'refresh', 'main-city', 'identity'])
const listening = computed(() => !!props.runtime?.pid && !props.runtime.paused && props.runtime.phase !== 'stopped')
const config = computed(() => props.editor.config)
const row = computed(() => config.value.targets.find(item => item.id === props.editor.targetId))
const enabledTargets = computed(() => config.value.targets.filter(item => item.enabled))
const defaults = computed(() => enabledTargets.value.filter(item => item.entry))
const multipleDefaults = computed(() => defaults.value.length > 1)
const defaultChoice = ref('')
const worldBusy = ref(false)
const targetEditor = ref(null), targetActions = ref({ section: 'overview', admissionDirty: false, admissionBusy: false, admissionAvailable: false })
function submit() { if (worldBusy.value) return; if (props.editor.kind === 'target' && targetActions.value.section === 'admission') return targetEditor.value?.saveAdmission(); emit('save') }
function addDefault() { const target = enabledTargets.value.find(t => t.id === defaultChoice.value); if (target) { target.entry = true; target.distributionValue ??= 10; defaultChoice.value = '' } }
function moveDefault(row, delta) {
  const adjacent = defaults.value[defaults.value.indexOf(row) + delta]; if (!adjacent) return
  const rows = config.value.targets, a = rows.indexOf(row), b = rows.indexOf(adjacent)
  ;[rows[a], rows[b]] = [rows[b], rows[a]]
}
const title = computed(() => props.editor.kind === 'mainCity' ? '主城设置' : props.editor.kind === 'identity' ? '中心账号与互通策略' : props.editor.kind === 'captcha' ? '验证码世界' : props.editor.kind === 'entry' ? '编辑维度入口' : props.editor.isNew ? '添加子服' : `编辑子服 · ${row.value?.name || '未命名'}`)
</script>
<template>
  <UiModal :title="title" :close-on-backdrop="!busy && !worldBusy" @close="!worldBusy && $emit('close')">
    <form
      class="dimensions-editor"
      :novalidate="editor.kind === 'target' && targetActions.section === 'admission'"
      :class="{
        'entry-shell': ['entry', 'captcha', 'mainCity'].includes(editor.kind),
        'service-shell': ['captcha', 'mainCity'].includes(editor.kind),
        'identity-shell': editor.kind === 'identity',
        'target-shell': editor.kind === 'target',
      }"
      @submit.prevent="submit"
    >
      <p v-if="error" class="editor-error" role="alert">{{ error }}</p>
      <div class="service-content" v-if="editor.kind === 'mainCity'">
        <button
          v-if="editor.returnToIdentity"
          type="button"
          class="back-to-identity"
          :disabled="busy || worldBusy"
          @click="$emit('identity')"
        >
          ← 返回中心设置
        </button>
        <MainCitySettings :config="config" :request="request" :disabled="busy" @busy="worldBusy = $event" />
      </div>
      <IdentityEditor
        v-else-if="editor.kind === 'identity'"
        :config="config"
        :request="request"
        :disabled="busy"
        :standalone="editor.standalone"
        :initial-section="editor.initialSection || 'accounts'"
        @main-city="$emit('main-city')"
        @busy="worldBusy = $event"
      />
      <template v-else-if="editor.kind === 'entry'">
        <div class="entry-layout">
          <section class="entry-network">
            <h3>
              <span>01</span>
              网络监听
            </h3>
            <div v-if="listening" class="listener-lock">
              <div>
                <strong>{{ editor.standalone ? '游戏入口正在运行' : '维度进程正在运行' }}</strong>
                <p v-if="editor.standalone">请等待玩家离开并完成交档，再暂停入口修改监听地址和端口。其他策略可以直接保存。</p>
                <p v-else>监听地址和端口需停止后修改；其余策略可以直接保存。停止会断开当前中转连接。</p>
              </div>
              <button type="button" data-action="stop-to-edit" :disabled="busy || worldBusy" @click="$emit('stop')">
                {{ editor.standalone ? '暂停后编辑' : '停止后编辑' }}
              </button>
            </div>
            <fieldset :disabled="busy || worldBusy" class="editor-grid">
              <label>
                监听地址
                <input
                  v-model.trim="config.listenHost"
                  data-field="listenHost"
                  required
                  maxlength="45"
                  :readonly="listening"
                  placeholder="0.0.0.0"
                />
                <small>本机 IPv4 / IPv6；0.0.0.0 表示监听全部 IPv4 网卡。</small>
              </label>
              <label>
                入口端口
                <input
                  v-model.number="config.listenPort"
                  data-field="listenPort"
                  type="number"
                  min="1"
                  max="65535"
                  required
                  :readonly="listening"
                />
              </label>
            </fieldset>
            <details class="advanced" open>
              <summary>连接策略</summary>
              <fieldset :disabled="busy || worldBusy" class="editor-grid">
                <label>
                  连接超时（毫秒）
                  <input
                    v-model.number="config.connectTimeoutMs"
                    data-field="connectTimeoutMs"
                    type="number"
                    min="3000"
                    max="60000"
                    required
                  />
                </label>
                <label>
                  每 IP 最大连接数
                  <input
                    v-model.number="config.connectionLimit"
                    data-field="connectionLimit"
                    type="number"
                    min="1"
                    max="100"
                    required
                  />
                </label>
                <label>
                  每 IP 十秒连接上限
                  <input
                    v-model.number="config.connectionRate"
                    data-field="connectionRate"
                    type="number"
                    min="1"
                    max="1000"
                    required
                  />
                </label>
              </fieldset>
            </details>
          </section>
          <section class="entry-routing">
            <h3>
              <span>02</span>
              世界分流与回退
            </h3>
            <section class="default-worlds">
              <div class="defaults-heading">
                <div>
                  <h3>默认世界</h3>
                  <p>玩家首次连接入口时进入的世界</p>
                </div>
                <label v-if="multipleDefaults" class="routing-mode">
                  分流方式
                  <DimensionSelect v-model="config.routingMode" data-field="routingMode" :disabled="busy || worldBusy">
                    <option value="fill">足人</option>
                    <option value="weight">权重</option>
                  </DimensionSelect>
                </label>
              </div>
              <div class="default-list" :class="{ 'has-routing': multipleDefaults }">
                <div v-for="(target, index) in defaults" :key="target.id" class="default-row" :data-default="target.id">
                  <span v-if="multipleDefaults" class="default-index">{{ index + 1 }}</span>
                  <span v-else class="default-dot" aria-hidden="true"></span>
                  <strong :title="target.name">{{ target.name }}</strong>
                  <template v-if="multipleDefaults">
                    <label class="distribution-value">
                      {{ config.routingMode === 'weight' ? '权重' : '足人人数' }}
                      <input
                        v-model.number="target.distributionValue"
                        :data-distribution="target.id"
                        :disabled="busy || worldBusy"
                        type="number"
                        min="1"
                        max="100000"
                        required
                      />
                    </label>
                    <div class="default-actions">
                      <button
                        type="button"
                        :disabled="busy || !index"
                        :aria-label="'上移默认世界 ' + target.name"
                        @click="moveDefault(target, -1)"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        :disabled="busy || index === defaults.length - 1"
                        :aria-label="'下移默认世界 ' + target.name"
                        @click="moveDefault(target, 1)"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        class="remove-default"
                        :disabled="busy || worldBusy"
                        :aria-label="'移除默认世界 ' + target.name"
                        @click="target.entry = false"
                      >
                        移除
                      </button>
                    </div>
                  </template>
                  <span v-else class="single-default-label">默认</span>
                </div>
                <p v-if="!defaults.length" class="defaults-empty">请选择一个默认世界</p>
              </div>
              <p v-if="multipleDefaults" class="routing-description" data-routing-description>
                {{
                  config.routingMode === 'weight'
                    ? '按配置权重分配首次连接。'
                    : '按列表顺序达到指定人数；全部达到后，按相同数值作为权重分配。'
                }}
                <span>统计子服全部在线人数，含直连；不限制主动切服。</span>
              </p>
              <div class="default-add">
                <DimensionSelect v-model="defaultChoice" aria-label="选择默认世界" :disabled="busy || worldBusy">
                  <option value="">选择已添加的世界</option>
                  <option v-for="target in enabledTargets.filter((t) => !t.entry)" :key="target.id" :value="target.id">
                    {{ target.name }}
                  </option>
                </DimensionSelect>
                <button
                  type="button"
                  class="add-default"
                  data-action="add-default"
                  aria-label="添加默认世界"
                  :disabled="busy || !defaultChoice"
                  @click="addDefault"
                >
                  <span aria-hidden="true">＋</span>
                  {{ defaults.length ? '多默认世界自动分流' : '设为默认世界' }}
                </button>
              </div>
            </section>
            <fieldset :disabled="busy || worldBusy" class="editor-grid">
              <label class="full">
                故障回退大厅（全局）
                <DimensionSelect v-model="config.fallbackId" data-field="fallbackId">
                  <option value="">请选择备用大厅</option>
                  <option v-for="target in enabledTargets" :key="target.id" :value="target.id">
                    {{ target.name || '未命名子服' }}
                  </option>
                </DimensionSelect>
                <small>所有默认世界均拒绝首次连接，或进服后网络中断时，尝试转入此世界。</small>
              </label>
            </fieldset>
          </section>
        </div>
      </template>
      <div class="service-content" v-else-if="editor.kind === 'captcha'">
        <p class="editor-description">
          首次连接先进入这个虚拟世界，验证通过后再进入默认世界。配置保存后对新连接生效，正在验证的玩家继续使用原场景。
        </p>
        <fieldset :disabled="busy || worldBusy" class="editor-grid">
          <label class="full captcha-setting">
            <span>
              <DimensionToggle v-model="config.captchaEnabled" data-field="captchaEnabled" />
              启用验证码世界
            </span>
            <small>
              默认关闭。按聊天提示输入随机的 6 位数字；输入其它聊天或命令立即踢出，20
              秒未通过也会踢出。验证期间不连接子服，任何聊天都不会转发。
            </small>
          </label>
        </fieldset>
        <CaptchaWorldEditor
          v-if="config.captchaWorld && request"
          key="captcha-world"
          :settings="config.captchaWorld"
          :request="request"
          :disabled="busy"
          @busy="worldBusy = $event"
        />
      </div>
      <TargetEditor
        v-else-if="row"
        ref="targetEditor"
        :editor="editor"
        :servers="servers"
        :issues="issues"
        :snapshot="snapshot"
        :request="request"
        :busy="busy"
        :dirty="dirty"
        @busy="worldBusy = $event"
        @admission-dirty="$emit('admission-dirty', $event)"
        @action-state="targetActions = $event"
        @remove="$emit('remove')"
        @refresh="$emit('refresh')"
      />
      <footer class="editor-footer">
        <span class="draft-state" :class="{ 'has-changes': dirty || targetActions.admissionDirty }">
          <i v-if="dirty || targetActions.admissionDirty" />
          {{
            editor.kind === 'target' && targetActions.section === 'admission'
              ? targetActions.admissionDirty
                ? '人数策略有未保存修改'
                : '人数策略独立保存'
              : dirty
                ? '有未保存的修改'
                : '配置已保存'
          }}
          <small v-if="editor.kind === 'target' && targetActions.section === 'admission' && dirty">
            其他分类的草稿尚未保存
          </small>
        </span>
        <div>
          <button
            v-if="editor.kind === 'target' && targetActions.section !== 'admission' && targetActions.admissionDirty"
            type="button"
            class="admission-pending"
            @click="targetEditor?.open('admission')"
          >
            先保存人数策略 →
          </button>
          <button type="button" :disabled="busy || worldBusy || targetActions.admissionBusy" @click="$emit('cancel')">
            取消
          </button>
          <button
            type="submit"
            class="save-editor"
            :disabled="
              busy ||
              worldBusy ||
              (editor.kind === 'target' && targetActions.section === 'admission'
                ? targetActions.admissionBusy || !targetActions.admissionDirty || !targetActions.admissionAvailable
                : !dirty || targetActions.admissionDirty)
            "
          >
            {{
              busy || targetActions.admissionBusy
                ? '正在保存…'
                : editor.kind === 'target' && targetActions.section === 'admission'
                  ? '保存人数策略到子服'
                  : '保存配置'
            }}
          </button>
        </div>
      </footer>
      <button v-if="error" type="button" class="reload-editor" :disabled="busy || worldBusy" @click="$emit('reload')">
        重新读取配置（放弃本次修改）
      </button>
    </form>
  </UiModal>
</template>
<style scoped>
.maintenance-settings{border-top:1px solid var(--border);padding-top:18px;margin:20px 0}.maintenance-settings h3{margin:0 0 16px;font-size:14px}.maintenance-toggle{display:flex;align-items:center;gap:8px;margin-bottom:12px;color:var(--text)}.maintenance-toggle input{width:16px;height:16px;accent-color:var(--accent)}.maintenance-settings textarea{width:100%;box-sizing:border-box;resize:vertical;font:inherit;color:var(--text);background:var(--input);border:1px solid var(--border);border-radius:8px;padding:11px 12px}
.captcha-setting>span{display:flex;align-items:center;gap:8px;color:var(--text);font-weight:600}.captcha-setting input{width:16px;height:16px;margin:0;accent-color:var(--accent)}
.default-worlds{border-top:1px solid var(--border);padding-top:22px;margin-bottom:24px}.defaults-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px}.defaults-heading h3{font-size:14px;margin:0 0 6px}.defaults-heading p{font-size:12px;color:var(--muted);margin:0}.routing-mode{display:flex;align-items:center;gap:9px;color:var(--muted);font-size:12px;white-space:nowrap}.routing-mode select,.default-add select,.default-row input{font:inherit;color:var(--text);background:var(--input);border:1px solid var(--border);border-radius:7px;padding:9px 10px;min-width:0;box-sizing:border-box}.routing-mode select{width:82px}.default-list{border:1px solid var(--border);border-radius:10px;overflow:hidden}.default-row{display:flex;gap:12px;align-items:center;min-width:0;padding:12px 14px}.default-row+.default-row{border-top:1px solid var(--border)}.default-row strong{flex:1;min-width:0;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.default-dot{width:7px;height:7px;border-radius:50%;background:var(--accent);flex-shrink:0}.default-index{width:22px;height:22px;border-radius:6px;background:var(--surface-raised);color:var(--muted);display:grid;place-items:center;font-size:11px;flex-shrink:0}.single-default-label{font-size:11px;color:var(--accent)}.distribution-value{display:flex;align-items:center;gap:9px;font-size:11px;color:var(--muted);white-space:nowrap}.default-row input{width:84px;text-align:right}.default-actions{display:flex;gap:4px}.dimensions-editor .default-actions button{padding:6px 9px;background:transparent}.dimensions-editor .default-actions .remove-default{border-color:transparent;color:var(--muted)}.routing-description{font-size:12px;line-height:1.8;color:var(--muted);margin:12px 0 0}.routing-description span{display:block}.default-add{display:flex;align-items:stretch;gap:10px;margin-top:12px}.default-add select{flex:1;width:0}.dimensions-editor button.add-default{display:flex;align-items:center;justify-content:center;gap:6px;background:color-mix(in srgb,var(--accent) 6%,transparent);border-color:color-mix(in srgb,var(--accent) 25%,var(--border));color:var(--accent)}.add-default>span{font-size:16px;line-height:1}.defaults-empty{margin:0;padding:16px;color:var(--muted);font-size:12px}@media(max-width:600px){.defaults-heading{align-items:flex-start;flex-wrap:wrap;gap:12px}.default-row{flex-wrap:wrap;gap:10px;padding:12px}.has-routing .default-row strong{flex-basis:calc(100% - 40px)}.distribution-value{margin-left:32px;flex:1;justify-content:space-between}.default-row input{width:70px}.default-actions{margin-left:auto}.dimensions-editor .default-actions button{padding:6px 7px}.default-add{flex-wrap:wrap}.default-add select{flex-basis:100%;width:100%}.dimensions-editor button.add-default{width:100%}}
.command-input:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 16%,transparent)}.command-input input:not([type=checkbox]):focus,.command-input input:not([type=checkbox]):focus-visible{border:0;outline:none;box-shadow:none}
.dimensions-editor{color:var(--text);font-size:13px}.editor-description{color:var(--muted);line-height:1.8;margin:0 0 20px}.editor-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;border:0;padding:0;margin:0 0 22px;min-width:0}.editor-grid>label{display:flex;flex-direction:column;gap:9px;color:var(--muted);min-width:0}.editor-grid small{font-size:11px;line-height:1.7;color:var(--muted)}.full{grid-column:1/-1}.editor-grid input:not([type=checkbox]),.editor-grid select{width:100%;min-width:0;box-sizing:border-box;background:var(--input);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:11px 12px;font:inherit;font-size:13px}.editor-grid input[readonly]{opacity:.6;cursor:not-allowed}.command-input{display:flex;align-items:center;border:1px solid var(--border);border-radius:8px;background:var(--input)}.command-input span{padding-left:13px}.command-input input:not([type=checkbox]){border:0;background:transparent}.checks{display:flex;gap:20px;flex-wrap:wrap}.checks label{display:flex;gap:7px;align-items:center;color:var(--text);font-size:12px}.checks input{width:16px;height:16px;accent-color:var(--primary)}.advanced{border-top:1px solid var(--border);padding-top:18px;margin-bottom:22px}.advanced summary{cursor:pointer;color:var(--text);margin-bottom:18px}.listener-lock{display:flex;gap:18px;align-items:center;justify-content:space-between;background:color-mix(in srgb,var(--accent) 5%,transparent);border:1px solid var(--border);border-radius:9px;padding:14px;margin-bottom:22px}.listener-lock strong{font-size:12px}.listener-lock p{font-size:11px;color:var(--muted);line-height:1.8;margin:5px 0 0}.dimensions-editor button{font:inherit;font-size:12px;padding:9px 13px;white-space:nowrap;background:var(--surface-raised);color:var(--text);border:1px solid var(--border);border-radius:7px;cursor:pointer}.dimensions-editor button:disabled{opacity:.4;cursor:not-allowed}.dimensions-editor button.save-editor{background:var(--primary);color:#fff;border-color:transparent}.editor-footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:22px;border-top:1px solid var(--border);padding-top:18px}.editor-footer>div{display:flex;gap:9px;margin-left:auto}.draft-state{font-size:11px;color:var(--muted)}.editor-footer button.remove{color:var(--danger);background:transparent}.editor-error{color:var(--danger);background:color-mix(in srgb,var(--danger) 5%,transparent);border:1px solid color-mix(in srgb,var(--danger) 30%,transparent);border-radius:8px;line-height:1.8;padding:12px;margin:0 0 18px;overflow-wrap:anywhere}.dimensions-editor button.reload-editor{margin-top:16px;background:transparent;font-size:11px}.dimensions-editor :focus-visible{outline:2px solid var(--accent);outline-offset:3px}@media(max-width:600px){.editor-grid{grid-template-columns:minmax(0,1fr);gap:16px}.listener-lock{align-items:flex-start;flex-direction:column;gap:12px}.editor-footer{gap:12px}.editor-footer .draft-state{margin-left:auto}.editor-footer>div{width:100%;justify-content:flex-end}.checks{gap:14px}}

.dimension-select{min-width:0}
 .routing-mode .dimension-select{width:82px}.default-add>.dimension-select{flex:1;width:0}@media(max-width:600px){.default-add>.dimension-select{flex-basis:100%;width:100%}}
.advanced{padding:0;border:1px solid var(--border);border-radius:10px;background:var(--input);overflow:hidden}.advanced>summary{display:flex;align-items:center;justify-content:space-between;gap:12px;list-style:none;padding:14px 16px;margin:0;font-size:12px;font-weight:600}.advanced>summary::-webkit-details-marker{display:none}.advanced>summary:after{content:'+';color:var(--muted);font-size:18px;font-weight:400}.advanced[open]>summary{border-bottom:1px solid var(--border)}.advanced[open]>summary:after{content:'−'}.advanced>.editor-grid{padding:18px 16px;margin:0}
</style>

<style scoped>
.service-content { overflow-y: auto; padding: 20px; }
.service-content .back-to-identity { margin-bottom: 16px; color: var(--accent); }
.entry-shell { display: flex; flex-direction: column; min-height: 0; }
.entry-layout {
  display: grid;
  grid-template-columns: minmax(0, 4fr) minmax(0, 5fr);
  gap: 18px;
  padding: 22px;
  overflow-y: auto;
  background: var(--input);
}
.entry-layout > section {
  min-width: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 13px;
  padding: 18px;
}
.entry-layout > section > h3 { display: flex; align-items: center; gap: 10px; font-size: 15px; margin: 0 0 18px; }
.entry-layout h3 span { font: 600 13px var(--mono, monospace); padding: 4px 6px; background: var(--surface-raised); color: var(--accent); border-radius: 6px; }
.entry-layout .listener-lock { margin-bottom: 16px; gap: 10px; padding: 12px; }
.entry-layout .listener-lock button { flex-shrink: 0; padding: 8px 9px; color: var(--danger); background: var(--surface); }
.entry-layout .editor-grid { gap: 12px; margin: 0; }
.entry-layout label { margin: 0; }
.entry-network > .editor-grid { grid-template-columns: minmax(0, 1.6fr) minmax(90px, 1fr); }
.entry-layout .advanced { margin: 16px 0 0; overflow: visible; }
.entry-layout .advanced > .editor-grid { padding: 14px; }
.entry-layout .advanced label:first-child { grid-column: 1/-1; }
.entry-layout .default-worlds { margin-bottom: 16px; padding: 0 0 18px; border: 0; border-bottom: 1px solid var(--border); }
.entry-layout .defaults-heading { flex-wrap: wrap; }
.entry-layout .default-row { flex-wrap: wrap; padding: 10px; gap: 8px; }
.entry-layout .has-routing .default-row strong { flex-basis: calc(100% - 40px); }
.entry-layout .distribution-value { margin-left: 0; }
.entry-layout .default-actions { margin-left: auto; }
.entry-shell > .editor-footer { margin: 0; padding: 14px 22px; flex-shrink: 0; }
.entry-shell > .editor-error { margin: 8px 20px; max-height: 15dvh; overflow: auto; }
.entry-shell > .reload-editor { margin: 0 20px 12px; align-self: flex-start; }
@media(max-width: 880px) {
  .service-content { padding: 14px; }
  .entry-layout { grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 12px; }
  .entry-layout > section { padding: 14px; }
  .entry-shell > .editor-footer { padding: 12px; }
  .entry-shell > .editor-footer > div { width: auto; }
  .entry-shell > .editor-footer .draft-state { margin: 0; }
}
@media(max-width: 400px) {
  .entry-network > .editor-grid { grid-template-columns: 1fr; }
}
</style>
