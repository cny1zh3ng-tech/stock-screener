import { describe, expect, it } from 'vitest'
import type { FinQuarter } from '../types'
import { computeIndicator, quarterEnds, ttmFromCum, dividendTotals } from './indicators'

function fin(code: string, reportDate: string, np: number | null, bps: number | null, revenue: number | null = 1000): FinQuarter {
  // 入参按“元”书写，存储为整数“分”
  const toCents = (v: number) => Math.round(v * 100)
  return {
    code,
    reportDate,
    revenueCum: revenue === null ? null : toCents(revenue),
    npCum: np === null ? null : toCents(np),
    bps,
    epsCum: null,
    roeWeightCum: null,
    noticeDate: null,
    reportType: 'x',
  }
}

describe('衍生指标', () => {
  it('TTM = 本期累计 + 去年年报 − 上年同期累计；年报本身即为 TTM', () => {
    const cum = new Map([
      ['2026-09-30', 300],
      ['2026-06-30', 200],
      ['2025-12-31', 400],
      ['2025-09-30', 250],
      ['2025-06-30', 150],
    ])
    const get = (d: string) => cum.get(d) ?? null
    expect(ttmFromCum(get, '2026-09-30')).toBe(450)
    expect(ttmFromCum(get, '2026-06-30')).toBe(450)
    expect(ttmFromCum(get, '2025-12-31')).toBe(400)
    expect(ttmFromCum(get, '2025-09-30')).toBeNull()
    expect(quarterEnds('2026-03-31', 5)).toEqual(['2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30', '2025-03-31'])
  })

  it('ROE TTM、股息支付率、股息率按口径计算', () => {
    const fins = [
      fin('600519', '2026-09-30', 30000, 25),
      fin('600519', '2025-12-31', 40000, 24),
      fin('600519', '2025-09-30', 25000, 23),
    ]
    // 总股本 = 总市值 500 亿 ÷ 现价 50 元 = 10 亿股
    const ind = computeIndicator({
      code: '600519',
      fins,
      dividends: [
        { reportDate: '2025-12-31', exDate: '2026-04-01', dpsPretax: 2, totalShares: 1e9, planText: null },
        { reportDate: '2024-12-31', exDate: '2025-04-01', dpsPretax: 1, totalShares: 1e9, planText: null }, // 超出近 12 个月
        { reportDate: '2026-09-30', exDate: '', dpsPretax: 5, totalShares: 1e9, planText: null }, // 尚未实施
      ],
      quote: { code: '600519', price: 500000, prevClose: null, changePct: null, turnoverRate: null, volumeRatio: null, chg60d: null, totalMv: 50e9, peTtm: 20, suspended: false },
      today: '2026-05-01',
    })
    expect(ind.npTtm).toBe(4500000) // 45000 元 → 分
    // 净资产期末 25 × 1e9 = 250 亿，去年同期（2025-09-30）23 × 1e9 = 230 亿，平均 240 亿
    expect(ind.roeTtm).toBeCloseTo((45000 / 24e9) * 100, 6)
    // 近 12 个月分红 = 2 元/股 × 10 亿股 = 20 亿元 = 2e10 分；支付率 = 2e9 元 / 45000 元 × 100
    expect(ind.payoutTtm).toBeCloseTo((2e9 / 45000) * 100, 6)
    expect(ind.dpsTtm).toBe(20000)
    expect(ind.divYield).toBeCloseTo(4, 6)
  })

  it('亏损股不计算股息支付率；缺总股本时按当前总股本计算', () => {
    const fins = [fin('000001', '2025-12-31', -100, 10)]
    const loss = computeIndicator({ code: '000001', fins, dividends: [], quote: null, today: '2026-05-01' })
    expect(loss.npTtm).toBe(-10000)
    expect(loss.payoutTtm).toBeNull()
    const totals = dividendTotals([{ exDate: '2026-03-01', dpsPretax: 0.5, totalShares: null }], '2026-05-01', 1000)
    expect(totals.totalCents).toBe(50000)
    expect(totals.dps).toBe(5000)
    expect(dividendTotals([], '2026-05-01', 1000).totalCents).toBeNull()
  })
})
