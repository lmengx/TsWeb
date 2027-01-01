<script setup>
import WorldIcon from "./WorldIcon.vue";
import WorldBackdrop from "./WorldBackdrop.vue";
defineProps({
  village: Boolean,
  title: String,
  label: String,
  placeholder: String,
});
const query = defineModel({ type: String, default: "" });
</script>
<template>
  <header class="scene">
    <WorldBackdrop :scene="village ? 'village' : 'islands'" />
    <div>
      <h1>{{ title }}</h1>
      <div class="search">
        <WorldIcon name="search" /><input
          v-model="query"
          type="search"
          :aria-label="label"
          :placeholder="placeholder"
          @keydown.esc="query = ''"
        />
      </div>
    </div>
  </header>
</template>
<style scoped>
.scene {
  --height: clamp(136px, min(14cqw, 19vh), 182px);
  position: relative;
  overflow: hidden;
  border-radius: 17px;
  isolation: isolate;
  display: flex;
  align-items: center;
  min-height: var(--height);
  flex: none;
  padding: 18px clamp(18px, 3.2cqw, 46px);
  color: #f4f8ff;
  background: #111332;
}
.scene > div {
  width: min(100%, 380px);
}
h1 {
  font-size: clamp(24px, 2.55cqw, 35px);
  margin: 0 0 14px;
  font-weight: 700;
  line-height: 1.25;
  text-shadow: 0 2px 8px #090d2b99;
}
.search {
  position: relative;
  display: flex;
  align-items: center;
}
.search svg {
  position: absolute;
  left: 13px;
  color: #ced6ed;
  z-index: 1;
}
.search input {
  width: 100%;
  font-size: 14px;
  padding: 9px 14px 9px 40px;
  border-radius: 10px;
  border: 1px solid #dadfff47;
  color: white;
  background: #06122aaa;
  backdrop-filter: blur(10px);
  color-scheme: dark;
}
.search input::placeholder {
  color: #c6cde2;
}
.search input:focus {
  border-color: #c4caff;
}
@container world (max-width:650px) {
  .scene {
    --height: 130px;
    padding: 15px;
    align-items: flex-end;
  }
  .scene > div {
    width: 100%;
  }
  .search input {
    font-size: 14px;
    padding-block: 7px;
  }
  h1 {
    margin-bottom: 10px;
  }
}
</style>
