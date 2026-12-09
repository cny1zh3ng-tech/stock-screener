<script setup lang="ts">
/** 开关：触控目标 ≥44pt，禁用时说明原因 */
const props = defineProps<{ modelValue: boolean; label: string; description?: string; disabled?: boolean; disabledReason?: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>()

function toggle() {
  if (props.disabled) return
  emit('update:modelValue', !props.modelValue)
}
</script>

<template>
  <div class="toggle-row" :class="{ 'toggle-row--disabled': disabled }">
    <div class="toggle-row__text">
      <span class="toggle-row__label">{{ label }}</span>
      <span v-if="description" class="toggle-row__desc">{{ description }}</span>
      <span v-if="disabled && disabledReason" class="toggle-row__desc toggle-row__reason">{{ disabledReason }}</span>
    </div>
    <!-- 按钮本身 44×44 的触控区域，内部是 52×32 的轨道 -->
    <button
      type="button"
      role="switch"
      class="toggle"
      :class="{ 'toggle--on': modelValue }"
      :aria-checked="modelValue ? 'true' : 'false'"
      :aria-label="label"
      :disabled="disabled"
      @click="toggle"
    >
      <span class="toggle__track"><span class="toggle__knob"></span></span>
    </button>
  </div>
</template>

<style scoped>
.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-4);
  min-height: var(--row-h);
  padding: var(--s-3) 0;
  border-bottom: 1px solid var(--border-subtle);
}
.toggle-row--disabled {
  opacity: 0.6;
}
.toggle-row__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
}
.toggle-row__label {
  font-size: var(--fs-15);
  font-weight: 500;
}
.toggle-row__desc {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.toggle-row__reason {
  color: var(--warning);
}
.toggle {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: var(--tap-min);
  height: var(--tap-min);
  flex-shrink: 0;
}
.toggle__track {
  position: relative;
  display: block;
  width: 52px;
  height: 32px;
  border-radius: var(--radius-chip);
  background: var(--border-strong);
  transition: background-color var(--dur-micro-max) var(--ease);
}
.toggle--on .toggle__track {
  background: var(--accent);
}
.toggle__knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--text-on-color);
  box-shadow: 0 1px 3px oklch(0 0 0 / 0.25);
  transition: transform var(--dur-micro-max) var(--ease);
}
.toggle--on .toggle__knob {
  transform: translateX(20px);
}
</style>
