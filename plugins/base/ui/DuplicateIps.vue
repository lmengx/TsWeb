<script setup>
import { computed } from "vue";
import { useHost, useResource, UiCard, UiResource } from "@tsweb/client";
const host = useHost(),
  { data, loading, error, refresh } = useResource(
    (signal) => host.api("/api/base/players/allduplicateips", { signal }),
    { server: true },
  );
const groups = computed(() => data.value?.duplicateips ?? data.value?.groups ?? []);
</script>
<template>
  <UiCard title="关联账号"
    ><UiResource :loading="loading" :error="error" @retry="refresh"
      ><p v-if="data?.unmappedAccounts" class="muted">
        {{ data.unmappedAccounts }} 个账号缺少维度设备映射，仅按 IP 参与关联。
      </p>
      <div class="grid">
        <UiCard
          v-for="(group, index) in groups"
          :key="index"
          :title="'关联组 ' + (index + 1)"
          ><div class="actions">
            <span
              v-for="account in group.accounts || []"
              :key="account.username"
              class="badge"
              >{{ account.username }}</span
            >
          </div>
          <p class="muted">{{ (group.ips || []).join("，") }}</p></UiCard
        >
      </div>
      <p v-if="!groups.length" class="muted">
        未发现关联组。
      </p></UiResource
    ></UiCard
  >
</template>
