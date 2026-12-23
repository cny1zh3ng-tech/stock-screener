<script setup lang="ts">
import RangeFilter from '../components/RangeFilter.vue'
import type { RangeCond, RangeField } from '../../core/screener'
defineProps<{
  fields:RangeField[]; pinned:RangeField[]; read:(f:RangeField)=>RangeCond
  coverage:Record<RangeField,number>; total:number; reason:(f:RangeField)=>string; quick?:boolean
}>()
const emit=defineEmits<{change:[field:RangeField,v:RangeCond];pin:[field:RangeField];finance:[]}>()
</script>
<template>
  <RangeFilter v-for="(field,i) in fields" :key="field" :field="field" :favorite="pinned.includes(field)"
    :open="!!quick && i===0" :cover="coverage[field]" :total="total" :disabled-reason="reason(field)"
    :model-value="read(field)" @pin="emit('pin',field)" @change="(f,v)=>emit('change',f,v)" @finance="emit('finance')"/>
</template>
