<script setup lang="ts">
import { RANGE_FIELDS, type RangeField } from '../../core/screener'
import Sheet from './Sheet.vue'
import SegmentedControl from './SegmentedControl.vue'
import { useScreenStore } from '../../stores/screen'
import { SORT_OPTIONS } from '../../core/metrics'
import type { SortField } from '../../core/screener'

/** 排序抽屉：选择字段 + 方向 */
const open = defineModel<boolean>('open', { default: false })
const screen = useScreenStore()
const emit = defineEmits<{ (e: 'close'): void }>()

function missing(f:SortField) {return RANGE_FIELDS.includes(f as RangeField) && !screen.coverage[f as RangeField]}
function pick(f: string) {
  screen.sortField = f as SortField
  open.value = false
  emit('close')
}
</script>

<template>
  <Sheet :open="open" title="结果排序" @close="open = false; emit('close')">
    <SegmentedControl
      :options="[
        { value: 'desc', label: '从高到低' },
        { value: 'asc', label: '从低到高' },
      ]"
      :model-value="screen.sortDesc ? 'desc' : 'asc'"
      aria-label="排序方向"
      @update:model-value="screen.sortDesc = $event === 'desc'"
    />
    <ul class="sort-list">
      <li v-for="s in SORT_OPTIONS" :key="s.field">
        <button type="button" class="row" :disabled="missing(s.field)" :class="{ 'sort-on': screen.sortField === s.field }" @click="pick(s.field)">
          <span class="row__main">
            <span class="row__title">{{ s.label }}{{ missing(s.field) ? ' · 暂无数据' : '' }}</span>
          </span>
          <span v-if="screen.sortField === s.field" class="num sort-check" aria-hidden="true">✓</span>
        </button>
      </li>
    </ul>
  </Sheet>
</template>

<style scoped>
.sort-list {
  list-style: none;
  margin: var(--s-3) 0 0;
  padding: 0;
}
.sort-on .row__title {
  color: var(--accent);
  font-weight: 600;
}
.sort-check {
  color: var(--accent);
}
</style>
