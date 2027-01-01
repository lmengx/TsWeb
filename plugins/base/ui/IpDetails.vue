<script setup>
import { ref } from "vue";
import { useHost } from "@tsweb/client";
const props = defineProps({ account: Object }),
  host = useHost(),
  result = ref(null),
  error = ref("");
async function related() {
  try {
    result.value = await host.api(
      "/api/base/players/duplicateips?username=" +
        encodeURIComponent(props.account.username),
    );
  } catch (err) {
    error.value = err.message;
  }
}
async function query(ip) {
  try {
    result.value = await host.api(
      "/api/base/ip-lookup?ip=" + encodeURIComponent(ip),
    );
  } catch (err) {
    error.value = err.message;
  }
}
</script>
<template>
  <details>
    <summary>已知 IP 与关联账号</summary>
    <div v-for="ip in account.knownIPs || []" :key="ip" class="toolbar">
      <span>{{ ip }}</span
      ><button @click="query(ip)">查询归属地</button>
    </div>
    <button @click="related">查询关联账号</button>
    <p v-if="error" class="error">{{ error }}</p>
    <pre v-if="result">{{ result }}</pre>
  </details>
</template>
