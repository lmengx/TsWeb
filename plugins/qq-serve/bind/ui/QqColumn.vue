<script setup>
import { computed } from "vue";
import { useHost, useResource } from "@tsweb/client";
const props = defineProps({ account: Object }),
  host = useHost(),
  username = computed(() => props.account.Username || props.account.username);
const { data } = useResource((signal) =>
  host.api("/api/qq-bind/lookup", {
    method: "POST",
    json: { names: [username.value] },
    signal,
  }),
);
</script>
<template>
  <span>{{ data?.nickname?.[username] || data?.qq?.[username] || (data?.official?.[username] ? "官方机器人身份" : "—") }}</span>
</template>
<style scoped>
span {
  font-variant-numeric: tabular-nums;
}
</style>
