<script setup>
import { computed } from "vue";
import { useHost } from "@tsweb/client";
import SidebarSettings from "../ui/SidebarSettings.vue";
import { builtinPages } from "../core/builtin-pages.js";
import { collectSidebar } from "../core/sidebar.js";
const { registry, state } = useHost();
const pages = computed(() =>
  [...builtinPages, ...registry.pages].filter(
    (page) => !state.disposing.includes(page.owner),
  ),
);
const entries = computed(() =>
  collectSidebar(
    pages.value,
    (registry.sidebar || []).filter(
      (entry) => !state.disposing.includes(entry.owner),
    ),
  ),
);
</script>
<template>
  <SidebarSettings
    v-if="state.user?.usergroup === 'superadmin'"
    embedded
    :entries="entries"
    :pages="pages"
  />
  <p v-else>当前账户没有管理权限。</p>
</template>
