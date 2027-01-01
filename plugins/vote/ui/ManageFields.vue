<script setup>
import Icon from "./ManageIcon.vue";
defineProps({ model: Object, create: Boolean, locked: Boolean, busy: Boolean });
const rule = () => ({
  field: "playtime_hours",
  op: ">=",
  threshold: 50,
  weight: 0.5,
});
</script>

<template>
  <div class="vote-fields">
    <fieldset :disabled="busy" class="form-section">
      <div class="section-heading">
        <span class="section-no">01</span>
        <div>
          <h3>投票主题</h3>
        </div>
      </div>
      <label class="field"
        ><span
          >投票标题 <b>*</b><small>{{ model.title.length }}/60</small></span
        ><input
          v-model="model.title"
          maxlength="60"
          required
          aria-label="投票标题"
          placeholder="例如：下一次冒险，去哪个世界？"
      /></label>
      <label class="field"
        ><span>说明 <em>选填</em></span
        ><textarea
          v-model="model.description"
          maxlength="300"
          rows="3"
          aria-label="投票说明"
          placeholder="告诉玩家本轮投票的背景和规则。"
        ></textarea>
      </label>
      <label class="field"
        ><span>截止时间 <em>选填</em></span
        ><input
          v-model="model.endAt"
          type="datetime-local"
          aria-label="截止时间"
        /><small
          >按本地时间设置；留空长期开放。手动结束后不能重新开放。</small
        ></label
      >
    </fieldset>
    <fieldset v-if="create" :disabled="busy" class="form-section">
      <div class="section-heading">
        <span class="section-no">02</span>
        <div>
          <h3>初始选项</h3>
        </div>
      </div>
      <div v-for="(_, i) in model.options" :key="i" class="option-input">
        <span>{{ String(i + 1).padStart(2, "0") }}</span
        ><input
          v-model="model.options[i]"
          maxlength="50"
          :aria-label="'选项 ' + (i + 1)"
          :placeholder="'选项 ' + (i + 1)"
        /><button
          type="button"
          class="icon-button"
          :aria-label="'删除选项 ' + (i + 1)"
          :disabled="model.options.length <= 1"
          @click="model.options.splice(i, 1)"
        >
          <Icon name="close" :size="15" />
        </button>
      </div>
      <button
        type="button"
        class="add-rule"
        :disabled="model.options.length >= 100"
        @click="model.options.push('')"
      >
        <Icon name="plus" :size="15" /> 添加选项
      </button>
    </fieldset>
    <fieldset class="form-section" :disabled="locked || busy">
      <div class="section-heading">
        <span class="section-no">{{ create ? "03" : "02" }}</span>
        <div>
          <h3>参与规则</h3>
          <p>规则调整只影响新票，已投出的票保留原分值。</p>
        </div>
      </div>
      <div class="field-grid">
        <label class="field"
          ><span>每人最多选择</span>
          <div class="unit-input">
            <input
              v-model.number="model.maxVotesPerUser"
              type="number"
              min="1"
              max="100"
              required
              aria-label="最多可选数量"
            /><span>项</span>
          </div></label
        ><label class="field"
          ><span>每票基础分值</span>
          <div class="unit-input">
            <input
              v-model.number="model.baseWeight"
              type="number"
              min="0.01"
              max="1000000"
              step="0.01"
              required
              aria-label="基础分值"
            /><span>分</span>
          </div></label
        >
      </div>
      <label class="toggle-row"
        ><span
          ><strong>允许玩家提出新选项</strong
          ><small>提案直接加入投票，玩家可选择匿名。</small></span
        ><input
          v-model="model.allowProposals"
          type="checkbox"
          aria-label="允许玩家提案" /><i></i
      ></label>
      <label v-if="model.allowProposals" class="field quota"
        ><span>每人最多提案</span>
        <div class="unit-input">
          <input
            v-model.number="model.maxProposalsPerUser"
            type="number"
            min="1"
            max="100"
            required
            aria-label="提案额度"
          /><span>个</span>
        </div></label
      >
      <label class="toggle-row"
        ><span
          ><strong>允许未绑定的 QQ 玩家参与</strong
          ><small>仅适用于 QQ 机器人渠道，使用基础分值。</small></span
        ><input
          v-model="model.allowUnbound"
          type="checkbox"
          aria-label="允许未绑定玩家" /><i></i
      ></label>
      <section class="playtime-weights" aria-label="游玩时长加权">
        <header class="playtime-heading">
          <div>
            <h4>游玩时长加权</h4>
            <p>达到门槛即加分，多条满足时累加。</p>
          </div>
          <span>{{ model.weightRules.length }} / 30</span>
        </header>
        <div
          v-if="model.weightRules.length"
          class="playtime-columns"
          aria-hidden="true"
        >
          <span></span><span>累计游玩时长</span><span></span
          ><span>每票额外加分</span><span></span>
        </div>
        <div v-for="(r, i) in model.weightRules" :key="i" class="playtime-rule">
          <span class="playtime-index">{{
            String(i + 1).padStart(2, "0")
          }}</span>
          <label class="playtime-control"
            ><span class="playtime-prefix">达到</span
            ><input
              v-model.number="r.threshold"
              type="number"
              min="0"
              max="100000000"
              step="any"
              required
              :aria-label="'规则 ' + (i + 1) + ' 时长'"
            /><span>小时</span></label
          >
          <Icon class="playtime-arrow" name="arrow" :size="16" />
          <label class="playtime-control playtime-bonus"
            ><span class="playtime-prefix">+</span
            ><input
              v-model.number="r.weight"
              type="number"
              min="0"
              max="1000000"
              step="0.01"
              required
              :aria-label="'规则 ' + (i + 1) + ' 附加分值'"
            /><span>分 / 票</span></label
          >
          <button
            type="button"
            class="playtime-remove"
            :aria-label="'删除规则 ' + (i + 1)"
            @click="model.weightRules.splice(i, 1)"
          >
            <Icon name="trash" :size="16" />
          </button>
        </div>
        <p v-if="!model.weightRules.length" class="playtime-empty">
          尚未设置加权，每票仅计基础分值。
        </p>
        <button
          type="button"
          class="playtime-add"
          :disabled="model.weightRules.length >= 30"
          @click="model.weightRules.push(rule())"
        >
          <Icon name="plus" :size="15" />添加加权规则
        </button>
      </section>
    </fieldset>
  </div>
</template>

<style scoped src="./manage-fields.css"></style>

<style src="./weight-rules.css"></style>
