<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

/** 底部抽屉：用于多选、排序、指标说明等 */
const props = withDefaults(defineProps<{ open: boolean; title?: string }>(), { title: '' })
const emit = defineEmits<{ (e: 'close'): void }>()
const sheet = ref<HTMLElement | null>(null)

function close() {
  emit('close')
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') close()
}

watch(
  () => props.open,
  async (v) => {
    if (v) {
      await nextTick()
      sheet.value?.focus()
    }
  },
)

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <Transition name="sheet">
      <div v-if="open" class="sheet-backdrop" @click.self="close">
        <div ref="sheet" class="sheet" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1">
          <div class="sheet__handle" aria-hidden="true"></div>
          <div class="sheet__head">
            <h2 class="sheet__title">{{ title }}</h2>
            <button type="button" class="sheet__close" aria-label="关闭" @click="close">完成</button>
          </div>
          <div class="sheet__body">
            <slot />
          </div>
          <div v-if="$slots.footer" class="sheet__footer">
            <slot name="footer" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: oklch(0.2 0.01 70 / 0.45);
  display: flex;
  align-items: flex-end;
  justify-content: center;
}
.sheet {
  width: 100%;
  max-width: 640px;
  max-height: 82vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-elevated);
  border-radius: 16px 16px 0 0;
  padding-bottom: var(--safe-bottom);
  outline: none;
}
.sheet__handle {
  width: 36px;
  height: 4px;
  border-radius: 2px;
  background: var(--border-strong);
  margin: var(--s-2) auto 0;
}
.sheet__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--s-2) var(--page-x) var(--s-2);
  border-bottom: 1px solid var(--border-subtle);
}
.sheet__title {
  margin: 0;
  font-size: var(--fs-19);
  font-weight: 600;
}
.sheet__close {
  min-height: var(--tap-min);
  padding: 0 var(--s-2);
  color: var(--accent);
  font-weight: 600;
}
.sheet__body {
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: var(--s-2) var(--page-x) var(--s-4);
  flex: 1;
}
.sheet__footer {
  padding: var(--s-3) var(--page-x) var(--s-3);
  border-top: 1px solid var(--border-subtle);
}
.sheet-enter-active,
.sheet-leave-active {
  transition: opacity var(--dur-page) var(--ease);
}
.sheet-enter-active .sheet,
.sheet-leave-active .sheet {
  transition: transform var(--dur-page) var(--ease);
}
.sheet-enter-from,
.sheet-leave-to {
  opacity: 0;
}
.sheet-enter-from .sheet,
.sheet-leave-to .sheet {
  transform: translateY(24px);
}
</style>
