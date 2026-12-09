<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useMarketStore } from '../../stores/market'
import type { StockBasic } from '../../types'

/** 股票搜索：按代码或名称模糊匹配（300ms 防抖），结果高亮匹配片段 */
const props = withDefaults(defineProps<{ placeholder?: string; autoFocus?: boolean; limit?: number }>(), {
  placeholder: '输入代码或名称',
  autoFocus: false,
  limit: 30,
})
const emit = defineEmits<{ (e: 'select', code: string, stock: StockBasic): void }>()

const market = useMarketStore()
const keyword = ref('')
const debounced = ref('')
let timer: ReturnType<typeof setTimeout> | null = null

watch(keyword, (v) => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => (debounced.value = v.trim()), 300)
})

interface Hit {
  code: string
  parts: Array<{ text: string; hit: boolean }>
}

const results = computed<Hit[]>(() => {
  const snap = market.snapshot
  const k = debounced.value.toLowerCase()
  if (!snap || !k) return []
  const out: Hit[] = []
  for (let i = 0; i < snap.n && out.length < props.limit; i++) {
    const code = snap.codes[i]
    const name = snap.names[i]
    const ci = code.indexOf(k)
    const ni = name.toLowerCase().indexOf(k)
    if (ci < 0 && ni < 0) continue
    const parts: Hit['parts'] = []
    if (ni >= 0) {
      parts.push({ text: name.slice(0, ni), hit: false }, { text: name.slice(ni, ni + k.length), hit: true }, { text: name.slice(ni + k.length), hit: false })
    } else {
      parts.push({ text: name, hit: false })
    }
    out.push({ code, parts })
  }
  return out
})

function choose(h: Hit) {
  const stock = market.stockOf(h.code)
  if (stock) emit('select', h.code, stock)
  keyword.value = ''
  debounced.value = ''
}
</script>

<template>
  <div class="ss">
    <input v-model="keyword" class="input" type="search" :placeholder="placeholder" aria-label="搜索股票" :autofocus="autoFocus" />
    <ul v-if="results.length" class="ss__list" role="listbox" aria-label="搜索结果">
      <li v-for="h in results" :key="h.code">
        <button type="button" class="ss__item" role="option" :aria-selected="false" @click="choose(h)">
          <span class="ss__name">
            <template v-for="(p, i) in h.parts" :key="i">
              <mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template>
            </template>
          </span>
          <span class="num ss__code">{{ h.code }}</span>
        </button>
      </li>
    </ul>
    <p v-else-if="debounced" class="ss__empty">未找到“{{ debounced }}”，请检查代码或名称后重试。</p>
  </div>
</template>

<style scoped>
.ss__list {
  list-style: none;
  margin: var(--s-2) 0 0;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-button);
  background: var(--bg-surface);
  max-height: 320px;
  overflow-y: auto;
}
.ss__item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  min-height: var(--tap-min);
  padding: 0 var(--s-3);
  border-bottom: 1px solid var(--border-subtle);
  text-align: left;
}
.ss__item:last-child {
  border-bottom: 0;
}
.ss__name mark {
  background: var(--accent-soft);
  color: inherit;
  border-radius: 3px;
  padding: 0 1px;
}
.ss__code {
  color: var(--text-tertiary);
  font-size: var(--fs-12);
}
.ss__empty {
  margin: var(--s-2) 0 0;
  font-size: var(--fs-12);
  color: var(--text-tertiary);
}
</style>
