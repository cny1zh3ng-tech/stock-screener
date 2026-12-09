<script setup lang="ts">
import { computed } from 'vue'
import { formatMarketCap, formatMoney, formatPct, formatPrice, formatSignedMoney, formatSignedPct } from '../../core/money'

/** 统一的数字展示：缺失值显示 —，涨跌按红绿着色 */
const props = withDefaults(
  defineProps<{
    value: number | null | undefined
    kind: 'price' | 'money' | 'signedMoney' | 'pct' | 'signedPct' | 'mv' | 'plain'
    digits?: number
    sign?: 'auto' | 'none'
  }>(),
  { digits: undefined, sign: 'auto' },
)

const text = computed(() => {
  const v = props.value
  switch (props.kind) {
    case 'price':
      return formatPrice(v, props.digits ?? 2)
    case 'money':
      return formatMoney(v)
    case 'signedMoney':
      return formatSignedMoney(v)
    case 'pct':
      return formatPct(v, props.digits ?? 2)
    case 'signedPct':
      return formatSignedPct(v, props.digits ?? 2)
    case 'mv':
      return formatMarketCap(v)
    default:
      return v === null || v === undefined ? '—' : v.toFixed(props.digits ?? 2)
  }
})

const cls = computed(() => {
  if (props.sign === 'none' || props.value === null || props.value === undefined || !Number.isFinite(props.value)) return ''
  if (props.value > 0) return 'up'
  if (props.value < 0) return 'down'
  return 'flat'
})
</script>

<template>
  <span class="num" :class="cls">{{ text }}</span>
</template>
