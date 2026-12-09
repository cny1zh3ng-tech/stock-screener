<script setup lang="ts">
/** 空状态：说明原因 + 下一步动作 */
defineProps<{ title: string; description?: string; actionText?: string }>()
const emit = defineEmits<{ (e: 'action'): void }>()
</script>

<template>
  <div class="empty">
    <h3 class="empty__title">{{ title }}</h3>
    <p v-if="description" class="empty__desc">{{ description }}</p>
    <button v-if="actionText" type="button" class="btn btn--primary" @click="emit('action')">{{ actionText }}</button>
    <slot />
  </div>
</template>
