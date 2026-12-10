import { describe, expect, it } from 'vitest'
import type { BoardInfo, Indicator, Quote, StockBasic } from '../types'
import { SW_UNCLASSIFIED } from '../types'
import { formatPrice } from './money'
import { buildSnapshot, emptyConditions, explainConditions, hasColumnData, resultRow, runFilter, sortRows, type ScreenConditions, type Snapshot } from './screener'

const Y = (yuan: number) => Math.round(yuan * 10000)

/** 构造一个可控的小型“全市场” */
function makeSnapshot(): Snapshot {
  const stocks: StockBasic[] = []
  const quotes = new Map<string, Quote>()
  const indicators = new Map<string, Indicator>()
  const boards = new Map<string, BoardInfo>()
  const add = (
    code: string,
    name: string,
    o: Partial<{ pe: number | null; payout: number | null; roe: number | null; mv: number; suspended: boolean; listDate: string; sw: string | null; concepts: string[]; region: string; chg: number; turnover: number }>,
  ) => {
    stocks.push({ code, market: code.startsWith('6') ? 1 : 0, name, isSt: /ST/i.test(name), listDate: o.listDate ?? '2010-01-01', board: 1 })
    quotes.set(code, {
      code,
      price: o.suspended ? null : Y(10),
      prevClose: Y(9.8),
      changePct: o.chg ?? 2,
      turnoverRate: o.turnover ?? 1,
      volumeRatio: 1.1,
      chg60d: 5,
      totalMv: (o.mv ?? 500) * 1e8,
      peTtm: o.pe === undefined ? 12 : o.pe,
      suspended: o.suspended ?? false,
    })
    indicators.set(code, {
      code,
      npTtm: 1,
      revenueTtm: 1,
      roeTtm: o.roe === undefined ? 20 : o.roe,
      npReportYoy: null,
      revReportYoy: null,
      dpsTtm: null,
      payoutTtm: o.payout === undefined ? 40 : o.payout,
      divYield: null,
      latestReport: '2026-09-30',
      updatedAt: 0,
    })
    boards.set(code, { code, swL1: o.sw === undefined ? '银行' : o.sw, swL2: null, emIndustry: '银行', region: o.region ?? '上海', concepts: o.concepts ?? ['高股息'] })
  }
  add('600001', '达标股', { pe: 10, payout: 40, roe: 20, mv: 1000 })
  add('600002', '微低PE', { pe: 0.5, payout: 31, roe: 15, mv: 100 })
  add('600003', '边界PE', { pe: 15, payout: 50, roe: 30, mv: 100 })
  add('600004', 'PE过高', { pe: 15.1 })
  add('600005', '亏损股', { pe: -3, payout: null, roe: -2 })
  add('600006', '*ST退市', { pe: 5 })
  add('600007', '停牌股', { suspended: true, pe: null })
  add('600008', '次新股', { listDate: '2026-06-01' })
  add('600009', '支付率缺失', { payout: null })
  add('600010', 'ROE过低', { roe: 10 })
  add('600011', '市值不足', { mv: 50, pe: null })
  add('600012', '北交所股', { sw: null, concepts: ['专精特新'], mv: 50 })
  add('600013', '概念股', { concepts: ['人工智能', '芯片'], mv: 50 })
  return buildSnapshot({ stocks, quotes, indicators, boards, swLoaded: true, today: '2026-12-08' })
}

const userConditions = (): ScreenConditions => ({
  ...emptyConditions(),
  ranges: {
    peTtm: { lo: 0, hi: 15 },
    payout: { lo: 30, hi: 50 },
    roe: { lo: 15, hi: 30 },
    totalMv: { lo: 100e8, hi: null },
  },
  st: 'non_st',
})

describe('筛选引擎', () => {
  it('TC-04 用户条件：PE 0-15、支付率 30-50%、ROE 15-30%、市值 ≥100 亿、非 ST、默认排除开启', () => {
    const snap = makeSnapshot()
    const r = runFilter(snap, userConditions())
    const codes = Array.from(r.rows).map((i) => snap.codes[i])
    expect(codes).toEqual(['600001', '600002', '600003'])
    // 结果全量满足全部条件；停牌股 0、次新股 0、ST 0、亏损股 0
    for (const i of r.rows) {
      expect(snap.columns.peTtm[i]).toBeGreaterThanOrEqual(0)
      expect(snap.columns.peTtm[i]).toBeLessThanOrEqual(15)
      expect(snap.columns.payout[i]).toBeGreaterThanOrEqual(30)
      expect(snap.columns.payout[i]).toBeLessThanOrEqual(50)
      expect(snap.columns.roe[i]).toBeGreaterThanOrEqual(15)
      expect(snap.columns.roe[i]).toBeLessThanOrEqual(30)
      expect(snap.columns.totalMv[i]).toBeGreaterThanOrEqual(100e8)
      expect(snap.isSt[i]).toBe(0)
      expect(snap.suspended[i]).toBe(0)
      expect(snap.listDays[i]).toBeGreaterThanOrEqual(365)
    }
    expect(r.excluded.suspended).toBe(1)
    expect(r.excluded.newStocks).toBe(1)
  })

  it('关闭默认排除后可检出停牌股与次新股', () => {
    const snap = makeSnapshot()
    const r = runFilter(snap, emptyConditions(), { excludeSuspended: false, excludeNew: false, newDays: 365 })
    expect(r.rows.length).toBe(snap.n)
    const r2 = runFilter(snap, emptyConditions(), { excludeSuspended: false, excludeNew: false, newDays: 365 })
    expect(r2.excluded.suspended).toBe(0)
  })

  it('条件之间为“并且”：分类多选为“或”，概念任一命中即算命中', () => {
    const snap = makeSnapshot()
    const c: ScreenConditions = { ...emptyConditions(), concepts: ['人工智能', '专精特新'] }
    expect(Array.from(runFilter(snap, c).rows).map((i) => snap.codes[i]).sort()).toEqual(['600012', '600013'])
    const both: ScreenConditions = { ...emptyConditions(), sw: ['银行'], concepts: ['人工智能'] }
    expect(Array.from(runFilter(snap, both).rows).map((i) => snap.codes[i])).toEqual(['600013'])
    expect(snap.lists.sw[0]).toBe(SW_UNCLASSIFIED)
    const bj: ScreenConditions = { ...emptyConditions(), sw: [SW_UNCLASSIFIED] }
    expect(Array.from(runFilter(snap, bj).rows).map((i) => snap.codes[i])).toEqual(['600012'])
  })

  it('排序：任意列升降序，缺失值始终排最后', () => {
    const snap = makeSnapshot()
    const r = runFilter(snap, emptyConditions())
    const asc = sortRows(snap, r.rows, 'peTtm', false)
    // 亏损股（PE = -3）按口径视为无效值，不参与排序，与缺失值一样排最后
    expect(snap.codes[asc[0]]).toBe('600002') // 0.5
    const desc = sortRows(snap, r.rows, 'peTtm', true)
    // 亏损股（600005）与缺失值（600011）都排在最后，按原有先后顺序（稳定排序）；停牌股已被默认排除
    expect(Array.from(desc.slice(-2), (i) => snap.codes[i])).toEqual(['600005', '600011'])
    const mv = sortRows(snap, r.rows, 'totalMv', true)
    expect(snap.codes[mv[0]]).toBe('600001')
  })

  it('只设 PE 上限时也排除亏损股（负 PE 不满足任何 PE 区间条件），并统计已排除的亏损股数', () => {
    const snap = makeSnapshot()
    const c: ScreenConditions = { ...emptyConditions(), ranges: { peTtm: { lo: null, hi: 15 } } }
    const r = runFilter(snap, c)
    const codes = Array.from(r.rows).map((i) => snap.codes[i])
    expect(codes).not.toContain('600005')
    expect(r.excluded.lossMaking).toBe(1)
    const result = resultRow(snap, snap.index.get('600005')!)
    expect(result.peTtm).toBeNull() // 界面显示「—」
    // 不启用 PE 条件时不统计
    expect(runFilter(snap, emptyConditions()).excluded.lossMaking).toBe(0)
  })

  it('结果行的现价按万分之一元给出，格式化后与行情里的价格一致（快照里按元存，不能直接拿去显示）', () => {
    const snap = makeSnapshot()
    const i = snap.index.get('600005')!
    const result = resultRow(snap, i)
    expect(result.price).toBe(Y(10))
    expect(formatPrice(result.price)).toBe('10.00')
    expect(snap.columns.price[i]).toBe(10)
  })

  it('5,900 行 × 8 个数值条件 + 排序在 50ms 内完成', () => {
    const stocks: StockBasic[] = []
    const quotes = new Map<string, Quote>()
    const indicators = new Map<string, Indicator>()
    const boards = new Map<string, BoardInfo>()
    // 确定性伪随机，让各指标分布均匀且含约 30% 缺失值
    let seed = 12345
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed / 0x7fffffff
    }
    for (let i = 0; i < 5900; i++) {
      const code = String(100000 + i).padStart(6, '0')
      const r = () => rnd()
      const missing = r() < 0.3
      stocks.push({ code, market: 0, name: `股${i}`, isSt: i % 50 === 0, listDate: '2005-01-01', board: 2 })
      quotes.set(code, {
        code,
        price: Y(10 + r() * 90),
        prevClose: Y(10),
        changePct: r() * 20 - 10,
        turnoverRate: r() * 5,
        volumeRatio: r() * 5,
        chg60d: r() * 80 - 30,
        totalMv: r() * 3000 * 1e8 + 50e8,
        peTtm: missing ? null : r() * 60 - 10,
        suspended: i % 400 === 0,
      })
      indicators.set(code, {
        code,
        npTtm: 1,
        revenueTtm: 1,
        roeTtm: missing ? null : r() * 50 - 10,
        npReportYoy: null,
        revReportYoy: null,
        dpsTtm: null,
        payoutTtm: r() < 0.3 ? null : r() * 120 - 10,
        divYield: null,
        latestReport: '2026-09-30',
        updatedAt: 0,
      })
      boards.set(code, {
        code,
        swL1: i % 10 === 0 ? null : `行业${i % 31}`,
        swL2: null,
        emIndustry: `东财${i % 80}`,
        region: `地域${i % 31}`,
        concepts: i % 7 === 0 ? [] : [`概念${i % 400}`, `概念${(i * 37) % 400}`],
      })
    }
    const snap = buildSnapshot({ stocks, quotes, indicators, boards, swLoaded: true, today: '2026-12-08' })
    const c: ScreenConditions = {
      ...emptyConditions(),
      st: 'non_st',
      ranges: {
        peTtm: { lo: 0, hi: 50 },
        payout: { lo: 0, hi: 100 },
        roe: { lo: 0, hi: 50 },
        totalMv: { lo: 100e8, hi: 2000e8 },
        changePct: { lo: -10, hi: 10 },
        turnover: { lo: 0, hi: 5 },
        volumeRatio: { lo: 0, hi: 5 },
        chg60d: { lo: -30, hi: 50 },
      },
      concepts: Array.from({ length: 40 }, (_, k) => `概念${k}`),
      regions: ['地域1', '地域2', '地域3'],
    }
    const t0 = performance.now()
    const r = runFilter(snap, c)
    sortRows(snap, r.rows, 'peTtm', true)
    const ms = performance.now() - t0
    expect(r.rows.length).toBeGreaterThan(0)
    expect(ms).toBeLessThan(50)
  })
})

describe('备用行情来源缺失的数据项', () => {
  /** 模拟腾讯行情写入后的快照：60 日涨幅为空，上市日期未知的股票保留（listDate 为 null） */
  function snapshotWithoutTencentMissingFields() {
    const s = makeSnapshot()
    const stocks = s.codes.map((code) => ({ code, market: s.markets[s.index.get(code)!] as 0 | 1, name: s.names[s.index.get(code)!], isSt: false, listDate: code === '600014' ? null : '2010-01-01', board: 1 as const }))
    stocks.push({ code: '600014', market: 1, name: '上市日期未知', isSt: false, listDate: null, board: 1 })
    const quotes = new Map<string, Quote>()
    for (const code of stocks.map((x) => x.code)) {
      quotes.set(code, { code, price: Y(10), prevClose: Y(9.8), changePct: 2, turnoverRate: 1, volumeRatio: 1.1, chg60d: null, totalMv: 500e8, peTtm: 12, suspended: false })
    }
    return buildSnapshot({ stocks, quotes, indicators: new Map(), boards: new Map(), swLoaded: false, today: '2026-12-08' })
  }

  it('60 日涨幅全部缺失：hasColumnData 为 false，条件不命中任何股票', () => {
    const s = snapshotWithoutTencentMissingFields()
    expect(hasColumnData(s, 'chg60d')).toBe(false)
    expect(hasColumnData(s, 'peTtm')).toBe(true)
    expect(hasColumnData(makeSnapshot(), 'chg60d')).toBe(true)
  })

  it('上市日期未知的股票在“排除上市不满一年”开启时不被排除，并计入 listDateUnknown', () => {
    const s = snapshotWithoutTencentMissingFields()
    expect(s.listDateUnknown).toBe(1)
    const r = runFilter(s, emptyConditions(), { excludeSuspended: true, excludeNew: true, newDays: 365 })
    expect(r.rows).toContain(s.index.get('600014'))
    expect(r.excluded.newStocks).toBe(0)
    expect(makeSnapshot().listDateUnknown).toBe(0)
  })
})

describe('explainConditions：结果为空时说明每个数值条件的影响', () => {
  const stocks = (codes: string[]) => codes.map((code) => ({ code, name: code, market: 0 as const, isSt: false, listDate: null, board: 1 as const }))
  const snap = buildSnapshot({
    stocks: stocks(['000001', '000002', '000003']),
    quotes: new Map([
      ['000001', { code: '000001', price: 100000, prevClose: 100000, changePct: 0, turnoverRate: null, volumeRatio: null, chg60d: null, totalMv: 100e8, peTtm: 10, suspended: false }],
      ['000002', { code: '000002', price: 100000, prevClose: 100000, changePct: 0, turnoverRate: null, volumeRatio: null, chg60d: null, totalMv: 100e8, peTtm: 20, suspended: false }],
    ]),
    indicators: new Map([
      ['000001', { code: '000001', npTtm: 50e10, revenueTtm: null, roeTtm: 25, npReportYoy: null, revReportYoy: null, dpsTtm: null, payoutTtm: null, divYield: null, latestReport: '2026-09-30', updatedAt: 0 }],
    ]),
    boards: new Map(),
    swLoaded: false,
  })
  const opts = { excludeSuspended: false, excludeNew: false, newDays: 365 }

  it('区分“没有数据”和“不在范围内”', () => {
    const c = { ...emptyConditions(), ranges: { roe: { lo: 30, hi: null } } }
    expect(runFilter(snap, c, opts).rows.length).toBe(0)
    expect(explainConditions(snap, c, opts)).toEqual([{ field: 'roe', missing: 2, outOfRange: 1 }])
  })

  it('只看一个条件时，其余条件保持生效', () => {
    const c = { ...emptyConditions(), ranges: { peTtm: { lo: null, hi: 15 }, roe: { lo: 30, hi: null } } }
    expect(runFilter(snap, c, opts).rows.length).toBe(0)
    // PE ≤ 15 只剩 000001，它有 ROE 数据但 ROE 25 低于 30
    expect(explainConditions(snap, c, opts)[1]).toEqual({ field: 'roe', missing: 0, outOfRange: 1 })
  })

  it('没有生效的数值条件时返回空数组', () => {
    expect(explainConditions(snap, emptyConditions(), opts)).toEqual([])
  })
})
