<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Sheet from './Sheet.vue'

/**
 * 分类多选：底部抽屉 + 搜索 + 全选/清空；同一维度内多选为“或”
 */
const props = withDefaults(
  defineProps<{
    label: string
    options: string[]
    counts?: Record<string, number>
    modelValue: string[]
    disabled?: boolean
    disabledReason?: string
  }>(),
  { counts: () => ({}), disabled: false, disabledReason: '' },
)
const emit = defineEmits<{ (e: 'update:modelValue', v: string[]): void }>()

const open = ref(false)
const keyword = ref('')
const draft = ref<string[]>([])

watch(open, (v) => {
  if (v) {
    draft.value = [...props.modelValue]
    keyword.value = ''
  }
})

const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase()
  if (!k) return props.options
  return props.options.filter((o) => o.toLowerCase().includes(k))
})

const summary = computed(() => {
  if (!props.modelValue.length) return '不限'
  if (props.modelValue.length === 1) return props.modelValue[0]
  return `已选 ${props.modelValue.length} 项`
})

function toggle(name: string) {
  const i = draft.value.indexOf(name)
  if (i >= 0) draft.value.splice(i, 1)
  else draft.value.push(name)
}
function selectAll() {
  draft.value = [...filtered.value]
}
function clearAll() {
  draft.value = []
}
function confirm() {
  emit('update:modelValue', [...draft.value])
  open.value = false
}
function removeOne(name: string) {
  emit(
    'update:modelValue',
    props.modelValue.filter((x) => x !== name),
  )
}
</script>

<template>
  <div class="msf" :class="{ 'msf--disabled': disabled }">
    <button type="button" class="msf__row" :disabled="disabled" :aria-label="`${label}：${summary}，点击选择`" @click="open = true">
      <span class="msf__label">{{ label }}</span>
      <span class="msf__value" :class="{ 'msf__value--on': modelValue.length }">{{ summary }}</span>
      <span class="msf__chevron" aria-hidden="true">›</span>
    </button>
    <div v-if="modelValue.length" class="chip-row msf__chips">
      <button v-for="m in modelValue" :key="m" type="button" class="chip chip--active" :aria-label="`移除 ${m}`" @click="removeOne(m)">
        {{ m }} <span aria-hidden="true">×</span>
      </button>
    </div>
    <p v-if="disabled && disabledReason" class="msf__reason">{{ disabledReason }}</p>
    <Sheet :open="open && !disabled" :title="label" @close="open = false">
      <input v-model="keyword" class="input" type="search" placeholder="搜索名称" aria-label="搜索选项" />
      <div class="msf__tools">
        <button type="button" class="msf__tool" @click="selectAll">全选当前结果</button>
        <button type="button" class="msf__tool" @click="clearAll">清空</button>
        <span class="msf__count num">{{ draft.length }} / {{ options.length }}</span>
      </div>
      <ul class="msf__list" role="group" :aria-label="label">
        <li v-for="o in filtered" :key="o">
          <label class="msf__opt">
            <input type="checkbox" :checked="draft.includes(o)" @change="toggle(o)" />
            <span class="msf__opt-name">{{ o }}</span>
            <span v-if="counts[o] !== undefined" class="msf__opt-count num">{{ counts[o] }}</span>
          </label>
        </li>
      </ul>
      <p v-if="!filtered.length" class="msf__empty">没有匹配“{{ keyword }}”的选项</p>
      <template #footer>
        <button type="button" class="btn btn--primary btn--block" @click="confirm">确定选择</button>
      </template>
    </Sheet>
  </div>
</template>

<style scoped>
.msf {
  border-bottom: 1px solid var(--border-subtle);
}
.msf--disabled {
  opacity: 0.6;
}
.msf__row {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: var(--row-h);
  gap: var(--s-2);
  text-align: left;
}
.msf__label {
  font-weight: 500;
  flex: 1;
}
.msf__value {
  color: var(--text-tertiary);
}
.msf__value--on {
  color: var(--accent);
  font-weight: 600;
}
.msf__chevron {
  color: var(--text-tertiary);
  font-size: var(--fs-24);
  line-height: 1;
  transform: rotate(90deg);
  display: inline-block;
}
.msf__chips {
  padding-bottom: var(--s-3);
}
.msf__reason {
  margin: 0 0 var(--s-2);
  font-size: var(--fs-12);
  color: var(--warning);
}
.msf__tools {
  display: flex;
  align-items: center;
  gap: var(--s-4);
  margin: var(--s-2) 0;
}
.msf__tool {
  min-height: var(--tap-min);
  color: var(--accent);
  font-weight: 600;
}
.msf__count {
  margin-left: auto;
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.msf__list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.msf__opt {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  min-height: var(--tap-min);
  border-bottom: 1px solid var(--border-subtle);
  cursor: pointer;
}
.msf__opt input {
  width: 22px;
  height: 22px;
  accent-color: var(--accent);
  flex-shrink: 0;
}
.msf__opt-name {
  flex: 1;
}
.msf__opt-count {
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
.msf__empty {
  text-align: center;
  color: var(--text-tertiary);
  padding: var(--s-4) 0;
}
</style>
