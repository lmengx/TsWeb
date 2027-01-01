<script setup>
import RuleCommandEditor from "../../components/RuleCommandEditor.vue";
import BanDurationPicker from "../../components/BanDurationPicker.vue";
import { templates, usePlanCatalog } from "./rules.js";
const { profile, projectile } = usePlanCatalog();
const command = defineModel("command");
const duration = defineModel("duration");
defineProps({ action: String });
</script>
<template>
  <div v-if="action === '触发命令'" class="method-extra">
    <RuleCommandEditor
      v-model="command"
      :templates="profile?.commands ?? templates"
      :kind="projectile ? 'proj' : 'item'"
    />
    <small>每条命中的规则单独执行一次命令。</small>
  </div>
  <div v-else-if="action === '封禁'" class="method-extra">
    <BanDurationPicker v-model="duration" />
  </div>
</template>
