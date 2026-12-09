import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { Trade } from '../types'
import { Repository } from '../data/repository'
import { buildPositions, makeTrade, summarize, valuation, validateTrade, TradeValidationError, type Position, type PositionValuation } from '../core/portfolio'
import { useMarketStore } from './market'

export interface PositionRow {
  code: string
  position: Position
  valuation: PositionValuation
}

/** 成交记录与持仓盈亏（持仓由成交记录推导，不单独落库） */
export const usePortfolioStore = defineStore('portfolio', () => {
  const trades = ref<Trade[]>([])
  const loaded = ref(false)
  const repo = new Repository()

  const positions = computed(() => buildPositions(trades.value))
  const positionCodes = computed(() => new Set([...positions.value.keys()].filter((c) => (positions.value.get(c)?.qty ?? 0) > 0)))

  /** 行情就绪的持仓估值（按持仓数量降序） */
  const rows = computed<PositionRow[]>(() => {
    const market = useMarketStore()
    const list: PositionRow[] = []
    for (const [code, pos] of positions.value) {
      const q = market.quoteOf(code)
      list.push({ code, position: pos, valuation: valuation(pos, q?.price ?? null, q?.prevClose ?? null) })
    }
    return list.sort((a, b) => {
      const qa = a.valuation.qty > 0 ? 0 : 1
      const qb = b.valuation.qty > 0 ? 0 : 1
      if (qa !== qb) return qa - qb
      return (b.valuation.marketValue ?? 0) - (a.valuation.marketValue ?? 0)
    })
  })

  const openRows = computed(() => rows.value.filter((r) => r.valuation.qty > 0))
  const closedRows = computed(() => rows.value.filter((r) => r.valuation.qty <= 0))
  const summary = computed(() => summarize(rows.value.map((r) => r.valuation)))

  async function load() {
    trades.value = await repo.loadTrades()
    loaded.value = true
  }

  function tradesOf(code: string): Trade[] {
    return trades.value
      .filter((t) => t.code === code)
      .sort((a, b) => (a.tradeDate !== b.tradeDate ? (a.tradeDate < b.tradeDate ? -1 : 1) : a.createdAt - b.createdAt))
  }

  function positionOf(code: string): Position | undefined {
    return positions.value.get(code)
  }

  /** 新增或编辑成交；校验失败抛出 TradeValidationError */
  async function saveTrade(input: {
    tradeId?: string
    code: string
    side: 1 | 2
    price: number
    qty: number
    tradeDate: string
    commission?: number
    stampTax?: number
    transferFee?: number
    note?: string
  }): Promise<Trade> {
    validateTrade(input, trades.value, input.tradeId)
    const existing = input.tradeId ? trades.value.find((t) => t.tradeId === input.tradeId) : undefined
    const trade = makeTrade({
      ...input,
      tradeId: input.tradeId,
      commission: input.commission ?? 0,
      stampTax: input.stampTax ?? 0,
      transferFee: input.transferFee ?? 0,
      note: input.note ?? existing?.note ?? '',
    })
    if (existing) {
      trade.createdAt = existing.createdAt
    }
    await repo.putTrade(trade)
    await load()
    return trade
  }

  async function deleteTrade(tradeId: string): Promise<void> {
    await repo.softDeleteTrade(tradeId)
    await load()
  }

  return { trades, loaded, positions, positionCodes, rows, openRows, closedRows, summary, load, tradesOf, positionOf, saveTrade, deleteTrade, TradeValidationError }
})
