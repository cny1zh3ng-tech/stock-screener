import type { Trade } from '../types'
import { tradeAmountCents } from './money'

/**
 * 持仓与盈亏计算（移动加权平均成本法）
 * - 买入：手续费（佣金 + 过户费）计入持仓成本
 * - 卖出：不改变平均成本，只按平均成本结转；卖出费用（佣金 + 印花税 + 过户费）从卖出收入中扣除
 * - 数量减到 0 时持仓关闭，成本归零，已实现盈亏保留
 * - 所有金额为整数「分」，价格为整数「万分之一元」
 */

export interface Position {
  code: string
  qty: number // 剩余股数
  costTotal: number // 剩余持仓总成本（分，含买入费用）
  realized: number // 已实现盈亏（分）
  invested: number // 历史累计买入金额（分，不含费用）
  firstBuyDate: string | null
  lastTradeDate: string | null
}

export interface PositionValuation {
  qty: number
  avgCost: number | null // 元/股（显示用）
  marketValue: number | null // 分
  unrealized: number | null // 持仓盈亏（分）
  unrealizedPct: number | null // 盈亏比例 %
  dayPnl: number | null // 当日盈亏（分）
  realized: number
  costTotal: number
}

export class TradeValidationError extends Error {
  field: 'qty' | 'price' | 'date' | 'side' | 'code'
  constructor(field: 'qty' | 'price' | 'date' | 'side' | 'code', message: string) {
    super(message)
    this.name = 'TradeValidationError'
    this.field = field
  }
}

function buyFees(t: Trade): number {
  return t.commission + t.transferFee
}
function sellFees(t: Trade): number {
  return t.commission + t.stampTax + t.transferFee
}

function sortByTime(trades: Trade[]): Trade[] {
  return [...trades].sort((a, b) => {
    if (a.tradeDate !== b.tradeDate) return a.tradeDate < b.tradeDate ? -1 : 1
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
    return a.tradeId < b.tradeId ? -1 : 1
  })
}

/** 由成交记录推导某只股票的持仓（不含已软删除记录） */
export function buildPosition(code: string, trades: Trade[]): Position {
  const pos: Position = {
    code,
    qty: 0,
    costTotal: 0,
    realized: 0,
    invested: 0,
    firstBuyDate: null,
    lastTradeDate: null,
  }
  const live = sortByTime(trades.filter((t) => t.code === code && !t.deletedAt))
  if (live.length === 0) return pos
  pos.firstBuyDate = live[0].tradeDate
  pos.lastTradeDate = live[live.length - 1].tradeDate
  for (const t of live) {
    if (t.side === 1) {
      pos.qty += t.qty
      pos.costTotal += t.amount + buyFees(t)
      pos.invested += t.amount
    } else {
      const sellQty = Math.min(t.qty, pos.qty)
      if (sellQty > 0) {
        const costOut = Math.round((pos.costTotal * sellQty) / pos.qty)
        pos.costTotal -= costOut
        pos.qty -= sellQty
        pos.realized += t.amount - sellFees(t) - costOut
      }
      if (pos.qty === 0) pos.costTotal = 0
    }
  }
  return pos
}

/** 由全部成交记录推导持仓表：code → Position（含已清仓，qty=0） */
export function buildPositions(trades: Trade[]): Map<string, Position> {
  const codes = new Set(trades.filter((t) => !t.deletedAt).map((t) => t.code))
  const result = new Map<string, Position>()
  for (const code of codes) result.set(code, buildPosition(code, trades))
  return result
}

/** 校验一笔新成交：数量为正整数、价格 > 0、卖出不超过当前可卖数量（可排除正在编辑的那条记录） */
export function validateTrade(input: Pick<Trade, 'code' | 'side' | 'price' | 'qty' | 'tradeDate'>, existing: Trade[], ignoreTradeId?: string): void {
  if (!/^\d{6}$/.test(input.code)) throw new TradeValidationError('code', '请先选择股票')
  if (input.side !== 1 && input.side !== 2) throw new TradeValidationError('side', '请选择买入或卖出')
  if (!Number.isInteger(input.price) || input.price <= 0) throw new TradeValidationError('price', '成交价必须大于 0')
  if (!Number.isInteger(input.qty) || input.qty <= 0) throw new TradeValidationError('qty', '数量必须是大于 0 的整数')
  if (input.qty % 100 !== 0) throw new TradeValidationError('qty', 'A 股买入数量须为 100 股的整数倍')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.tradeDate)) throw new TradeValidationError('date', '请选择成交日期')
  if (input.side === 2) {
    const others = existing.filter((t) => t.code === input.code && !t.deletedAt && t.tradeId !== ignoreTradeId)
    const before = others.filter((t) => t.tradeDate <= input.tradeDate)
    const posAt = buildPosition(input.code, before)
    const sellable = posAt.qty
    if (input.qty > sellable) {
      const hint = sellable <= 0 ? '当前没有可卖出的持仓' : `卖出数量超过可卖 ${sellable.toLocaleString('en-US')} 股`
      throw new TradeValidationError('qty', hint)
    }
  }
}

/** 按最新行情估值 */
export function valuation(pos: Position, price: number | null, prevClose: number | null): PositionValuation {
  const avgCost = pos.qty > 0 ? pos.costTotal / pos.qty / 100 : null
  if (pos.qty <= 0 || price === null) {
    return {
      qty: pos.qty,
      avgCost,
      marketValue: null,
      unrealized: null,
      unrealizedPct: null,
      dayPnl: null,
      realized: pos.realized,
      costTotal: pos.costTotal,
    }
  }
  const marketValue = Math.round((pos.qty * price * 100) / 10000)
  const unrealized = marketValue - pos.costTotal
  const unrealizedPct = pos.costTotal > 0 ? (unrealized / pos.costTotal) * 100 : null
  const dayPnl = prevClose === null ? null : Math.round((pos.qty * (price - prevClose) * 100) / 10000)
  return { qty: pos.qty, avgCost, marketValue, unrealized, unrealizedPct, dayPnl, realized: pos.realized, costTotal: pos.costTotal }
}

export interface PortfolioSummary {
  totalMarketValue: number // 分
  totalUnrealized: number // 分
  totalUnrealizedPct: number | null
  totalDayPnl: number // 分
  totalCost: number
  openCount: number
  closedCount: number
  closedRealized: number // 已清仓股票的已实现盈亏合计（分）
  staleQuoteCount: number // 没有行情的持仓股数量
}

export function summarize(valuations: PositionValuation[]): PortfolioSummary {
  let totalMarketValue = 0
  let totalUnrealized = 0
  let totalDayPnl = 0
  let totalCost = 0
  let openCount = 0
  let closedCount = 0
  let closedRealized = 0
  let staleQuoteCount = 0
  for (const v of valuations) {
    if (v.qty > 0) {
      openCount += 1
      totalCost += v.costTotal
      if (v.marketValue !== null) {
        totalMarketValue += v.marketValue
        totalUnrealized += v.unrealized ?? 0
      } else {
        staleQuoteCount += 1
      }
      if (v.dayPnl !== null) totalDayPnl += v.dayPnl
    } else {
      closedCount += 1
      closedRealized += v.realized
    }
  }
  return {
    totalMarketValue,
    totalUnrealized,
    totalUnrealizedPct: totalCost > 0 ? (totalUnrealized / totalCost) * 100 : null,
    totalDayPnl,
    totalCost,
    openCount,
    closedCount,
    closedRealized,
    staleQuoteCount,
  }
}

/** 新建成交记录（金额按分计算） */
export function makeTrade(input: {
  code: string
  side: 1 | 2
  price: number
  qty: number
  tradeDate: string
  commission?: number
  stampTax?: number
  transferFee?: number
  note?: string
  tradeId?: string
  now?: number
}): Trade {
  const now = input.now ?? Date.now()
  return {
    tradeId: input.tradeId ?? uid(),
    code: input.code,
    side: input.side,
    tradeDate: input.tradeDate,
    price: input.price,
    qty: input.qty,
    amount: tradeAmountCents(input.price, input.qty),
    commission: input.commission ?? 0,
    stampTax: input.side === 2 ? (input.stampTax ?? 0) : 0,
    transferFee: input.transferFee ?? 0,
    note: input.note ?? '',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
}

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
