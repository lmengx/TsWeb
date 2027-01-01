<script setup>
import { computed, ref } from 'vue'
import DimensionToggle from './DimensionToggle.vue'
import DimensionSelect from './DimensionSelect.vue'
import CaptchaWorldEditor from './CaptchaWorldEditor.vue'
const props = defineProps({ config: Object, request: Function, disabled: Boolean })
const emit = defineEmits(['busy'])
const policy = computed(() => props.config.identity), assetBusy = ref(false)
function worldBusy(value) { assetBusy.value = value; emit('busy', value) }
</script>
<template>
  <fieldset class="main-city-settings" :disabled="disabled || assetBusy">
          <section class="setting-card">
            <label class="setting-switch"
              ><span
                ><strong>使用主城</strong
                ><small>承接访客、登录验证和返回主城的玩家。</small></span
              ><DimensionToggle
                v-model="policy.mainCity.enabled"
                data-field="mainCityEnabled"
            /></label>
          </section>
          <section v-if="policy.mainCity.enabled" class="setting-card">
            <label
              >主城访客权限组<input
                v-model.trim="policy.guestGroup"
                data-field="guestGroup"
                maxlength="100"
                required
              /><small>用于未注册或尚未验证的主城访客。</small></label
            ><label class="setting-switch"
              ><span
                ><strong>使用虚拟世界</strong
                ><small
                  >由维度驱动，每个连接独享场景，支持走动与频道聊天。</small
                ></span
              ><DimensionToggle
                v-model="policy.mainCity.virtual" /></label
            ><label v-if="!policy.mainCity.virtual"
              >真实主城服务器<DimensionSelect
                v-model="policy.mainCity.targetId"
                required
              >
                <option value="">请选择服务器</option>
                <option
                  v-for="target in config.targets.filter((t) => t.enabled)"
                  :key="target.id"
                  :value="target.id"
                >
                  {{ target.name }}
                </option>
              </DimensionSelect></label
            ><template v-else
              ><div class="section-divider" />
              <CaptchaWorldEditor
                :settings="policy.mainCity.world"
                :request="request"
                main-city
                maintenance
                :disabled="disabled"
                @busy="worldBusy"
            /></template>
          </section>
          <div v-else class="empty-state">
            <span aria-hidden="true">◇</span>
            <h4>暂未启用主城</h4>
            <p>使用 QQ 注册或主城内登录之前，请先打开主城并选择世界来源。</p>
          </div>
          <div class="callout subtle">
            <strong>虚拟主城只负责接待</strong>
            <p>
              场景彼此隔离，不进行多人实体交互或角色背包写入。频道成员中可单独加入「虚拟主城」。
            </p>
          </div>
              <label v-if="policy.mainCity.enabled && policy.loginMethod === 'password' && policy.loginLocation === 'mainCity'"
                >主城密码提示<textarea
                  v-model="policy.loginPrompt"
                  rows="2"
                  maxlength="500"
                  required
                /></label>

          <section class="setting-card">
            <label class="setting-switch"
              ><span
                ><strong>未验证玩家接入聊天互通</strong
                ><small>访客消息标红，并受独立频率限制。</small></span
              ><DimensionToggle
                v-model="policy.unverifiedChat" data-field="unverifiedChat" /></label
            ><template v-if="policy.unverifiedChat"
              ><div class="grid">
                <label
                  >聊天限流（条 / 分钟）<input
                    v-model.number="policy.chatRate"
                    type="number"
                    min="0"
                    max="120"
                    required
                  /><small>默认 2；设为 0 时禁止发言。</small></label
                >
                <div>
                  <span class="field-label">加入频道</span>
                  <div class="check-list">
                    <label
                      v-for="channel in policy.channels"
                      :key="channel.id"
                      class="check"
                      ><input
                        v-model="policy.unverifiedChannels"
                        type="checkbox"
                        :value="channel.id"
                      />{{ channel.name }}</label
                    >
                  </div>
                  <small v-if="!policy.channels.length"
                    >先在「聊天频道」创建频道，再选择接入。</small
                  >
                </div>
              </div></template
            >
          </section>
  </fieldset>
</template>
<style scoped>
.main-city-settings{display:flex;flex-direction:column;gap:16px;min-width:0;border:0;padding:0;margin:0}
.main-city-settings .setting-card{display:flex;flex-direction:column;gap:17px;border:1px solid var(--border);background:var(--input);border-radius:12px;padding:20px}
.main-city-settings label{display:flex;flex-direction:column;gap:8px;font-size:13px;min-width:0}.main-city-settings small{font-size:12px;line-height:1.7;color:var(--muted)}
.main-city-settings .setting-switch{display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:18px;margin:0}.setting-switch>span{display:flex;flex-direction:column;gap:5px}.setting-switch .dimension-toggle{flex-shrink:0}
.main-city-settings .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.main-city-settings input:not([type=checkbox]),.main-city-settings textarea{box-sizing:border-box;width:100%;background:var(--surface-solid);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:10px;font:inherit}.main-city-settings textarea{resize:vertical;min-height:84px}
.main-city-settings .check-list{display:flex;flex-wrap:wrap;gap:10px}.main-city-settings .check{flex-direction:row;align-items:center}.main-city-settings .empty-state{padding:24px;text-align:center;border:1px dashed var(--border);border-radius:10px;color:var(--muted)}
.main-city-settings .callout{padding:16px 18px;background:var(--input);border-left:3px solid var(--accent);border-radius:7px}.main-city-settings p{font-size:12px;line-height:1.8;color:var(--muted);margin:5px 0 0}.main-city-settings .field-label{display:block;margin-bottom:10px;font-size:13px}
@media(max-width:600px){.main-city-settings .grid{grid-template-columns:1fr}.main-city-settings .setting-card{padding:15px}}
</style>
