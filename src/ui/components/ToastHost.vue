<script setup lang="ts">
import { useToast } from '../../composables/useToast'

const { state } = useToast()
</script>

<template>
  <Teleport to="body">
    <div class="toast-host" aria-live="polite" aria-atomic="true">
      <TransitionGroup name="toast">
        <div v-for="t in state.items" :key="t.id" class="toast" :class="`toast--${t.kind}`" role="status">{{ t.text }}</div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-host {
  position: fixed;
  top: calc(var(--safe-top) + var(--s-4));
  left: 0;
  right: 0;
  z-index: 100;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s-2);
  pointer-events: none;
}
.toast {
  max-width: 86vw;
  padding: var(--s-2) var(--s-4);
  border-radius: var(--radius-chip);
  background: var(--text-primary);
  color: var(--bg-base);
  font-size: var(--fs-15);
  box-shadow: 0 4px 16px oklch(0 0 0 / 0.15);
}
.toast--error {
  background: var(--danger);
  color: var(--text-on-color);
}
.toast-enter-active,
.toast-leave-active {
  transition:
    opacity var(--dur-micro-max) var(--ease),
    transform var(--dur-micro-max) var(--ease);
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}
</style>
