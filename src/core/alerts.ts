import type { AlertKind, AlertRule } from '../types'
import { formatPct, formatPrice } from './money'

/**
 * 止盈止损判定（每次打开 / 回到前台 / 快路径刷新后重算，不落库）
 *
 * 规则两种：
 * - kind=1 价格区间：止盈区间 [tpLow, tpHigh]、止损区间 [slLow, slHigh]（万分之一元）
 * - kind=2 盈亏比例：止盈线 tpLow（≥ 即触发）、止损线 slHigh（≤ 即触发），存值为 % × 100
 *
 * 判定语义：
 * - 「进入」：价格 ≥ 止盈区间下限（价格越过上限仍算进入，并提示已越过）；价格 ≤ 止损区间上限（同理）
 * - 「即将进入」：尚未进入，且距最近的边界在 nearPct 以内
 *   - 价格区间：相对距离 = |价格 − 边界| ÷ 边界
 *   - 盈亏比例：绝对距离 = |盈亏比例 − 线|（百分点）
 */

export type AlertZone = 'take_profit' | 'stop_loss'
export type AlertStatus = 'inside' | 'near'

export interface AlertEvent {
  code: string
  ruleId: string
  kind: AlertKind
  zone: AlertZone
  status: AlertStatus
  distancePct: number | null // 仅 near：距离（价格模式为相对 %，比例模式为百分点）
  beyond: boolean // inside 且已越过区间另一端
  zoneLabel: string // 如「1650.00 ~ 1700.00」或「≥ +15.00%」
  valueLabel: string // 当前值文本
}

function zoneLabelPrice(low: number | null, high: number | null): string {
  if (low !== null && high !== null) return `${formatPrice(low)} ~ ${formatPrice(high)}`
  if (low !== null) return `≥ ${formatPrice(low)}`
  if (high !== null) return `≤ ${formatPrice(high)}`
  return '—'
}

function zoneLabelPct(low: number | null, high: number | null): string {
  if (low !== null && high !== null) return `${low <= 0 ? '' : '+'}${(low / 100).toFixed(2)}% ~ ${high <= 0 ? '' : '+'}${(high / 100).toFixed(2)}%`
  if (low !== null) return `≥ ${low <= 0 ? '' : '+'}${(low / 100).toFixed(2)}%`
  if (high !== null) return `≤ ${high <= 0 ? '' : '+'}${(high / 100).toFixed(2)}%`
  return '—'
}

/** 价格区间模式：判定一只股票 */
export function judgePrice(price: number, rule: AlertRule): AlertEvent | null {
  const near = rule.nearPct
  // 止盈：价格 ≥ tpLow 即进入
  if (rule.tpLow !== null && rule.tpLow > 0) {
    const boundary = rule.tpLow
    if (price >= boundary) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'take_profit',
        status: 'inside',
        distancePct: null,
        beyond: rule.tpHigh !== null && price > rule.tpHigh,
        zoneLabel: zoneLabelPrice(rule.tpLow, rule.tpHigh),
        valueLabel: formatPrice(price),
      }
    }
    const dist = ((boundary - price) / boundary) * 100
    if (dist <= near) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'take_profit',
        status: 'near',
        distancePct: dist,
        beyond: false,
        zoneLabel: zoneLabelPrice(rule.tpLow, rule.tpHigh),
        valueLabel: formatPrice(price),
      }
    }
  }
  // 止损：价格 ≤ slHigh 即进入
  if (rule.slHigh !== null && rule.slHigh > 0) {
    const boundary = rule.slHigh
    if (price <= boundary) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'stop_loss',
        status: 'inside',
        distancePct: null,
        beyond: rule.slLow !== null && price < rule.slLow,
        zoneLabel: zoneLabelPrice(rule.slLow, rule.slHigh),
        valueLabel: formatPrice(price),
      }
    }
    const dist = ((price - boundary) / boundary) * 100
    if (dist <= near) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'stop_loss',
        status: 'near',
        distancePct: dist,
        beyond: false,
        zoneLabel: zoneLabelPrice(rule.slLow, rule.slHigh),
        valueLabel: formatPrice(price),
      }
    }
  }
  return null
}

/** 盈亏比例模式：判定一只股票（pnlPct 为盈亏比例 %） */
export function judgePnl(pnlPct: number, rule: AlertRule): AlertEvent | null {
  const near = rule.nearPct
  if (rule.tpLow !== null) {
    const line = rule.tpLow / 100
    if (pnlPct >= line) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'take_profit',
        status: 'inside',
        distancePct: null,
        beyond: rule.tpHigh !== null && pnlPct > rule.tpHigh / 100,
        zoneLabel: zoneLabelPct(rule.tpLow, rule.tpHigh),
        valueLabel: formatPct(pnlPct),
      }
    }
    const dist = line - pnlPct
    if (dist <= near) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'take_profit',
        status: 'near',
        distancePct: dist,
        beyond: false,
        zoneLabel: zoneLabelPct(rule.tpLow, rule.tpHigh),
        valueLabel: formatPct(pnlPct),
      }
    }
  }
  if (rule.slHigh !== null) {
    const line = rule.slHigh / 100
    if (pnlPct <= line) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'stop_loss',
        status: 'inside',
        distancePct: null,
        beyond: rule.slLow !== null && pnlPct < rule.slLow / 100,
        zoneLabel: zoneLabelPct(rule.slLow, rule.slHigh),
        valueLabel: formatPct(pnlPct),
      }
    }
    const dist = pnlPct - line
    if (dist <= near) {
      return {
        code: rule.code,
        ruleId: rule.ruleId,
        kind: rule.kind,
        zone: 'stop_loss',
        status: 'near',
        distancePct: dist,
        beyond: false,
        zoneLabel: zoneLabelPct(rule.slLow, rule.slHigh),
        valueLabel: formatPct(pnlPct),
      }
    }
  }
  return null
}

/**
 * 汇总一只股票的判定：多条规则取最严重的一条（inside > near，止盈 > 止损）
 * 无持仓时盈亏比例模式无法计算，跳过
 */
export function evaluateStock(
  code: string,
  rules: AlertRule[],
  price: number | null,
  pnlPct: number | null,
): AlertEvent | null {
  const live = rules.filter((r) => r.code === code && r.enabled && !r.deletedAt)
  if (live.length === 0) return null
  const candidates: AlertEvent[] = []
  for (const r of live) {
    let ev: AlertEvent | null = null
    if (r.kind === 1 && price !== null) ev = judgePrice(price, r)
    else if (r.kind === 2 && pnlPct !== null) ev = judgePnl(pnlPct, r)
    if (ev) candidates.push(ev)
  }
  if (candidates.length === 0) return null
  candidates.sort((a, b) => severity(a) - severity(b))
  return candidates[0]
}

function severity(e: AlertEvent): number {
  return (e.status === 'inside' ? 0 : 2) + (e.zone === 'take_profit' ? 0 : 1)
}

/** 提示排序：进入 > 即将进入；同级按距离升序；止盈优先于止损 */
export function sortAlerts(events: AlertEvent[]): AlertEvent[] {
  return [...events].sort((a, b) => {
    const s = severity(a) - severity(b)
    if (s !== 0) return s
    const da = a.distancePct ?? -1
    const db = b.distancePct ?? -1
    return da - db
  })
}

export function alertTitle(e: AlertEvent): string {
  const zone = e.zone === 'take_profit' ? '止盈' : '止损'
  if (e.status === 'inside') {
    if (e.beyond) return `已越过${zone}区间`
    return `进入${zone}区间`
  }
  return `即将进入${zone}区间`
}

export function alertDistanceText(e: AlertEvent): string | null {
  if (e.status !== 'near' || e.distancePct === null) return null
  return e.kind === 1 ? `距 ${e.distancePct.toFixed(2)}%` : `距 ${e.distancePct.toFixed(2)} 个百分点`
}

/** 规则校验：至少设一个区间；止损需低于止盈 */
export function validateRule(rule: Pick<AlertRule, 'kind' | 'tpLow' | 'tpHigh' | 'slLow' | 'slHigh' | 'nearPct'>): { field: string; message: string } | null {
  const hasTp = rule.tpLow !== null || rule.tpHigh !== null
  const hasSl = rule.slLow !== null || rule.slHigh !== null
  if (!hasTp && !hasSl) return { field: 'tpLow', message: '请至少设置一个止盈区间或止损区间' }
  // 判定以「下限」作为止盈触发线、以「上限」作为止损触发线；只填另一端时规则永远不会触发，必须提示
  if (rule.kind === 1 && rule.tpLow === null && rule.tpHigh !== null) {
    return { field: 'tpLow', message: '填写止盈上限时需同时填写下限（价格达到下限即提醒）' }
  }
  if (rule.kind === 1 && rule.slLow !== null && rule.slHigh === null) {
    return { field: 'slHigh', message: '填写止损下限时需同时填写上限（价格跌破上限即提醒）' }
  }
  if (rule.tpLow !== null && rule.tpHigh !== null && rule.tpLow > rule.tpHigh) {
    return { field: 'tpHigh', message: '止盈区间上限需大于下限' }
  }
  if (rule.slLow !== null && rule.slHigh !== null && rule.slLow > rule.slHigh) {
    return { field: 'slHigh', message: '止损区间上限需大于下限' }
  }
  const tpBottom = rule.tpLow
  const slTop = rule.slHigh
  if (tpBottom !== null && slTop !== null && slTop >= tpBottom) {
    return { field: 'slHigh', message: '止损区间需低于止盈区间' }
  }
  if (rule.nearPct < 1 || rule.nearPct > 10) return { field: 'nearPct', message: '“即将进入”阈值需在 1% ~ 10% 之间' }
  return null
}
