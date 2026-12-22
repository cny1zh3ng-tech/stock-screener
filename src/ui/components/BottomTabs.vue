<script setup lang="ts">
import { useRoute } from 'vue-router'

const route = useRoute()
const tabs = [
  { to: '/', label: '主页', icon: 'M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z' },
  {
    to: '/screen',
    label: '筛选',
    icon: 'M4 6h16M7 12h10M10 18h4M7 4v4M17 10v4M12 16v4',
  },
  { to: '/portfolio', label: '持仓', icon: 'M4 7h16v13H4zM8 7V4h8v3M4 12h16' },
  {
    to: '/settings',
    label: '设置',
    icon: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1',
  },
]
</script>

<template>
  <nav class="tabs" :class="{ 'tabs--screen': route.path === '/screen' }" aria-label="主导航">
    <RouterLink
      v-for="t in tabs"
      :key="t.to"
      :to="t.to"
      class="tabs__item"
      :class="{ 'tabs__item--active': route.path === t.to }"
      :aria-current="route.path === t.to ? 'page' : undefined"
    >
      <svg class="tabs__icon" viewBox="0 0 24 24" aria-hidden="true">
        <path :d="t.icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span>{{ t.label }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.tabs {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 30;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  background: var(--bg-surface);
  border-top: 1px solid var(--border-subtle);
  padding-bottom: var(--safe-bottom);
  max-width: 640px;
  margin: 0 auto;
}
.tabs--screen {--accent:#852c36;max-width:462px}
@media (prefers-color-scheme:dark) {.tabs--screen {--accent:#f19e9f}}
.tabs__item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 56px;
  color: var(--text-tertiary);
  font-size: var(--fs-12);
  text-decoration: none;
  transition: color var(--dur-micro) var(--ease);
}
.tabs__item--active {
  color: var(--accent);
}
.tabs__icon {
  width: 24px;
  height: 24px;
}
</style>
