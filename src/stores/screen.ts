import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { RANGE_FIELDS, isRangeActive, type RangeField, DEFAULT_SCREEN_OPTIONS, cloneConditions, countActiveConditions, emptyConditions, explainConditions, runFilter, sortRows, type ScreenConditions, type SortField } from '../core/screener'
import { useMarketStore } from './market'
import { useSettingsStore } from './settings'

export const TEMPLATE_LIMIT = 50

const preferenceKey = 'hitting.conditions.v6'
function previousConditions() {
  const c=emptyConditions()
  try {
    const saved=JSON.parse(localStorage.getItem(preferenceKey) || 'null') as ScreenConditions | null
    if (!saved) return c
    for (const f of RANGE_FIELDS) {
      const r=saved.ranges?.[f]
      if (r && [r.lo,r.hi].every(v=>v===null||Number.isFinite(v)) && (r.hi===null||r.lo===null||r.lo<=r.hi)) c.ranges[f]=r
    }
    if (saved.st==='st'||saved.st==='non_st') c.st=saved.st
    for (const key of ['sw','em','concepts','regions','tags'] as const) {
      if (Array.isArray(saved[key])) c[key]=saved[key].filter(v=>typeof v==='string')
    }
  } catch { /* No persistent storage in this environment. */ }
  return c
}

/** 当前筛选条件、排序与结果 */
export const useScreenStore = defineStore('screen', () => {
  const conditions = ref<ScreenConditions>(previousConditions())
  watch(conditions, c=>{
    try { localStorage.setItem(preferenceKey,JSON.stringify(c)) } catch { /* in-memory only */ }
  },{deep:true})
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

  const coverage = computed(() => {
    const snap = useMarketStore().snapshot
    const counts = {} as Record<RangeField, number>
    for (const f of RANGE_FIELDS) {
      counts[f] = 0
      if (snap) for (const n of snap.columns[f]) if (Number.isFinite(n)) counts[f]++
    }
    return counts
  })
  const blocked = computed(() => RANGE_FIELDS.filter(f => isRangeActive(conditions.value.ranges[f]) && !coverage.value[f]))
  const filterResult = computed(() => {
    const snap = useMarketStore().snapshot
    if (!snap || blocked.value.length) return null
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

  return { coverage, blocked, conditions, sortField, sortDesc, excludeSuspended, excludeNew, lastAppliedAt, activeCount, options, filterResult, breakdown, reset, applyTemplate, toTemplatePayload }
})

function logPerf(metric: string, ms: number) {
  if (ms > 20) {
    import('../data/db').then((m) => m.logPerf(metric, ms)).catch(() => undefined)
  }
}
