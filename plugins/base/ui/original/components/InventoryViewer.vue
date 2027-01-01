<script setup>
import { ref, watch, onMounted, computed } from 'vue'
import ItemEditModal from './ItemEditModal.vue'
import { loadItemData } from '../api/itemDataApi.js'
import Loading from './Loading.vue'

const props = defineProps({
  inventory: {
    type: Array,
    default: () => []
  },
  loading: {
    type: Boolean,
    default: false
  },
  error: {
    type: String,
    default: ''
  },
  initialUsername: {
    type: String,
    default: ''
  },
  readonly: {
    type: Boolean,
    default: false
  },
  showHeader: {
    type: Boolean,
    default: true
  }
})

const emit = defineEmits(['fetch', 'editItem'])

const username = ref('lmx')

const showModal = ref(false)
const editingSlot = ref(-1)
const editingItem = ref(null)

const itemData = ref({ list: [], dict: {} })
const imageErrors = ref({})

watch(() => props.initialUsername, (newVal) => {
  if (newVal) {
    username.value = newVal
  }
}, { immediate: true })

const initItemData = async () => {
  itemData.value = await loadItemData()
}

const getItemInfo = (netID) => {
  if (!netID || netID <= 0) return null
  return itemData.value.dict[netID.toString()]
}

const getItemEnglishName = (netID) => {
  const info = getItemInfo(netID)
  return info ? info.english || '' : ''
}

const getWikiImageUrl = (netID) => {
  const englishName = getItemEnglishName(netID)
  if (!englishName) return ''
  const name = englishName.replace(/\s+/g, '_')
  return `https://terraria.wiki.gg/images/${name}.png`
}

const getItemImage = (netID) => {
  const hasError = imageErrors.value[netID]
  if (hasError) {
    const wikiUrl = getWikiImageUrl(netID)
    if (wikiUrl) return wikiUrl
  }
  return `/plugins/data-items/client/img/img/Item_${netID}.png`
}

const handleImageError = (netID) => {
  imageErrors.value = { ...imageErrors.value, [netID]: true }
}

onMounted(() => {
  initItemData()
})

const handleFetch = () => {
  emit('fetch', username.value)
}

const handleCellClick = (slotIndex) => {
  if (props.readonly) return

  const item = props.inventory[slotIndex]
  editingSlot.value = slotIndex
  editingItem.value = item
  showModal.value = true
}

const handleEditSubmit = async (data) => {
  emit('editItem', {
    ...data,
    player: username.value
  })
  showModal.value = false
}

const handleModalClose = () => {
  showModal.value = false
}

/* ── 区块定义 ──
 * 插槽映射与原实现完全一致，仅改变排布方式：
 *   装备组1(59-88) / 装备组2(290-319) / 装备组3(320-349) 各 30 格，
 *   由「3 列 x 10 行」改为「10 列 x 3 行」，与截图统一下来的 10 列网格对齐；
 *   钱币(50-53) + 弹药(54-57) 由背包右侧两列改为一行 8 格（同一批槽位）。 */
const range = (start, count) => Array.from({ length: count }, (_, i) => start + i)

const SECTIONS = [
  { key: 'bag', title: '背包', icon: 5343, slots: range(0, 50) },
  { key: 'coin', title: '钱币 / 弹药', icon: 0, slots: [...range(50, 4), ...range(54, 4)] },
  { key: 'equip1', title: '装备组1', icon: 5000, slots: range(59, 30) },
  { key: 'misc', title: '副装备', icon: 3623, slots: range(89, 10) },
  { key: 'equip2', title: '装备组2', icon: 5000, slots: range(290, 30) },
  { key: 'equip3', title: '装备组3', icon: 5000, slots: range(320, 30) },
  { key: 'piggy', title: '存储罐', icon: 3213, slots: range(99, 40) },
  { key: 'safe', title: '保险柜', icon: 346, slots: range(139, 40) },
  { key: 'forge', title: '护卫熔炉', icon: 3813, slots: range(180, 40) },
  { key: 'void', title: '虚空宝库', icon: 4131, slots: range(220, 40) }
]

const isFilled = (slot) => (props.inventory[slot]?.netID || 0) > 0

const sectionFilled = (section) =>
  section.slots.reduce((count, slot) => count + (isFilled(slot) ? 1 : 0), 0)

const totalItems = computed(() =>
  SECTIONS.reduce((count, section) => count + sectionFilled(section), 0)
)

const slotTitle = (slot) => {
  const base = '序号: ' + slot
  if (!isFilled(slot)) return base + '（空，点击编辑）'
  const item = props.inventory[slot]
  const info = getItemInfo(item.netID)
  const name = info && info.chinese ? info.chinese : 'netID ' + item.netID
  const stack = item.stack > 1 ? ' x' + item.stack : ''
  return base + '：' + name + stack + (props.readonly ? '' : '（点击编辑）')
}
</script>

<template>
  <div class="invsee-content">
    <div v-if="showHeader" class="section-header">
      <h2>背包查询</h2>
    </div>

    <div v-if="showHeader" class="invsee-input">
      <input
        v-model="username"
        type="text"
        placeholder="输入用户名"
        :disabled="loading"
        class="invsee-username-input"
      />
      <button @click="handleFetch" :disabled="loading" class="invsee-btn">
        {{ loading ? '查询中...' : '查询背包' }}
      </button>
    </div>

    <!-- 总数独立成行：调用方（玩家详情页）传 show-header=false，放在 header 里就永远看不到 -->
    <div v-if="!error && !loading && inventory.length" class="inv-summary">
      共 {{ totalItems }} 件物品
    </div>

    <div v-if="error" class="invsee-error">
      {{ error }}
    </div>

    <Loading v-else-if="loading" size="sm" text="加载中..." />

    <div v-else class="inv-columns">
      <section v-for="section in SECTIONS" :key="section.key" class="inv-block">
        <div class="block-title">
          <img
            v-if="section.icon"
            :src="getItemImage(section.icon)"
            class="title-icon"
            :alt="section.title"
          />
          <span class="block-name">{{ section.title }}</span>
          <span class="block-count">{{ sectionFilled(section) }}/{{ section.slots.length }}</span>
        </div>

        <div class="block-grid">
          <div
            v-for="slot in section.slots"
            :key="slot"
            class="slot"
            :class="{ empty: !isFilled(slot), off: readonly }"
            :title="slotTitle(slot)"
            @click="handleCellClick(slot)"
          >
            <img
              v-if="isFilled(slot)"
              :src="getItemImage(inventory[slot].netID)"
              :alt="`Item ${inventory[slot].netID}`"
              class="item-image"
              @error="handleImageError(inventory[slot].netID)"
            />
            <div v-if="inventory[slot]?.stack > 1" class="item-stack">{{ inventory[slot].stack }}</div>
            <div v-if="inventory[slot]?.favorited" class="item-favorite"></div>
            <div class="item-index">{{ slot }}</div>
          </div>
        </div>
      </section>
    </div>

    <ItemEditModal
      :show="showModal"
      :slot-index="editingSlot"
      :initial-item-id="editingItem?.netID || 0"
      :initial-stack="editingItem?.stack || 1"
      :initial-prefix="editingItem?.prefix || 0"
      :title="'编辑背包: 格子 ' + editingSlot"
      @close="handleModalClose"
      @submit="handleEditSubmit"
    />
  </div>
</template>

<style scoped>
.invsee-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow-y: auto;
  max-height: calc(100vh - 140px);
}

/* ── 顶部查询入口（沿用原样式，仅收紧间距）── */
.section-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 12px;
  padding: 0 20px;
}

.section-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.25rem;
  font-weight: 600;
}

.inv-summary {
  padding: 0 20px 8px;
  text-align: right;
  color: var(--text-muted);
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
}

.invsee-input {
  display: flex;
  gap: 10px;
  margin-bottom: 12px;
  padding: 0 20px;
}

.invsee-username-input {
  flex: 1;
  max-width: 360px;
  padding: 9px 12px;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: var(--radius-lg);
  color: var(--text-primary);
  font-size: 0.95rem;
  transition: all 0.25s ease;
}

.invsee-username-input:focus {
  outline: none;
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.1);
}

.invsee-username-input::placeholder {
  color: var(--text-muted);
}

.invsee-btn {
  padding: 9px 20px;
  background: linear-gradient(135deg, var(--accent-secondary), #16a34a);
  color: white;
  border: none;
  border-radius: var(--radius-lg);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.25s ease;
  box-shadow: var(--shadow-md);
}

.invsee-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: var(--shadow-lg);
}

.invsee-btn:disabled {
  background: var(--bg-hover);
  color: var(--text-muted);
  cursor: not-allowed;
  box-shadow: none;
}

.invsee-error {
  padding: 12px 14px;
  background: rgba(239, 68, 68, 0.15);
  color: var(--accent-error);
  border-radius: var(--radius-lg);
  border: 1px solid rgba(239, 68, 68, 0.3);
  margin: 0 20px 12px;
}

/* ── 三列流式区块 ──
 * 高度自动（flex:0 0 auto），由浏览器把区块按高度塞进 3 列：
 * 全部区块一页放完，不再逐块纵向堆叠。 */
.inv-columns {
  flex: 0 0 auto;
  column-count: 3;
  column-gap: 12px;
  padding: 0 20px 16px;
}

.inv-block {
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
  page-break-inside: avoid;
  background: var(--bg-card);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-lg);
  padding: 10px 10px 12px;
  margin: 0 0 12px;
  box-shadow: var(--shadow-md);
}

.block-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-light);
  color: var(--text-primary);
  font-weight: 600;
  font-size: 0.82rem;
}

.block-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.block-count {
  color: var(--text-muted);
  font-weight: 500;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}

.title-icon {
  width: 18px;
  height: 18px;
  image-rendering: pixelated;
  flex-shrink: 0;
}

/* 所有区块统一 10 列；格子按列宽自适应，因此三列等宽、跨区块逐列对齐 */
.block-grid {
  display: grid;
  grid-template-columns: repeat(10, minmax(0, 1fr));
  gap: 4px;
}

.slot {
  position: relative;
  aspect-ratio: 1 / 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.slot.empty {
  background: transparent;
  border-style: dashed;
}

.slot:hover {
  border-color: var(--accent-primary);
  background: var(--bg-hover);
}

.slot.off {
  cursor: default;
}

.item-image {
  width: 82%;
  height: 82%;
  object-fit: contain;
  image-rendering: pixelated;
}

.item-stack {
  position: absolute;
  bottom: 0;
  right: 2px;
  font-size: 0.62rem;
  font-weight: 700;
  color: #fff;
  text-shadow: 1px 1px 2px rgba(0, 0, 0, 0.85);
  line-height: 1.2;
}

/* 收藏标记用文字星标（项目禁止 emoji，此处不用 U+2B50） */
.item-favorite {
  position: absolute;
  top: 1px;
  left: 2px;
  font-size: 0.7rem;
  line-height: 1;
  color: #fbbf24;
}

.item-index {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  font-size: 0.6rem;
  color: #fff;
  background: rgba(0, 0, 0, 0.8);
  padding: 1px 4px;
  border-radius: 3px;
  opacity: 0;
  transition: opacity 0.15s;
  pointer-events: none;
}

.slot:hover .item-index {
  opacity: 1;
}

/* ── 响应式：窄屏减列 ── */
@media (max-width: 1240px) {
  .inv-columns {
    column-count: 2;
  }
}

@media (max-width: 767px) {
  .inv-columns {
    column-count: 1;
    padding: 0 10px 12px;
  }
  .section-header {
    padding: 0 12px;
  }
  .invsee-input {
    flex-direction: column;
    gap: 8px;
    padding: 0 12px;
  }
  .invsee-username-input {
    max-width: none;
  }
  .invsee-error {
    margin: 0 12px 12px;
  }
  .inv-block {
    padding: 8px 8px 10px;
    margin-bottom: 10px;
  }
  .block-grid {
    gap: 3px;
  }
  .item-index {
    font-size: 0.52rem;
  }
}
</style>
