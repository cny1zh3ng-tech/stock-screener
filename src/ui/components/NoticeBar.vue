<script setup lang="ts">
/** 提示条：错误 / 信息 / 警告，文案具体并带下一步操作 */
withDefaults(defineProps<{ kind?: 'error' | 'info' | 'warning'; text: string; actionText?: string }>(), {
  kind: 'info',
  actionText: '',
})
const emit = defineEmits<{ (e: 'action'): void }>()
</script>

<template>
  <div class="notice" :class="`notice--${kind}`" role="status">
    <span class="notice__text">{{ text }}</span>
    <button v-if="actionText" type="button" class="notice__action" @click="emit('action')">{{ actionText }}</button>
  </div>
</template>
