<script setup lang="ts">
import { ref } from 'vue'
import { FIELD_META } from '../../core/metrics'
import type { RangeCond } from '../../core/screener'
import { adjust, preset, quickRanges, rangeText, type QuickField } from './model'

const props = defineProps<{ read: (field: QuickField) => RangeCond }>()
const emit = defineEmits<{ change: [field: QuickField, range: RangeCond] }>()
const expanded = ref<QuickField | null>('roe')
function toggle(field: QuickField) {
  expanded.value = expanded.value === field ? null : field
}
function selected(field: QuickField, value: number) {
  const r = props.read(field)
  const p = preset(field, value)
  return p.lo === r.lo && p.hi === r.hi
}
function choose(field: QuickField, value: number) {
  emit('change', field, selected(field, value) ? { lo: null, hi: null } : preset(field, value))
}
function step(spec: (typeof quickRanges)[number], direction: number) {
  expanded.value = spec.field
  emit('change', spec.field, adjust(spec, props.read(spec.field), direction))
}
</script>
<template>
  <div class="quick" v-for="spec in quickRanges" :key="spec.field">
    <div class="quick-line">
      <button type="button" class="label" :aria-expanded="expanded === spec.field" @click="toggle(spec.field)">
        {{ spec.label }}
      </button>
      <div class="step">
        <button type="button" :aria-label="'减少' + spec.label" @click="step(spec, -1)">‹</button>
        <button type="button" :aria-expanded="expanded === spec.field" @click="toggle(spec.field)">
          {{ rangeText(read(spec.field), FIELD_META[spec.field].unit) }}
        </button>
        <button type="button" :aria-label="'增加' + spec.label" @click="step(spec, 1)">›</button>
      </div>
    </div>
    <div v-if="expanded === spec.field" class="choices">
      <button
        v-for="value in spec.values"
        type="button"
        :key="value"
        :aria-pressed="selected(spec.field, value)"
        @click="choose(spec.field, value)"
      >
        {{ rangeText(preset(spec.field, value), FIELD_META[spec.field].unit) }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.quick {
  border-top: 1px solid var(--border-subtle);
  padding: 8px 0;
  font-weight: 550;
  container-type: inline-size;
}
.quick-line,
.choices,
.step {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.label {
  font-size: 15px;
  text-align: left;
  min-height: 40px;
}
.step {
  background: var(--bg-sunken);
  border-radius: 10px;
  min-width: 46%;
  gap: 0;
  max-width: 58%;
}
.step button {
  min-height: 40px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.step button:first-child,
.step button:last-child {
  font-size: 24px;
  line-height: 1;
  color: var(--accent);
  min-width: 34px;
}
.choices {
  margin-top: 8px;
}
.choices button {
  background: var(--bg-sunken);
  min-height: 38px;
  flex: 1;
  border-radius: 8px;
  font-size: 13px;
}
.choices button[aria-pressed='true'] {
  background: #852c36;
  color: white;
}
@container (max-width:325px) {
  .label {
    font-size: 13px;
  }
  .step button,
  .choices button {
    font-size: 12px;
  }
  .step button:first-child,
  .step button:last-child {
    min-width: 28px;
  }
}
</style>
