<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

/** 二次确认对话框（删除、清空等破坏性操作） */
const props = withDefaults(defineProps<{ open: boolean; title: string; message?: string; confirmText?: string; danger?: boolean }>(), {
  message: '',
  confirmText: '确认',
  danger: true,
})
const emit = defineEmits<{ (e: 'confirm'): void; (e: 'cancel'): void }>()
const dialog = ref<HTMLElement | null>(null)

function onKey(e: KeyboardEvent) {
  if (props.open && e.key === 'Escape') emit('cancel')
}
watch(
  () => props.open,
  async (v) => {
    if (v) {
      await nextTick()
      dialog.value?.focus()
    }
  },
)
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <Transition name="dialog">
      <div v-if="open" class="dlg-backdrop" @click.self="emit('cancel')">
        <div ref="dialog" class="dlg" role="alertdialog" aria-modal="true" :aria-label="title" tabindex="-1">
          <h2 class="dlg__title">{{ title }}</h2>
          <p v-if="message" class="dlg__msg">{{ message }}</p>
          <div class="dlg__actions">
            <button type="button" class="btn dlg__btn" @click="emit('cancel')">取消</button>
            <button type="button" class="btn dlg__btn" :class="danger ? 'btn--danger' : 'btn--primary'" @click="emit('confirm')">
              {{ confirmText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dlg-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: oklch(0.2 0.01 70 / 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--s-5);
}
.dlg {
  width: 100%;
  max-width: 360px;
  background: var(--bg-elevated);
  border-radius: var(--radius-card);
  padding: var(--s-5) var(--s-4) var(--s-4);
  outline: none;
}
.dlg__title {
  margin: 0 0 var(--s-2);
  font-size: var(--fs-19);
  font-weight: 600;
}
.dlg__msg {
  margin: 0 0 var(--s-5);
  color: var(--text-secondary);
  font-size: var(--fs-15);
}
.dlg__actions {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: var(--s-3);
}
.dialog-enter-active,
.dialog-leave-active {
  transition: opacity var(--dur-micro-max) var(--ease);
}
.dialog-enter-from,
.dialog-leave-to {
  opacity: 0;
}
</style>
