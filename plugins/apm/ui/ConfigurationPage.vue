<script setup>
import { ref } from "vue";
import Configuration from "../../config-anything/ui/Configuration.vue";
import DocumentReader from "./DocumentReader.vue";
import Icon from "../../config-anything/ui/components/Icon.vue";
defineProps({ binding: { type: Object, required: true } });
const show = ref(false);
</script>
<template>
  <div class="apm-split" :class="{ open: show }" @keydown.esc="show = false">
    <div class="apm-edit">
      <div class="cad apm-doc-toggle">
        <button class="cad-btn" :aria-expanded="show" @click="show = !show">
          <Icon name="file" />{{ show ? "收起文档" : "查看文档" }}
        </button>
      </div>
      <Configuration :binding="binding" />
    </div>
    <div v-if="show" class="cad apm-drawer">
      <header>
        <strong>插件文档</strong
        ><button
          class="cad-icon-btn"
          aria-label="关闭文档"
          @click="show = false"
        >
          <Icon name="close" />
        </button>
      </header>
      <DocumentReader
        :src="'/api/apm/pages/' + encodeURIComponent(binding.id) + '/docs'"
      />
    </div>
  </div>
</template>
