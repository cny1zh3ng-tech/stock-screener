import type { RangeCond, RangeField } from '../../core/screener'
import { FIELD_META } from '../../core/metrics'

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

export type End = 'lo'|'hi'
export type Scale = {start:number; gap:number; count:number; end:number; step:number}
// The stop count includes both endpoints. The tenth-steps are not extra drag stops.
const stops:Partial<Record<RangeField,[number,number,number?]>>={
  roe:[5,5],payout:[10,10],changePct:[-10,2,11],turnover:[1,1],chg60d:[-50,10,11],
  debtRatio:[10,10],grossMargin:[10,10],netMargin:[5,5],periodExpenseRatio:[5,5],roa:[2,2],
  peTtm:[5,5],pb:[0.5,0.5],pcf:[5,5],volumeRatio:[0.5,0.5],
  currentRatio:[0.5,0.5],quickRatio:[0.5,0.5],ncfRatio:[-1,0.5,11],
}
export function scaleFor(field:RangeField):Scale|null {
  const s=stops[field]
  if(!s)return null
  const [start,gap,count=10]=s
  return {start,gap,count,end:start+gap*(count-1),step:gap/10}
}
export function group(field:RangeField){
  return FIELD_META[field].unit==='%'?0:scaleFor(field)?1:2
}
export function unitOf(field:RangeField){
  const unit=FIELD_META[field].unit
  return unit==='亿'?'亿元':unit==='元'?'元/股':unit||'倍'
}
export const fmt=(n:number)=>String(Number(n.toFixed(6)))
export const clamp=(n:number)=>Math.max(0,Math.min(1,n))
export type Direction = -1 | 1
export function stepFor(field: RangeField) {
  return scaleFor(field)?.step ?? (FIELD_META[field].unit === '元' ? 0.1 : 1)
}
export function nudge(field: RangeField, r: RangeCond, side: End, direction: Direction): number | null {
  const value = r[side]
  let next: number
  if (value === null) {
    // Unbounded sliders start at the nearest end. Amounts need an initial input.
    const scale = scaleFor(field)
    if (!scale) return null
    next = side === 'lo' ? scale.start : scale.end
  } else {
    next = Number(fmt(value + direction * stepFor(field)))
  }
  return side === 'lo' ? Math.min(next, r.hi ?? Infinity) : Math.max(next, r.lo ?? -Infinity)
}
export function snapValue(scale:Scale,part:number){
  return Number(fmt(scale.start+Math.round(clamp(part)*(scale.count-1))*scale.gap))
}
export function rangeText(r:RangeCond,unit:string){
  if(r.lo!=null&&r.hi!=null)return fmt(r.lo)+'–'+fmt(r.hi)+unit
  if(r.lo!=null)return '≥ '+fmt(r.lo)+unit
  if(r.hi!=null)return '≤ '+fmt(r.hi)+unit
  return '不限'
}
