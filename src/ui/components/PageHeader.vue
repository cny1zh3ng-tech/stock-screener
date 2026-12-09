<script setup lang="ts">
import { useRouter } from 'vue-router'

/** 二级页面顶部：返回 + 标题 + 右侧操作 */
defineProps<{ title: string; backTo?: string }>()
const router = useRouter()

function back() {
  if (window.history.length > 1) router.back()
  else router.replace('/')
}
</script>

<template>
  <header class="ph">
    <button type="button" class="ph__back" aria-label="返回" @click="back">‹</button>
    <h1 class="ph__title">{{ title }}</h1>
    <div class="ph__right">
      <slot />
    </div>
  </header>
</template>

<style scoped>
.ph {
  position: sticky;
  top: 0;
  z-index: 10;
  display: grid;
  grid-template-columns: var(--tap-min) 1fr auto;
  align-items: center;
  height: calc(var(--tap-min) + var(--safe-top));
  padding-top: var(--safe-top);
  margin: 0 calc(var(--page-x) * -1) var(--s-4);
  padding-left: var(--s-1);
  padding-right: var(--s-1);
  background: var(--bg-base);
  border-bottom: 1px solid var(--border-subtle);
}
.ph__back {
  width: var(--tap-min);
  height: var(--tap-min);
  font-size: var(--fs-38);
  line-height: 1;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  padding-bottom: 4px;
}
.ph__title {
  margin: 0;
  font-size: var(--fs-19);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ph__right {
  display: flex;
  align-items: center;
  gap: var(--s-2);
}
.ph__right :deep(button) {
  min-height: var(--tap-min);
  min-width: var(--tap-min);
  color: var(--accent);
  font-weight: 600;
  font-size: var(--fs-15);
}
</style>
