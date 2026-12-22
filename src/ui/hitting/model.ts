import { FIELD_META } from '../../core/metrics'
import type { RangeCond } from '../../core/screener'

/** Six film poses sampled from the original continuous curve. Zero hits returns to rest. */
export function strikeState(count: number, total: number) {
  const share = total > 0 ? Math.min(1, Math.max(0, count / total)) : 0
  const pose = share ? 50 * (1 - Math.sqrt(share)) : 0
  return {
    pose,
    stage: Math.round(pose / 10),
    diameter: total === 0 ? 48 : 29 + 19 * Math.sqrt(share),
    percent: total === 0 ? '等待行情' : '占全市场 ' + (share === 1 ? '100' : (share * 100).toFixed(2)) + '%',
  }
}

export const quickRanges = [
  { field: 'roe', label: '净资产收益率 ROE', values: [5, 10, 15, 20], initial: 15, step: 1 },
  { field: 'peTtm', label: '市盈率 PE', values: [10, 15, 20, 30], initial: 20, step: 1 },
  { field: 'totalMv', label: '总市值', values: [100, 200, 300, 500], initial: 300, step: 10 },
] as const
type Spec = (typeof quickRanges)[number]
export type QuickField = Spec['field']

// All values here are displayed units. ScreenerPage owns conversion to snapshot units.
export function preset(field: QuickField, value: number): RangeCond {
  if (field === 'roe') return { lo: value, hi: null }
  return { lo: field === 'totalMv' ? 50 : null, hi: value }
}

export function adjust(spec: Spec, range: RangeCond, direction: number): RangeCond {
  const key = spec.field === 'roe' ? 'lo' : 'hi'
  const start = range[key] ?? spec.initial
  const { min, max } = FIELD_META[spec.field]
  const value = Math.max(min, Math.min(max, Math.round((start + spec.step * direction) * 1e6) / 1e6))
  const result = range.lo == null && range.hi == null ? preset(spec.field, value) : { ...range, [key]: value }
  if (key === 'hi') result.hi = Math.max(result.lo ?? 0, value)
  else if (result.hi != null) result.lo = Math.min(result.hi, value)
  return result
}

export function rangeText(r: RangeCond, unit: string) {
  const format = (n: number) => String(+n.toFixed(6))
  if (r.lo != null && r.hi != null) return format(r.lo) + '–' + format(r.hi) + unit
  if (r.lo != null) return '≥ ' + format(r.lo) + unit
  if (r.hi != null) return '≤ ' + format(r.hi) + unit
  return '不限'
}
