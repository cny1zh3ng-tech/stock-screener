<script setup lang="ts">
/** 骨架行：形状与真实列表行一致 */
defineProps<{ rows?: number }>()
</script>

<template>
  <div aria-busy="true" aria-live="polite">
    <p class="sr-only">正在加载…</p>
    <div v-for="i in rows ?? 6" :key="i" class="skeleton-row">
      <div class="skeleton skeleton--text"></div>
      <div class="skeleton skeleton--num"></div>
    </div>
  </div>
</template>
