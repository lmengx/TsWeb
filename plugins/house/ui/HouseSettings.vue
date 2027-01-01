<script setup>
defineProps({
  modelValue: Object,
  busy: Boolean,
  ready: Boolean,
  dirty: Boolean,
});
const emit = defineEmits(["save", "reset"]);
const groups = [
  {
    title: "出入与交互",
    fields: [
      ["entry", "允许进入", "普通玩家可进入房屋"],
      ["tp", "允许传送", "普通玩家可使用房屋传送"],
      ["chest", "允许打开箱子", "允许访问箱子内容"],
      ["door", "允许开关门", "允许操作房屋内的门"],
      ["switch", "允许使用开关", "允许触发开关与机关"],
    ],
  },
  {
    title: "建造与环境",
    fields: [
      ["place", "允许放置", "允许放置方块与家具"],
      ["break", "允许破坏", "允许挖掘和拆除"],
      ["explosion", "允许爆炸影响", "仍需同时允许破坏或液体操作"],
      ["liquid", "允许液体操作", "允许放置或移除液体"],
      ["plant", "允许植物操作", "允许采集或操作植物"],
      ["fragile", "允许破坏易碎物", "按原房屋规则控制易碎图格"],
      ["spawn", "允许设置复活点", "按原房屋规则允许床的复活点交互"],
      ["grave", "允许挖掘墓碑", "允许采集房屋内的墓碑"],
    ],
  },
  {
    title: "通知与驱逐",
    fields: [
      ["notifyEnter", "进入通知", "有人进入或试图进入时通知屋主"],
      ["notifyBreakPlace", "违规操作通知", "拦截受保护的操作时通知屋主"],
      [
        "expelOnViolate",
        "违规自动驱逐",
        "驱离到已设驱离点，未设置时使用原规则",
      ],
    ],
  },
];
</script>
<template>
  <section class="settings-editor" aria-label="房屋参数设置">
    <header>
      <h3>保护参数</h3>
      <p>开关针对未获房屋授权的普通玩家；仅保存本次修改的参数。</p>
    </header>
    <fieldset
      v-for="group in groups"
      :key="group.title"
      :disabled="busy || !ready"
    >
      <legend>{{ group.title }}</legend>
      <div class="settings-grid">
        <label
          v-for="[key, title, hint] in group.fields"
          :key="key"
          class="setting-toggle"
          :class="{ enabled: modelValue[key] }"
        >
          <span
            ><strong>{{ title }}</strong
            ><small>{{ hint }}</small></span
          >
          <input
            v-model="modelValue[key]"
            type="checkbox"
            role="switch"
            :aria-label="title"
          />
        </label>
      </div>
    </fieldset>
    <footer>
      <span role="status">{{
        dirty ? "有未保存的修改" : "已与服务器同步"
      }}</span>
      <div>
        <button :disabled="busy || !dirty" @click="emit('reset')">
          撤销修改</button
        ><button
          class="primary"
          :disabled="busy || !dirty || !ready"
          @click="emit('save')"
        >
          {{ busy ? "保存中…" : "保存参数" }}
        </button>
      </div>
    </footer>
  </section>
</template>
<style scoped>
h3 {
  margin: 4px 0 8px;
  font-size: 16px;
}
header p {
  color: var(--muted);
  font-size: 12px;
  margin: 0 0 22px;
}
fieldset {
  border: 0;
  margin: 0 0 24px;
  padding: 0;
  min-width: 0;
}
legend {
  font-size: 13px;
  font-weight: 600;
  padding: 0 0 10px;
}
.settings-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.setting-toggle {
  display: flex;
  align-items: center;
  gap: 16px;
  justify-content: space-between;
  padding: 13px 14px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  cursor: pointer;
}
.setting-toggle strong {
  display: block;
  font-size: 13px;
  font-weight: 500;
}
.setting-toggle small {
  display: block;
  color: var(--muted);
  font-size: 11px;
  margin-top: 5px;
  line-height: 1.5;
}
.setting-toggle input {
  appearance: none;
  flex: none;
  width: 32px;
  height: 18px;
  border-radius: 10px;
  background: var(--border);
  position: relative;
  cursor: pointer;
  margin: 0;
}
.setting-toggle input:before {
  content: "";
  position: absolute;
  width: 12px;
  height: 12px;
  top: 3px;
  left: 3px;
  background: white;
  border-radius: 50%;
  transition: transform 0.15s;
}
.setting-toggle input:checked {
  background: var(--accent);
}
.setting-toggle input:checked:before {
  transform: translateX(14px);
}
.setting-toggle input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
footer {
  position: sticky;
  bottom: 12px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 13px 15px;
  background: var(--surface-solid, var(--surface));
  border: 1px solid var(--border);
  border-radius: 7px;
  box-shadow: 0 5px 24px #0002;
  font-size: 12px;
}
footer > div {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}
.primary {
  background: var(--accent);
  color: white;
  border-color: var(--accent);
}
@media (max-width: 850px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
