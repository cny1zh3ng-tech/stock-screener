<script setup lang="ts">
/** 分段控件 */
defineProps<{ options: Array<{ value: string; label: string }>; modelValue: string; ariaLabel?: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>()
</script>

<template>
  <div class="segmented" role="radiogroup" :aria-label="ariaLabel">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      role="radio"
      class="segmented__item"
      :class="{ 'segmented__item--active': o.value === modelValue }"
      :aria-checked="o.value === modelValue ? 'true' : 'false'"
      @click="emit('update:modelValue', o.value)"
    >
      {{ o.label }}
    </button>
  </div>
</template>
