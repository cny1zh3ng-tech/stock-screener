<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import InfoTip from './InfoTip.vue'

export interface RangeInfo {
  formula: string
  source: string
  frequency: string
  computed?: boolean
}

/**
 * 数值条件双滑块：滑块与数值框双向同步；两端都贴边时视为「不限」
 */
const props = withDefaults(
  defineProps<{
    label: string
    unit?: string
    min: number
    max: number
    step: number
    digits: number
    modelValue: { lo: number | null; hi: number | null }
    disabled?: boolean
    disabledReason?: string
    info?: RangeInfo
  }>(),
  { unit: '', disabled: false, disabledReason: '', info: undefined },
)
const emit = defineEmits<{ (e: 'update:modelValue', v: { lo: number | null; hi: number | null }): void }>()

const active = computed(() => props.modelValue.lo !== null || props.modelValue.hi !== null)
const loVal = computed(() => props.modelValue.lo ?? props.min)
const hiVal = computed(() => props.modelValue.hi ?? props.max)

const pct = (v: number) => ((v - props.min) / (props.max - props.min || 1)) * 100
const fillStyle = computed(() => ({ left: `${pct(loVal.value)}%`, right: `${100 - pct(hiVal.value)}%` }))

const fmt = (v: number) => v.toFixed(props.digits)
const summary = computed(() => {
  const { lo, hi } = props.modelValue
  if (lo === null && hi === null) return '不限'
  if (lo !== null && hi !== null) return `${fmt(lo)} ~ ${fmt(hi)}`
  if (lo !== null) return `≥ ${fmt(lo)}`
  if (hi !== null) return `≤ ${fmt(hi)}`
  return '不限'
})

function clamp(v: number) {
  return Math.min(props.max, Math.max(props.min, v))
}
function round(v: number) {
  const p = Math.pow(10, props.digits)
  return Math.round(v * p) / p
}

/** 滑块拖到两端视为「不限」 */
function onLo(v: number) {
  let lo = clamp(round(v))
  let hi = hiVal.value
  if (lo > hi) [lo, hi] = [hi, lo]
  emit('update:modelValue', { lo: lo <= props.min ? null : lo, hi: hi >= props.max ? null : hi })
}
function onHi(v: number) {
  let hi = clamp(round(v))
  let lo = loVal.value
  if (lo > hi) [lo, hi] = [hi, lo]
  emit('update:modelValue', { lo: lo <= props.min ? null : lo, hi: hi >= props.max ? null : hi })
}
/** 手动输入的值原样保留（包括等于最小值的下限，例如「PE 0~15」表示排除亏损股） */
function typeLo(v: number) {
  let lo = clamp(round(v))
  let hi = hiVal.value
  if (lo > hi) [lo, hi] = [hi, lo]
  emit('update:modelValue', { lo, hi: props.modelValue.hi === null && hi >= props.max ? null : hi })
}
function typeHi(v: number) {
  let hi = clamp(round(v))
  let lo = loVal.value
  if (lo > hi) [lo, hi] = [hi, lo]
  emit('update:modelValue', { lo: props.modelValue.lo === null && lo <= props.min ? null : lo, hi })
}

const loText = ref(props.modelValue.lo === null ? '' : fmt(props.modelValue.lo))
const hiText = ref(props.modelValue.hi === null ? '' : fmt(props.modelValue.hi))
// 只在「已提交的值」变化时回写输入框；父组件每次渲染都会传入新的对象，若直接监听对象会把正在输入的内容冲掉
watch([() => props.modelValue.lo, () => props.modelValue.hi], ([lo, hi]) => {
  loText.value = lo === null ? '' : fmt(lo)
  hiText.value = hi === null ? '' : fmt(hi)
})

function commitLo() {
  const s = loText.value.trim()
  if (s === '') {
    emit('update:modelValue', { lo: null, hi: props.modelValue.hi })
    return
  }
  const n = Number(s)
  if (!Number.isFinite(n)) {
    loText.value = props.modelValue.lo === null ? '' : fmt(props.modelValue.lo)
    return
  }
  typeLo(n)
}
function commitHi() {
  const s = hiText.value.trim()
  if (s === '') {
    emit('update:modelValue', { lo: props.modelValue.lo, hi: null })
    return
  }
  const n = Number(s)
  if (!Number.isFinite(n)) {
    hiText.value = props.modelValue.hi === null ? '' : fmt(props.modelValue.hi)
    return
  }
  typeHi(n)
}

function clear() {
  emit('update:modelValue', { lo: null, hi: null })
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
}
</script>

<template>
  <div class="rf" :class="{ 'rf--disabled': disabled }">
    <div class="rf__head">
      <span class="rf__label">
        {{ label }}
        <small v-if="unit" class="rf__unit">{{ unit }}</small>
        <InfoTip v-if="info" :title="label" :formula="info.formula" :source="info.source" :frequency="info.frequency" :computed="info.computed" />
      </span>
      <span class="rf__summary num" :class="{ 'rf__summary--on': active }">{{ summary }}</span>
    </div>
    <div class="rf__body">
      <div class="rf__slider">
        <div class="rf__track" aria-hidden="true"></div>
        <div class="rf__fill" :style="fillStyle" aria-hidden="true"></div>
        <input
          class="rf__range"
          type="range"
          :min="min"
          :max="max"
          :step="step"
          :value="loVal"
          :disabled="disabled"
          :aria-label="`${label}下限`"
          @input="onLo(Number(($event.target as HTMLInputElement).value))"
        />
        <input
          class="rf__range"
          type="range"
          :min="min"
          :max="max"
          :step="step"
          :value="hiVal"
          :disabled="disabled"
          :aria-label="`${label}上限`"
          @input="onHi(Number(($event.target as HTMLInputElement).value))"
        />
      </div>
      <div class="rf__inputs">
        <input
          v-model="loText"
          class="input rf__input"
          type="text"
          inputmode="decimal"
          placeholder="不限"
          :disabled="disabled"
          :aria-label="`${label}下限，可直接输入`"
          @blur="commitLo"
          @keydown="onKey"
        />
        <span class="rf__sep" aria-hidden="true">—</span>
        <input
          v-model="hiText"
          class="input rf__input"
          type="text"
          inputmode="decimal"
          placeholder="不限"
          :disabled="disabled"
          :aria-label="`${label}上限，可直接输入`"
          @blur="commitHi"
          @keydown="onKey"
        />
        <button v-if="active && !disabled" type="button" class="rf__clear" aria-label="清除该条件" @click="clear">清除</button>
      </div>
    </div>
    <p v-if="disabled && disabledReason" class="rf__reason">{{ disabledReason }}</p>
  </div>
</template>

<style scoped>
.rf {
  padding: var(--s-3) 0;
  border-bottom: 1px solid var(--border-subtle);
}
.rf--disabled {
  opacity: 0.6;
}
.rf__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: var(--s-2);
}
.rf__label {
  font-weight: 500;
}
.rf__unit {
  margin-left: var(--s-1);
  font-size: var(--fs-12);
  color: var(--text-tertiary);
  font-weight: 400;
}
.rf__summary {
  font-size: var(--fs-15);
  color: var(--text-tertiary);
}
.rf__summary--on {
  color: var(--accent);
  font-weight: 600;
}
.rf__slider {
  position: relative;
  height: var(--tap-min);
  display: flex;
  align-items: center;
}
.rf__track,
.rf__fill {
  position: absolute;
  top: 50%;
  height: 4px;
  border-radius: 2px;
  transform: translateY(-50%);
  pointer-events: none;
}
.rf__track {
  left: 8px;
  right: 8px;
  background: var(--border-subtle);
}
.rf__fill {
  background: var(--accent);
}
.rf__range {
  position: absolute;
  left: 0;
  right: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  background: transparent;
  pointer-events: none;
  -webkit-appearance: none;
  appearance: none;
}
.rf__range:focus-visible {
  outline: none;
}
.rf__range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--bg-elevated);
  border: 2px solid var(--accent);
  box-shadow: 0 1px 4px oklch(0 0 0 / 0.2);
  pointer-events: auto;
  transition: transform var(--dur-micro) var(--ease);
}
.rf__range:active::-webkit-slider-thumb,
.rf__range:focus-visible::-webkit-slider-thumb {
  transform: scale(1.12);
  background: var(--accent-soft);
}
.rf__range::-moz-range-thumb {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--bg-elevated);
  border: 2px solid var(--accent);
  pointer-events: auto;
}
.rf__inputs {
  display: grid;
  grid-template-columns: 1fr auto 1fr auto;
  align-items: center;
  gap: var(--s-2);
  margin-top: var(--s-1);
}
.rf__input {
  min-height: var(--tap-min);
  text-align: center;
}
.rf__sep {
  color: var(--text-tertiary);
}
.rf__clear {
  min-height: var(--tap-min);
  padding: 0 var(--s-2);
  font-size: var(--fs-12);
  color: var(--accent);
  white-space: nowrap;
}
.rf__reason {
  margin: var(--s-1) 0 0;
  font-size: var(--fs-12);
  color: var(--warning);
}
</style>
