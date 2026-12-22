import { describe, expect, it } from 'vitest'
import { adjust, preset, quickRanges, rangeText, strikeState } from './model'
import { FIELD_META } from '../../core/metrics'

describe('Hitting • live screening', () => {
  it('normalizes against the entire snapshot, even when the same fraction has different counts', () => {
    expect(strikeState(68, 5368).percent).toBe('占全市场 1.27%')
    expect(strikeState(68, 5368)).toEqual(strikeState(34, 2684))
    expect(strikeState(34, 34).pose).toBe(0)
    expect(strikeState(34, 34).percent).toBe('占全市场 100%')
  })
  it('remains continuous below 68 and relaxes at zero', () => {
    const states = [5368, 100, 68, 10, 1].map((n) => strikeState(n, 5368))
    for (let i = 1; i < states.length; i++) {
      expect(states[i].pose).toBeGreaterThan(states[i - 1].pose)
      expect(states[i].diameter).toBeLessThan(states[i - 1].diameter)
    }
    expect(strikeState(0, 5368).pose).toBe(0)
    expect(strikeState(0, 0).percent).toBe('等待行情')
  })
  it('uses percentage points for ROE and yuan in the snapshot for market caps', () => {
    expect(preset('roe', 15).lo! * FIELD_META.roe.scale).toBe(15)
    expect(rangeText(preset('roe', 15), '%')).toBe('≥ 15%')
    expect(preset('peTtm', 20)).toEqual({ lo: null, hi: 20 })
    const cap = preset('totalMv', 300)
    expect([cap.lo!, cap.hi!].map((n) => n * FIELD_META.totalMv.scale)).toEqual([5e9, 3e10])
  })
  it('preserves custom opposite bounds and never inverts limits when nudging', () => {
    expect(adjust(quickRanges[0], { lo: 0, hi: null }, -1).lo).toBe(0)
    expect(adjust(quickRanges[1], { lo: null, hi: 200 }, 1).hi).toBe(200)
    expect(adjust(quickRanges[2], { lo: 20, hi: 130 }, 1)).toEqual({ lo: 20, hi: 140 })
    expect(adjust(quickRanges[0], { lo: 15, hi: 15.5 }, 1)).toEqual({ lo: 15.5, hi: 15.5 })
    expect(adjust(quickRanges[1], { lo: 10, hi: 10 }, -1)).toEqual({ lo: 10, hi: 10 })
  })
})
