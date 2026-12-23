import { describe, expect, it } from 'vitest'
import { nudge, scaleFor, group, snapValue, rangeText, strikeState } from './model'
import { RANGE_FIELDS } from '../../core/screener'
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
  it('uses percentage points and yuan without rescaling input twice', () => {
    expect(15 * FIELD_META.roe.scale).toBe(15)
    expect(rangeText({lo:15,hi:null}, '%')).toBe('≥ 15%')
    expect(300 * FIELD_META.totalMv.scale).toBe(3e10)
    expect([0,1,2].map(g=>RANGE_FIELDS.filter(f=>group(f)===g).length)).toEqual([10,7,30])
  })
  it.each(RANGE_FIELDS)('has consistent units and precision for %s',f=>{
    const scale=scaleFor(f)
    if(!scale){
      expect(nudge(f,{lo:null,hi:null},'lo',1)).toBeNull()
      expect(nudge(f,{lo:null,hi:null},'hi',-1)).toBeNull()
      expect(nudge(f,{lo:0,hi:1},'lo',1)).toBe(FIELD_META[f].unit==='元'?0.1:1)
      return
    }
    expect([10,11]).toContain(scale.count)
    expect(snapValue(scale,-1)).toBe(scale.start)
    expect(snapValue(scale,1.5)).toBe(scale.end)
    let lo=nudge(f,{lo:null,hi:null},'lo',1)
    let hi=nudge(f,{lo:null,hi:null},'hi',-1)
    expect(nudge(f,{lo:null,hi:null},'lo',-1)).toBe(scale.start)
    expect(nudge(f,{lo:null,hi:null},'hi',1)).toBe(scale.end)
    for(let j=0;j<10;j++){
      lo=nudge(f,{lo,hi},'lo',1)
      hi=nudge(f,{lo,hi},'hi',-1)
    }
    expect(lo).toBeCloseTo(scale.start+scale.gap)
    expect(hi).toBeCloseTo(scale.end-scale.gap)
  })
  it.each(RANGE_FIELDS)('moves either bound in both directions without crossing for %s', f => {
    const step = scaleFor(f)?.step ?? (FIELD_META[f].unit === '元' ? 0.1 : 1)
    const range = { lo: -1, hi: 10 }
    for (const side of ['lo', 'hi'] as const) {
      for (const direction of [-1, 1] as const) {
        const value = nudge(f, range, side, direction)
        expect(value).toBeCloseTo(range[side] + direction * step)
        expect(nudge(f, { ...range, [side]: value }, side, direction === 1 ? -1 : 1)).toBe(range[side])
      }
    }
    const equal = { lo: 0, hi: 0 }
    expect(nudge(f,equal,'lo',1)).toBe(0)
    expect(nudge(f,equal,'hi',-1)).toBe(0)
    expect(nudge(f,equal,'lo',-1)).toBe(-step)
    expect(nudge(f,equal,'hi',1)).toBe(step)
    expect(nudge(f,{lo:0,hi:0.001},'hi',-1)).toBe(0)
  })
})
