import { describe, expect, it } from 'vitest'
import type { Trade } from '../types'
import { buildPosition, buildPositions, makeTrade, summarize, validateTrade, valuation, TradeValidationError } from './portfolio'

const Y = (yuan: number) => Math.round(yuan * 10000)
const C = (yuan: number) => Math.round(yuan * 100)

describe('持仓盈亏计算（PRD TC-01 ~ TC-03，误差 ≤ 0.01 元）', () => {
  it('TC-01 单笔买入：买入 100 股 @10 元，佣金 5 元 → 平均成本 10.05，持仓成本 1,005.00', () => {
    const trades = [makeTrade({ code: '600000', side: 1, price: Y(10), qty: 100, tradeDate: '2026-01-05', commission: C(5) })]
    const pos = buildPosition('600000', trades)
    expect(pos.qty).toBe(100)
    expect(pos.costTotal).toBe(100500)
    expect(pos.costTotal / pos.qty / 100).toBeCloseTo(10.05, 10)
    const v = valuation(pos, Y(10), Y(9.9))
    expect(v.avgCost).toBeCloseTo(10.05, 10)
    expect(v.marketValue).toBe(100000)
    expect(v.unrealized).toBe(-500)
    expect(v.dayPnl).toBe(1000)
  })

  it('TC-02 加仓：100 股 @10 + 100 股 @12，各佣金 5 元 → 平均成本 11.05，持仓成本 2,210.00', () => {
    const trades = [
      makeTrade({ code: '600000', side: 1, price: Y(10), qty: 100, tradeDate: '2026-01-05', commission: C(5), tradeId: 'a' }),
      makeTrade({ code: '600000', side: 1, price: Y(12), qty: 100, tradeDate: '2026-02-05', commission: C(5), tradeId: 'b' }),
    ]
    const pos = buildPosition('600000', trades)
    expect(pos.qty).toBe(200)
    expect(pos.costTotal).toBe(221000)
    expect(pos.costTotal / pos.qty / 100).toBeCloseTo(11.05, 10)
  })

  it('TC-03 部分卖出：承 TC-02，卖 100 股 @13，佣金 5 元、印花税 0.65 元 → 已实现盈亏 189.35，持仓数量 100', () => {
    const trades = [
      makeTrade({ code: '600000', side: 1, price: Y(10), qty: 100, tradeDate: '2026-01-05', commission: C(5), tradeId: 'a' }),
      makeTrade({ code: '600000', side: 1, price: Y(12), qty: 100, tradeDate: '2026-02-05', commission: C(5), tradeId: 'b' }),
      makeTrade({ code: '600000', side: 2, price: Y(13), qty: 100, tradeDate: '2026-03-05', commission: C(5), stampTax: C(0.65), tradeId: 'c' }),
    ]
    const pos = buildPosition('600000', trades)
    expect(pos.qty).toBe(100)
    expect(pos.realized).toBe(18935)
    expect(pos.realized / 100).toBeCloseTo(189.35, 10)
    // 卖出不改变平均成本
    expect(pos.costTotal / pos.qty / 100).toBeCloseTo(11.05, 10)
  })

  it('买入过户费计入成本；卖出过户费从收入扣除；全部卖出后成本归零、已实现盈亏保留', () => {
    const trades = [
      makeTrade({ code: '000001', side: 1, price: Y(10), qty: 100, tradeDate: '2026-01-05', commission: C(5), transferFee: C(0.1), tradeId: 'a' }),
      makeTrade({ code: '000001', side: 2, price: Y(11), qty: 100, tradeDate: '2026-01-06', commission: C(5), stampTax: C(5.5), transferFee: C(0.1), tradeId: 'b' }),
    ]
    const pos = buildPosition('000001', trades)
    expect(pos.qty).toBe(0)
    expect(pos.costTotal).toBe(0)
    // 收入 1100 - 5 - 5.5 - 0.1 = 1089.4；成本 1000 + 5 + 0.1 = 1005.1 → 84.3
    expect(pos.realized / 100).toBeCloseTo(84.3, 10)
    const v = valuation(pos, Y(11), Y(11))
    expect(v.marketValue).toBeNull()
    expect(v.realized).toBe(8430)
  })

  it('成交顺序按成交日期排序，而不是录入顺序', () => {
    const buyLate = makeTrade({ code: '000002', side: 1, price: Y(10), qty: 100, tradeDate: '2026-02-01', tradeId: 'late', now: 100 })
    const sellEarly = makeTrade({ code: '000002', side: 2, price: Y(10.5), qty: 100, tradeDate: '2026-01-01', tradeId: 'early', now: 200 })
    expect(() => validateTrade(sellEarly, [buyLate])).toThrow(TradeValidationError)
  })

  it('校验：卖出数量不能超过持仓数量；软删除记录不参与', () => {
    const buy = makeTrade({ code: '600519', side: 1, price: Y(1500), qty: 200, tradeDate: '2026-01-05', tradeId: 'a' })
    const deletedBuy = { ...makeTrade({ code: '600519', side: 1, price: Y(1500), qty: 100, tradeDate: '2026-01-06', tradeId: 'b' }), deletedAt: 1 }
    const sell = { tradeId: 's', code: '600519', side: 2 as const, price: Y(1600), qty: 300, tradeDate: '2026-02-01' }
    expect(() => validateTrade(sell, [buy, deletedBuy])).toThrow(/超过可卖 200 股/)
    expect(() => validateTrade({ ...sell, qty: 200 }, [buy, deletedBuy])).not.toThrow()
    // 编辑自己时排除自身
    const recordedSell = makeTrade({ ...sell, qty: 200, tradeId: 's' })
    expect(() => validateTrade({ ...sell, qty: 200 }, [buy, recordedSell], 's')).not.toThrow()
    expect(() => validateTrade({ ...sell, qty: 100 }, [buy, recordedSell])).toThrow()
  })

  it('校验：价格必须大于 0，数量为 100 的整数倍', () => {
    expect(() => validateTrade({ code: '600519', side: 1, price: 0, qty: 100, tradeDate: '2026-01-05' }, [])).toThrow(TradeValidationError)
    expect(() => validateTrade({ code: '600519', side: 1, price: 1000, qty: 150, tradeDate: '2026-01-05' }, [])).toThrow(/100 股/)
  })

  it('buildPositions 区分持仓中与已清仓，汇总总市值 / 总盈亏 / 当日盈亏', () => {
    const trades: Trade[] = [
      makeTrade({ code: '600000', side: 1, price: Y(10), qty: 100, tradeDate: '2026-01-05', tradeId: 'a' }),
      makeTrade({ code: '000001', side: 1, price: Y(20), qty: 100, tradeDate: '2026-01-05', tradeId: 'b' }),
      makeTrade({ code: '000001', side: 2, price: Y(22), qty: 100, tradeDate: '2026-01-06', tradeId: 'c' }),
    ]
    const positions = buildPositions(trades)
    const rows = [...positions.values()].map((p) => valuation(p, Y(11), Y(10.5)))
    const s = summarize(rows)
    expect(s.openCount).toBe(1)
    expect(s.closedCount).toBe(1)
    expect(s.totalMarketValue).toBe(110000)
    expect(s.totalUnrealized).toBe(10000)
    expect(s.totalDayPnl).toBe(5000)
    expect(s.closedRealized).toBe(20000)
    expect(s.totalUnrealizedPct).toBeCloseTo(10, 10)
  })
})
