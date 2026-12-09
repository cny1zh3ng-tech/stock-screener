import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_SCREEN_OPTIONS, cloneConditions, countActiveConditions, emptyConditions, explainConditions, runFilter, sortRows, type ScreenConditions, type SortField } from '../core/screener'
import { useMarketStore } from './market'
import { useSettingsStore } from './settings'

export const TEMPLATE_LIMIT = 50

/** 当前筛选条件、排序与结果 */
export const useScreenStore = defineStore('screen', () => {
  const conditions = ref<ScreenConditions>(emptyConditions())
  const sortField = ref<SortField>('totalMv')
  const sortDesc = ref(true)
  /** 是否覆盖默认排除开关（null = 跟随设置） */
  const excludeSuspended = ref<boolean | null>(null)
  const excludeNew = ref<boolean | null>(null)
  const lastAppliedAt = ref<number | null>(null)

  const activeCount = computed(() => countActiveConditions(conditions.value))

  const options = computed(() => {
    const s = useSettingsStore().settings
    return {
      ...DEFAULT_SCREEN_OPTIONS,
      excludeSuspended: excludeSuspended.value ?? s.excludeSuspended,
      excludeNew: excludeNew.value ?? s.excludeNew,
    }
  })

  const filterResult = computed(() => {
    const snap = useMarketStore().snapshot
    if (!snap) return null
    const t0 = performance.now()
    const r = runFilter(snap, conditions.value, options.value)
    const rows = sortRows(snap, r.rows, sortField.value, sortDesc.value)
    logPerf('filter', performance.now() - t0)
    return { ...r, rows }
  })

  /** 结果为空时，逐个数值条件说明为什么被排除（见 explainConditions） */
  const breakdown = computed(() => {
    const snap = useMarketStore().snapshot
    const fr = filterResult.value
    if (!snap || !fr || fr.rows.length > 0) return []
    return explainConditions(snap, conditions.value, options.value)
  })

  function reset() {
    conditions.value = emptyConditions()
    sortField.value = 'totalMv'
    sortDesc.value = true
  }

  function applyTemplate(t: { conditionsJson: string; sortField: string; sortDesc: boolean; excludeSuspended: boolean; excludeNew: boolean }) {
    try {
      const parsed = JSON.parse(t.conditionsJson) as Partial<ScreenConditions>
      conditions.value = { ...emptyConditions(), ...parsed, ranges: parsed.ranges ?? {} }
    } catch {
      conditions.value = emptyConditions()
    }
    sortField.value = (t.sortField as SortField) || 'totalMv'
    sortDesc.value = !!t.sortDesc
    excludeSuspended.value = t.excludeSuspended
    excludeNew.value = t.excludeNew
  }

  function toTemplatePayload() {
    return {
      conditionsJson: JSON.stringify(cloneConditions(conditions.value)),
      sortField: sortField.value,
      sortDesc: sortDesc.value,
      excludeSuspended: options.value.excludeSuspended,
      excludeNew: options.value.excludeNew,
    }
  }

  return { conditions, sortField, sortDesc, excludeSuspended, excludeNew, lastAppliedAt, activeCount, options, filterResult, breakdown, reset, applyTemplate, toTemplatePayload }
})

function logPerf(metric: string, ms: number) {
  if (ms > 20) {
    import('../data/db').then((m) => m.logPerf(metric, ms)).catch(() => undefined)
  }
}
