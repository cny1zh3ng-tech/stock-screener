import { describe, expect, it } from 'vitest'
import { computeFinMetrics, FIN_FIELDS, MODULE_FIELDS } from './finmetrics'
import { FIELD_META, SORT_OPTIONS } from './metrics'
import { FIN_FIELD_LIST, RANGE_FIELDS, buildSnapshot, hasStatementData } from './screener'
import { quarterEnds, ttmFromCum } from './indicators'
import type { FinStatement, Quote, StockBasic } from '../types'

const Y = 1e10 // 100 亿元（分）

/** 一行报表：未指定的项目全部为 null */
function row(reportDate: string, patch: Partial<FinStatement>): FinStatement {
  const base: Record<string, number | string | null> = { code: '600519', reportDate, noticeDate: null }
  for (const k of Object.keys(FIN_FIELDS)) base[k] = null
  return { ...(base as unknown as FinStatement), ...patch }
}

const quote = { code: '600519', price: 1000 * 10000, totalMv: 2000e8 } as unknown as Quote // 现价 1000 元，总市值 2000 亿 → 2 亿股

describe('报表字段定义', () => {
  it('字段清单、模块顺序与筛选字段一致，排序选项里的字段都有列', () => {
    const all = new Set<string>([...RANGE_FIELDS])
    for (const f of Object.values(MODULE_FIELDS).flat()) expect(all.has(f)).toBe(true)
    for (const o of SORT_OPTIONS) expect(o.field === 'code' || o.field === 'price' || all.has(o.field)).toBe(true)
    expect(new Set(FIN_FIELD_LIST).size).toBe(FIN_FIELD_LIST.length)
    // 关键指标顺序：ROE ROA 每股收益 每股净资产 毛利率 负债率 每股现金流 净利润率 总市值 市盈率 市净率 市现率
    expect(MODULE_FIELDS.key).toEqual(['roe', 'roa', 'eps', 'bps', 'grossMargin', 'debtRatio', 'ocfPerShare', 'netMargin', 'totalMv', 'peTtm', 'pb', 'pcf'])
    // 四张报表的条目数与需求一致
    expect(MODULE_FIELDS.balance).toHaveLength(13)
    expect(MODULE_FIELDS.income).toHaveLength(10)
    expect(MODULE_FIELDS.cashflow).toHaveLength(11)
  })

  it('每个报表字段的滑块范围包含 0，金额字段按亿显示', () => {
    for (const f of FIN_FIELD_LIST) {
      const m = FIELD_META[f]
      expect(m.min).toBeLessThanOrEqual(0)
      expect(m.max).toBeGreaterThan(m.min)
      expect(m.formula.length).toBeGreaterThan(4)
      if (m.unit === '亿') expect(m.scale).toBe(1e8)
    }
  })
})

describe('computeFinMetrics', () => {
  it('资产负债表项目取期末余额，比率按期末余额计算', () => {
    const m = computeFinMetrics(
      [
        row('2026-09-30', {
          monetaryFunds: 300 * Y,
          endCce: 250 * Y,
          interestDebt: 120 * Y,
          totalAssets: 1000 * Y,
          totalLiabilities: 400 * Y,
          currentAssets: 500 * Y,
          currentLiab: 250 * Y,
          inventory: 100 * Y,
          notesAndAccountsRece: 80 * Y,
          parentEquity: 550 * Y,
          goodwill: 30 * Y,
          contractLiab: 40 * Y,
          fixedAsset: 200 * Y,
          cip: 50 * Y,
        }),
      ],
      quote.totalMv,
      1000,
    )
    expect(m.interestDebt).toBe(120e8)
    expect(m.netDebt).toBeCloseTo(-180e8, 6)
    expect(m.restrictedFunds).toBeCloseTo(50e8, 6)
    expect(m.debtRatio).toBeCloseTo(40, 8)
    expect(m.currentRatio).toBeCloseTo(2, 8)
    expect(m.quickRatio).toBeCloseTo(1.6, 8)
    expect(m.fixedAssets).toBeCloseTo(250e8, 6)
    expect(m.notesRece).toBe(80e8)
    expect(m.pb).toBeCloseTo(2000 / 550, 8)
    expect(m.bps).toBeCloseTo(275, 8)
  })

  it('利润表与现金流量表按 TTM 计算（三季报 = 去年年报 + 本期累计 − 去年同期累计）', () => {
    const m = computeFinMetrics(
      [
        row('2025-09-30', { revenue: 300 * Y, operateCost: 180 * Y, np: 30 * Y, parentNp: 30 * Y, deductParentNp: 25 * Y, periodExpense: 30 * Y, salesReceived: 250 * Y, ocf: 20 * Y, capex: 10 * Y, basicEps: 3 }),
        row('2025-12-31', { revenue: 500 * Y, operateCost: 300 * Y, np: 60 * Y, parentNp: 60 * Y, deductParentNp: 55 * Y, periodExpense: 70 * Y, salesReceived: 380 * Y, ocf: 50 * Y, capex: 30 * Y, basicEps: 6 }),
        row('2026-09-30', {
          revenue: 400 * Y,
          operateCost: 240 * Y,
          np: 50 * Y,
          parentNp: 50 * Y,
          deductParentNp: 45 * Y,
          operateProfit: 60 * Y,
          rdExpense: 20 * Y,
          periodExpense: 80 * Y,
          creditImpairmentLoss: 2 * Y,
          assetImpairmentLoss: 3 * Y,
          ocf: 40 * Y,
          capex: 20 * Y,
          salesReceived: 420 * Y,
          basicEps: 5,
          totalAssets: 1000 * Y,
        }),
      ],
      quote.totalMv,
      1000,
    )
    expect(m.revenue).toBeCloseTo(600e8, 6) // 500 + 400 − 300
    expect(m.grossMargin).toBeCloseTo(40, 8) // (600 − 360) / 600
    expect(m.netMargin).toBeCloseTo((80 / 600) * 100, 8) // 净利润 TTM 60 + 50 − 30 = 80
    expect(m.parentNp).toBeCloseTo(80e8, 6)
    expect(m.deductNp).toBeCloseTo(75e8, 6) // 55 + 45 − 25
    expect(m.periodExpenseRatio).toBeCloseTo((120 / 600) * 100, 8) // 70 + 80 − 30
    expect(m.eps).toBeCloseTo(8, 8)
    expect(m.impairmentLoss).toBeNull() // 去年同期没有减值科目，TTM 不计算
    expect(m.ocf).toBeCloseTo(70e8, 6) // 50 + 40 − 20
    expect(m.ncfRatio).toBeCloseTo(70 / 80, 8)
    expect(m.fcf).toBeCloseTo(70e8 - 40e8, 6) // ocf − capex(30 + 20 − 10)
    expect(m.capex).toBeCloseTo(40e8, 6)
    expect(m.salesReceived).toBeCloseTo(550e8, 6) // 380 + 420 − 250
    expect(m.ocfPerShare).toBeCloseTo(35, 8)
    expect(m.pcf).toBeCloseTo(2000 / 70, 8)
    // 平均总资产只有期末一期可用时按期末计算
    expect(m.roa).toBeCloseTo(8, 8) // 净利润 TTM 80 / 期末总资产 1000
  })

  it('年报直接取累计值；缺少去年同期或去年年报时 TTM 为空', () => {
    const annual = computeFinMetrics([row('2025-12-31', { revenue: 500 * Y, operateCost: 300 * Y, np: 60 * Y })], null, null)
    expect(annual.revenue).toBe(500e8)
    expect(annual.grossMargin).toBeCloseTo(40, 8)
    expect(computeFinMetrics([row('2025-12-31', { creditImpairmentLoss: 2 * Y, assetImpairmentLoss: 3 * Y })], null, null).impairmentLoss).toBe(5e8)
    expect(computeFinMetrics([row('2025-12-31', { creditImpairmentLoss: 2 * Y, assetImpairmentLoss: 3 * Y })], null, null).impairmentLoss).toBe(5e8)
    const missing = computeFinMetrics([row('2026-09-30', { revenue: 400 * Y, np: 50 * Y })], null, null)
    expect(missing.revenue).toBeNull()
    expect(missing.netMargin).toBeNull()
  })

  it('货币资金少于期末现金等价物时，受限货币资金无法推算（为空而不是负数）', () => {
    const m = computeFinMetrics([row('2025-12-31', { monetaryFunds: 500 * Y, endCce: 1900 * Y })], null, null)
    expect(m.monetaryFunds).toBe(500e8)
    expect(m.restrictedFunds).toBeNull()
  })

  it('缺少行情时依赖总股本或总市值的指标为空；经营现金流不为正时不计算市现率', () => {
    const rows = [row('2025-12-31', { parentEquity: 550 * Y, ocf: -10 * Y, totalAssets: 1000 * Y, np: 60 * Y })]
    const m = computeFinMetrics(rows, null, null)
    expect(m.parentEquity).toBe(550e8)
    expect(m.pb).toBeNull()
    expect(m.bps).toBeNull()
    expect(m.ocfPerShare).toBeNull()
    expect(m.roa).toBeCloseTo(6, 8)
    const m2 = computeFinMetrics(rows, quote.totalMv, 1000)
    expect(m2.pcf).toBeNull()
    expect(m2.pb).toBeCloseTo(2000 / 550, 8)
  })

  it('同一报告期重复时保留公告日较新的一行', () => {
    const m = computeFinMetrics(
      [row('2025-12-31', { revenue: 500 * Y, noticeDate: '2026-03-01' }), row('2025-12-31', { revenue: 520 * Y, noticeDate: '2026-04-20' })],
      null,
      null,
    )
    expect(m.revenue).toBe(520e8)
  })

  it('没有报表或除数为 0 时返回空值而不是 NaN', () => {
    expect(computeFinMetrics([], null, null)).toEqual({})
    const m = computeFinMetrics([row('2025-12-31', { revenue: 0, np: 10 * Y, currentLiab: 0, currentAssets: 100 * Y })], null, null)
    expect(m.netMargin).toBeNull()
    expect(m.currentRatio).toBeNull()
  })
})

describe('筛选快照接入报表指标', () => {
  const stocks: StockBasic[] = [
    { code: '600519', name: '甲', market: 1, isSt: false, listDate: '2001-08-27' },
    { code: '000001', name: '乙', market: 2, isSt: false, listDate: '1991-04-03' },
  ] as unknown as StockBasic[]
  const quotes = new Map<string, Quote>([['600519', quote]])
  const statements = new Map<string, FinStatement[]>()
  statements.set('600519', [row('2025-12-31', { parentEquity: 550 * Y, revenue: 500 * Y, operateCost: 300 * Y, goodwill: 30 * Y })])

  it('有报表的股票写入报表列，没有报表的为缺失值', () => {
    const snap = buildSnapshot({ stocks, quotes, indicators: new Map(), statements, boards: new Map(), swLoaded: false })
    expect(snap.index.get('600519')).toBe(0)
    const i = snap.index.get('600519') as number
    expect(snap.columns.pb[i]).toBeCloseTo(2000 / 550, 8)
    expect(snap.columns.grossMargin[i]).toBeCloseTo(40, 8)
    expect(snap.columns.goodwill[i]).toBe(30e8)
    const j = snap.index.get('000001') as number
    expect(Number.isNaN(snap.columns.pb[j])).toBe(true)
    expect(Number.isNaN(snap.columns.goodwill[j])).toBe(true)
    expect(hasStatementData(snap)).toBe(true)
  })

  it('没有报表数据时报表列全部为缺失值（界面上财务条件置灰）', () => {
    const snap = buildSnapshot({ stocks, quotes, indicators: new Map(), boards: new Map(), swLoaded: false })
    expect(hasStatementData(snap)).toBe(false)
    expect(snap.columns.interestDebt.every(Number.isNaN)).toBe(true)
  })

  it('TTM 需要的报告期：最近 6 个报告期覆盖「本期、去年同期、去年年报」', () => {
    expect(quarterEnds('2026-09-30', 6)).toEqual(['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30'])
    expect(ttmFromCum((d) => (d === '2026-09-30' ? 400 : d === '2025-12-31' ? 500 : d === '2025-09-30' ? 300 : null), '2026-09-30')).toBe(600)
  })
})
