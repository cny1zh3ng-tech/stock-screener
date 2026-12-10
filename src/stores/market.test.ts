/**
 * 行情同步状态机（store 层）：
 * - 东方财富串行分页中途连接被断开 → 立即停止、不写入、保留旧数据、进入冷却，本轮改用腾讯完成；
 * - 冷却期内不请求东方财富（clist、ulist），全市场行情与自选行情都走腾讯；
 * - 腾讯请求失败时保留旧数据并提示，不回到东方财富重试；
 * - 手动重试在 30 分钟内最多对东方财富放行一次。
 * 数据库与静态数据包用 mock 替代，fetch 用桩函数按 URL 返回数据。
 * 腾讯响应桩只用 ASCII 字符（GBK 与 ASCII 的编码相同），按请求的代码逐只生成一行。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Quote, StockBasic } from '../types'
import type { Repository } from '../data/repository'

const fetchMock = vi.fn()

vi.mock('../data/db', () => ({
  db: { watchlist: { toArray: async () => [{ code: '600519' }] }, trade: { toArray: async () => [] } },
  logError: vi.fn(async () => undefined),
  logPerf: vi.fn(async () => undefined),
  loadSettings: async () => ({}),
  saveSettings: async () => undefined,
}))

const repo = vi.hoisted(() => {
  const fn = <A extends unknown[]>() => vi.fn(async (..._args: A) => undefined)
  return {
    loadBundle: vi.fn(),
    allFinQuarters: vi.fn(async () => []),
    replaceMarket: fn<[unknown[], number, string]>(),
    mergeFastQuotes: fn<[unknown[], number, string]>(),
    setMarketSyncError: vi.fn(async () => undefined),
    setQuoteCooldown: fn<[number, number]>(),
    putFinQuarters: fn(),
    allFinStatements: vi.fn(async () => []),
    putFinStatements: fn(),
    setStatementSyncDate: fn(),
    putIndicators: fn(),
    setFinanceSync: fn(),
    applySwIndustry: fn(),
    applyCalendar: fn(),
    applyDividends: fn(),
  }
})

// 腾讯行情合并成全市场行情行的方法是纯函数，用真实实现；其余读写本地库的方法用桩
vi.mock('../data/repository', async () => {
  const actual = await vi.importActual<typeof import('../data/repository')>('../data/repository')
  return {
    Repository: class {
      constructor() {
        Object.assign(this, repo)
      }
      mergeTencentMarketRows = actual.Repository.prototype.mergeTencentMarketRows
    },
  }
})

/** 静态股票清单：首次安装且东方财富不可用时，腾讯行情按这份清单取股票 */
const STATIC_STOCKS = { version: 'test', items: Array.from({ length: MARKET_PAGE_SIZE * 3 }, (_, i) => ({ code: String(600000 + i), market: 1 as const, name: `股票${i}` })) }

vi.mock('../data/sources/staticPack', () => ({
  fetchStaticManifest: async () => null,
  downloadStaticPack: async () => ({}),
  fetchStaticStockList: async () => STATIC_STOCKS,
  toBoardInfoRows: () => [],
  toDividendRecords: () => [],
}))

import { useMarketStore } from './market'
import { MARKET_PAGE_SIZE, QUOTE_COOLDOWN_MS, setQuoteCooldownUntil } from '../data/sources/eastmoney'
import { todayString } from '../core/money'

const HEADERS = { status: 200, headers: { 'Content-Type': 'application/json' } }
const MOUTAI: StockBasic = { code: '600519', market: 1, name: '贵州茅台', isSt: false, listDate: '2001-08-27', board: 1 }
const OLD_QUOTE: Quote = { code: '600519', price: 15000000, prevClose: 14900000, changePct: 0.67, turnoverRate: null, volumeRatio: null, chg60d: null, totalMv: 1.8e12, peTtm: 22, suspended: false }
/** 腾讯桩响应解析后的行情 */
const TX_QUOTE = { code: '600519', price: 100000, prevClose: 98000, changePct: 2.04, totalMv: 50100000000, peTtm: 12, suspended: false }

function txLine(code: string): string {
  const f = new Array(54).fill('')
  f[1] = `name${code}`
  f[2] = code
  f[3] = '10.00'
  f[4] = '9.80'
  f[5] = '10.00'
  f[6] = '100'
  f[30] = '20261209103000'
  f[31] = '0.20'
  f[32] = '2.04'
  f[38] = '0.50'
  f[39] = '12.00'
  f[45] = '501.00'
  f[49] = '1.20'
  return `v_sh${code}="${f.join('~')}~";`
}

/** 按接口返回桩数据；failClistPage 指定的页码模拟“连接被断开”（fetch 抛 TypeError）；failStatements 模拟数据中心对三大报表返回“数据为空” */
function installFetch(
  options: { total?: number; failClistPage?: number | null; ulistDropped?: boolean; tencentDropped?: boolean; tencentSkip?: string; failStatements?: boolean } = {},
) {
  const { total = MARKET_PAGE_SIZE * 3, failClistPage = null, ulistDropped = false, tencentDropped = false, tencentSkip = '', failStatements = false } = options
  const clist = (page: number) => {
    const start = (page - 1) * MARKET_PAGE_SIZE
    const diff = Array.from({ length: Math.max(0, Math.min(MARKET_PAGE_SIZE, total - start)) }, (_, i) => ({
      f2: 10 + (start + i) / 100,
      f3: 1.2,
      f12: String(600000 + start + i),
      f13: 1,
      f14: `股票${start + i}`,
      f18: 9.9,
      f20: 5e9,
      f115: 15,
    }))
    return { rc: 0, data: { total, diff } }
  }
  fetchMock.mockImplementation(async (url: string) => {
    const u = new URL(url)
    if (u.host === 'qt.gtimg.cn') {
      if (tencentDropped) throw new TypeError('Failed to fetch')
      const codes = u.pathname.replace(/^\/q=/, '').split(',').map((s) => s.slice(2)).filter((c) => c !== tencentSkip) // tencentSkip：模拟腾讯没有这只股票
      return new Response(new TextEncoder().encode(codes.map(txLine).join('\n')), { status: 200 })
    }
    if (u.pathname.includes('/clist/get')) {
      const page = Number(u.searchParams.get('pn'))
      if (page === failClistPage) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify(clist(page)), HEADERS)
    }
    if (u.pathname.includes('/ulist.np/get')) {
      if (ulistDropped) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ rc: 0, data: { diff: [{ f2: 1511.5, f3: 0.63, f12: '600519', f18: 1502, f20: 1.889e12, f115: 23 }] } }), HEADERS)
    }
    // 季度财务与三大报表共用这个入口；三大报表的行需要带 SECUCODE 才会被识别为 A 股
    if (u.pathname.includes('/api/data/v1/get')) {
      if (failStatements && String(u.searchParams.get('reportName')).startsWith('RPT_F10_FINANCE')) {
        return new Response(JSON.stringify({ success: false, message: '返回数据为空', code: 9201 }), HEADERS)
      }
      return new Response(JSON.stringify({ success: true, result: { pages: 1, count: 1, data: [{ SECURITY_CODE: '600519', SECUCODE: '600519.SH', TOTAL_ASSETS: 1e12, NETCASH_OPERATE: 2e10, REPORTDATE: '2026-09-30 00:00:00', TOTAL_OPERATE_INCOME: 1e11, PARENT_NETPROFIT: 1e10, WEIGHTAVG_ROE: 20, BPS: 100, BASIC_EPS: 8, NOTICE_DATE: '2026-10-25 00:00:00', DATEMMDD: '09-30' }] } }), HEADERS)
    }
    throw new TypeError('Failed to fetch')
  })
}

function requests(pattern: RegExp): number {
  return fetchMock.mock.calls.filter((c) => pattern.test(String(c[0]))).length
}

function emptyBundle(): Awaited<ReturnType<Repository['loadBundle']>> {
  return {
    stocks: new Map(),
    quotes: new Map(),
    indicators: new Map(),
    boards: new Map(),
    dividends: new Map(),
    finCount: 0,
    latestReport: null,
    quoteTime: null,
    quoteSource: null,
    financeSyncDate: null,
    swVersion: null,
    calendar: null,
    calendarVersion: null,
    dividendVersion: null,
    dividendGeneratedAt: null,
    lastMarketSyncError: null,
    lastMarketSyncErrorSource: null,
    quoteCooldownUntil: 0,
    quoteManualRetryAt: 0,
  } as Awaited<ReturnType<Repository['loadBundle']>>
}

let market: ReturnType<typeof useMarketStore>

beforeEach(async () => {
  setActivePinia(createPinia())
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  Object.values(repo).forEach((m) => m.mockClear())
})

afterEach(() => {
  market?.stopTimer()
  vi.unstubAllGlobals()
  setQuoteCooldownUntil(0)
})

describe('全市场行情：东方财富失败即停止并保留旧数据，本轮改用腾讯', () => {
  it('第 3 页连接被断开：立即停止 clist，改用腾讯取得全市场行情，并进入 30 分钟冷却', async () => {
    installFetch({ failClistPage: 3 })
    repo.loadBundle.mockResolvedValue(emptyBundle())
    market = useMarketStore()
    await market.init()

    expect(requests(/clist/)).toBe(3)
    // 300 只清单在腾讯的单批上限内：一次请求
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    expect(repo.replaceMarket).toHaveBeenCalledTimes(1)
    expect(repo.replaceMarket.mock.calls[0][0]).toHaveLength(300)
    expect(repo.replaceMarket.mock.calls[0][2]).toBe('tencent')
    expect(market.status).toBe('ready')
    expect(market.error).toBeNull()
    expect(market.quoteSource).toBe('tencent')
    expect(market.quoteSourceLabel).toBe('腾讯')
    expect(market.coolingDown).toBe(true)
    expect(repo.setQuoteCooldown).toHaveBeenCalledWith(expect.any(Number), 0)
    const until = repo.setQuoteCooldown.mock.calls.at(-1)![0] as number
    expect(until - Date.now()).toBeGreaterThan(QUOTE_COOLDOWN_MS - 5000)
    expect(market.sourceNotice).toMatch(/^东方财富暂时限制访问，全市场行情将于 \d{2}:\d{2} 后自动重试；期间行情改用腾讯备用来源$/)
    expect(market.chg60dAvailable).toBe(false)
    expect(market.listDateUnknown).toBe(300)
  })

  it('冷却期内不请求东方财富：全市场刷新整轮走腾讯', async () => {
    installFetch({ failClistPage: 3 })
    repo.loadBundle.mockResolvedValue(emptyBundle())
    market = useMarketStore()
    await market.init()
    const before = fetchMock.mock.calls.length
    expect(await market.refreshMarket(false)).toBe(true)
    expect(await market.refreshMarket(false)).toBe(true)
    expect(await market.ensureMarketFresh()).toBeUndefined()
    expect(requests(/clist/)).toBe(3) // 没有新增
    expect(requests(/ulist/)).toBe(0)
    expect(requests(/qt\.gtimg\.cn/)).toBe(3) // 首次同步 1 次 + 两次刷新 2 次
    expect(fetchMock.mock.calls.length).toBe(before + 2)
    expect(repo.replaceMarket).toHaveBeenCalledTimes(3)
  })

  it('冷却期内刷新时腾讯请求失败：保留旧数据，提示明确，不回到东方财富重试', async () => {
    installFetch({ failClistPage: 3 })
    repo.loadBundle.mockResolvedValue(emptyBundle())
    market = useMarketStore()
    await market.init()
    const priceBefore = market.quoteOf('600000')?.price
    const timeBefore = market.quoteTime

    installFetch({ failClistPage: 3, tencentDropped: true })
    expect(await market.refreshMarket(false)).toBe(false)
    expect(requests(/clist/)).toBe(3) // 没有回到东方财富
    expect(market.quoteOf('600000')?.price).toBe(priceBefore)
    expect(market.quoteTime).toBe(timeBefore)
    expect(market.errorKind).toBe('source')
    expect(market.error).toMatch(/^腾讯备用行情更新失败，全市场行情暂未更新，正在显示 \d{2}:\d{2} 的行情$/)
    expect(repo.replaceMarket).toHaveBeenCalledTimes(1)
  })

  it('已有数据时中途失败：腾讯行情覆盖行情项，旧行情不会被清空', async () => {
    installFetch({ failClistPage: 2 })
    const bundle = emptyBundle()
    bundle.stocks.set('600519', MOUTAI)
    bundle.quotes.set('600519', OLD_QUOTE)
    bundle.quoteTime = 1700000000000
    repo.loadBundle.mockResolvedValue(bundle)
    market = useMarketStore()
    await market.init()

    expect(market.status).toBe('ready')
    expect(await market.refreshMarket(false)).toBe(true)
    expect(requests(/clist/)).toBe(2)
    expect(market.coolingDown).toBe(true)
    expect(market.quoteOf('600519')).toMatchObject({ price: 100000, prevClose: 98000, changePct: 2.04, totalMv: 50100000000, peTtm: 12 })
    expect(market.quoteTime).toBeGreaterThan(1700000000000)
  })
})

describe('冷却期内全市场刷新走腾讯并保留本地已有字段', () => {
  it('腾讯提供的项被覆盖；上市日期、60 日涨幅、东财行业、地域、概念保留本地值，本地没有的保持为空', async () => {
    const bundle = emptyBundle()
    bundle.stocks.set('600519', MOUTAI)
    bundle.quotes.set('600519', { ...OLD_QUOTE, chg60d: 8.4, turnoverRate: 0.9, volumeRatio: 1.5 })
    bundle.boards.set('600519', { code: '600519', swL1: '银行', swL2: null, emIndustry: '银行', region: '广东', concepts: ['高股息', '深股通'] })
    bundle.quoteCooldownUntil = Date.now() + 10 * 60 * 1000
    bundle.quoteSource = 'eastmoney'
    repo.loadBundle.mockResolvedValue(bundle)
    installFetch({ total: 1 })
    market = useMarketStore()
    await market.init()
    expect(market.coolingDown).toBe(true)
    expect(market.quoteSource).toBe('eastmoney')

    expect(await market.refreshMarket(false)).toBe(true)
    expect(requests(/clist/)).toBe(0)
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    const rows = repo.replaceMarket.mock.calls[0][0] as Array<Record<string, unknown>>
    expect(rows).toHaveLength(1)
    expect(rows[0].stock).toEqual(MOUTAI)
    expect(rows[0]).toMatchObject({ emIndustry: '银行', region: '广东', concepts: ['高股息', '深股通'], chg60d: 8.4 })
    expect(market.quoteOf('600519')).toMatchObject({ price: 100000, chg60d: 8.4, turnoverRate: 0.5, volumeRatio: 1.2 })
    expect(market.quoteSource).toBe('tencent')
    expect(repo.replaceMarket.mock.calls[0][2]).toBe('tencent')
    expect(market.chg60dAvailable).toBe(true)
    expect(market.listDateUnknown).toBe(0)
  })

  it('首次安装（本地没有股票）：清单取静态数据包 stock_list.json，腾讯没有的数据项为空而不是估算值', async () => {
    installFetch({ failClistPage: 1 })
    repo.loadBundle.mockResolvedValue({ ...emptyBundle(), quoteCooldownUntil: Date.now() + 10 * 60 * 1000 })
    market = useMarketStore()
    await market.init()
    expect(requests(/clist/)).toBe(0)
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    const rows = repo.replaceMarket.mock.calls[0][0] as Array<Record<string, unknown>>
    expect(rows).toHaveLength(STATIC_STOCKS.items.length)
    expect(rows[0]).toMatchObject({ price: 100000, prevClose: 98000, changePct: 2.04, turnoverRate: 0.5, volumeRatio: 1.2, peTtm: 12, totalMv: 50100000000, suspended: false })
    // 腾讯没有的数据项保持为空，不做估算
    expect(rows[0]).toMatchObject({ chg60d: null, emIndustry: null, region: null, concepts: [], suspended: false })
    expect(rows[0].stock).toEqual({ code: '600000', market: 1, name: '股票0', isSt: false, listDate: null, board: 1 })
    expect(market.status).toBe('ready')
    expect(market.quoteSource).toBe('tencent')
  })

})

describe('冷却期的手动重试', () => {
  it('30 分钟内对东方财富最多放行一次：第二次点击不再请求 clist，改用腾讯完成更新', async () => {
    installFetch({ failClistPage: 1 })
    repo.loadBundle.mockResolvedValue(emptyBundle())
    market = useMarketStore()
    await market.init()
    expect(market.coolingDown).toBe(true)

    expect(await market.refreshMarket(true)).toBe(true)
    expect(requests(/clist/)).toBe(2) // 首次同步 1 次 + 手动重试 1 次
    expect(requests(/qt\.gtimg\.cn/)).toBe(2)
    expect(market.manualRetryAvailable).toBe(false)
    expect(market.error).toBeNull()

    expect(await market.refreshMarket(true)).toBe(true)
    expect(requests(/clist/)).toBe(2)
    expect(requests(/qt\.gtimg\.cn/)).toBe(3)
    expect(repo.setQuoteCooldown).toHaveBeenLastCalledWith(expect.any(Number), expect.any(Number))
    expect(repo.setQuoteCooldown.mock.calls.at(-1)![1]).toBeGreaterThan(0)
  })

  it('重启后冷却状态从本地恢复，到期后清除', async () => {
    installFetch()
    const bundle = emptyBundle()
    bundle.quoteCooldownUntil = Date.now() + 10 * 60 * 1000
    bundle.lastMarketSyncError = '数据源暂时限制访问，将于 10:30 后自动重试，全市场行情暂不更新'
    repo.loadBundle.mockResolvedValue(bundle)
    market = useMarketStore()
    await market.init()
    expect(market.coolingDown).toBe(true)
    // 冷却期内首次同步改用腾讯并成功：不再显示“冷却中”的错误页，但来源标明是腾讯
    expect(requests(/clist/)).toBe(0)
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    expect(market.status).toBe('ready')
    expect(market.error).toBeNull()
    expect(market.quoteSource).toBe('tencent')
    market.stopTimer()

    setActivePinia(createPinia())
    repo.loadBundle.mockResolvedValue({ ...emptyBundle(), quoteCooldownUntil: Date.now() - 1000 })
    market = useMarketStore()
    await market.init()
    expect(market.coolingDown).toBe(false)
    expect(repo.setQuoteCooldown).toHaveBeenCalledWith(0, 0)
    expect(requests(/clist/)).toBe(3)
  })
})

describe('快路径回退到腾讯', () => {
  beforeEach(async () => {
    installFetch({ ulistDropped: true })
    const bundle = emptyBundle()
    bundle.stocks.set('600519', MOUTAI)
    bundle.stocks.set('600000', { ...MOUTAI, code: '600000', name: '浦发银行' })
    bundle.quotes.set('600519', OLD_QUOTE)
    bundle.quoteTime = 1700000000000
    repo.loadBundle.mockResolvedValue(bundle)
    market = useMarketStore()
    await market.init()
    expect(market.status).toBe('ready')
  })

  it('ulist 失败后改用腾讯（一次请求），行情正常更新，并进入冷却', async () => {
    expect(await market.refreshFast()).toBe(true)
    expect(requests(/ulist/)).toBe(1)
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    expect(market.error).toBeNull()
    expect(market.quoteOf('600519')).toMatchObject(TX_QUOTE)
    expect(repo.mergeFastQuotes.mock.calls[0][0]).toEqual([TX_QUOTE])
    expect(repo.mergeFastQuotes.mock.calls[0][2]).toBe('tencent')
    expect(market.quoteSource).toBe('tencent')
    expect(market.quoteTime).toBeGreaterThan(1700000000000)
    expect(market.coolingDown).toBe(true)
    expect(market.sourceNotice).toMatch(/^东方财富暂时限制访问，全市场行情将于 \d{2}:\d{2} 后自动重试；期间行情改用腾讯备用来源$/)
  })

  it('冷却期内再次刷新：不请求东方财富，只请求腾讯', async () => {
    // 第一次刷新：ulist 被断开 → 腾讯，并进入冷却
    expect(await market.refreshFast()).toBe(true)
    expect(requests(/ulist/)).toBe(1)
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    // 第二次刷新（冷却中）：不再请求 ulist
    expect(await market.refreshFast()).toBe(true)
    expect(requests(/ulist/)).toBe(1)
    expect(requests(/qt\.gtimg\.cn/)).toBe(2)
  })

  it('腾讯请求也被断开：保留旧行情并明确提示，不回到东方财富重试', async () => {
    installFetch({ ulistDropped: true, tencentDropped: true })
    expect(await market.refreshFast()).toBe(false)
    expect(requests(/ulist/)).toBe(1)
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    expect(market.errorKind).toBe('source')
    expect(market.error).toMatch(/^腾讯备用行情更新失败，自选与持仓行情暂未更新，正在显示 \d{2}:\d{2} 的行情$/)
    expect(market.quoteOf('600519')?.price).toBe(OLD_QUOTE.price)
    expect(market.quoteTime).toBe(1700000000000)
    expect(repo.mergeFastQuotes).not.toHaveBeenCalled()
  })

  it('腾讯未返回部分股票：未返回的沿用旧行情，并提示数量', async () => {
    installFetch({ ulistDropped: true, tencentSkip: '600000' })
    expect(await market.refreshFast(['600519', '600000'])).toBe(true)
    expect(requests(/qt\.gtimg\.cn/)).toBe(1)
    expect(market.sourceNotice).toContain('腾讯备用行情未返回 1 只自选或持仓股票，沿用上次数据')
    expect(market.quoteOf('600519')).toMatchObject(TX_QUOTE)
    expect(repo.mergeFastQuotes.mock.calls[0][0]).toEqual([TX_QUOTE])
  })
})

describe('启动时的同步顺序与失败分类', () => {
  it('首次同步：季度财务先于全市场行情；HTTP 异常归类为数据源异常', async () => {
    installFetch()
    repo.loadBundle.mockResolvedValue(emptyBundle())
    market = useMarketStore()
    await market.init()
    const paths = fetchMock.mock.calls.map((c) => new URL(String(c[0])).pathname)
    // 静态数据包 → 8 个报告期的季度财务 + 6 个报告期 × 3 张报表（数据中心，共 8 + 18 = 26 次）→ 全市场行情（行情列表）依次进行，没有交错
    const firstFin = paths.indexOf('/api/data/v1/get')
    const lastFin = paths.lastIndexOf('/api/data/v1/get')
    const firstClist = paths.indexOf('/api/qt/clist/get')
    expect(firstFin).toBe(0)
    expect(requests(/data\/v1/)).toBe(26)
    expect(lastFin).toBeLessThan(firstClist)
    expect(paths.filter((p) => p === '/api/data/v1/get')).toHaveLength(26)
    expect(requests(/clist/)).toBe(3)
    expect(repo.replaceMarket).toHaveBeenCalledTimes(1)
    expect(repo.replaceMarket.mock.calls[0][0]).toHaveLength(300)
    expect(repo.replaceMarket.mock.calls[0][2]).toBe('eastmoney')
    expect(market.status).toBe('ready')
    expect(market.error).toBeNull()
    expect(market.quoteSource).toBe('eastmoney')
    expect(market.quoteSourceLabel).toBe('东方财富')
  })
})

describe('手动刷新与跨天同步', () => {
  /** 测试环境没有 DOM：用一个最小的 document 代替，让“回到前台”的事件能触发 */
  function stubDocument() {
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  }

  /** 已装好、当天已同步过财务的应用（行情与财务都在，启动时不会重新下载财务） */
  async function bootSyncedApp() {
    installFetch()
    repo.loadBundle.mockResolvedValue(emptyBundle())
    market = useMarketStore()
    await market.init()
    // 只统计启动之后的请求与写入
    fetchMock.mockClear()
    Object.values(repo).forEach((m) => m.mockClear())
  }

  it('主页“刷新”：更新全市场行情；当天财务已同步过，不重复请求', async () => {
    await bootSyncedApp()
    expect(market.finReportDate).toBe('2026-09-30') // 季度财务与三大报表已在本地
    expect(await market.refreshNow()).toBe(true)
    expect(requests(/clist/)).toBe(3)
    expect(requests(/data\/v1/)).toBe(0)
    expect(repo.replaceMarket).toHaveBeenCalledTimes(1)
    expect(repo.replaceMarket.mock.calls[0][2]).toBe('eastmoney')
  })

  it('应用挂起到第二天后回到前台：自动补做当天的季度财务与三大报表同步', async () => {
    // 应用里的“今天”按北京时间计算：用 UTC 时间构造，不受测试机器所在时区影响
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(Date.UTC(2026, 11, 9, 2, 0, 0)) })
    try {
      stubDocument()
      await bootSyncedApp()
      expect(market.financeSyncDate).toBe('2026-12-09')

      vi.setSystemTime(new Date(Date.UTC(2026, 11, 10, 1, 30, 0)))
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(market.financeSyncDate).toBe('2026-12-10'), { timeout: 5000 })
      // 最近 2 个报告期：季度财务 2 次 + 三大报表 2 × 3 次
      expect(requests(/data\/v1/)).toBe(8)
      expect(repo.setStatementSyncDate).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('同一天内回到前台：财务不重复同步', async () => {
    stubDocument()
    await bootSyncedApp()
    document.dispatchEvent(new Event('visibilitychange'))
    await new Promise((r) => setTimeout(r, 200))
    expect(requests(/data\/v1/)).toBe(0)
  })

  it('三大报表同步失败：不中断整次同步，给出提示，点“刷新”时重试并补上', async () => {
    installFetch({ failStatements: true })
    repo.loadBundle.mockResolvedValue(emptyBundle())
    market = useMarketStore()
    await market.init()
    // 季度财务照常写入，全市场行情也照常取得；只有报表没有更新
    expect(market.status).toBe('ready')
    expect(repo.putFinQuarters).toHaveBeenCalled()
    expect(repo.putFinStatements).not.toHaveBeenCalled()
    expect(market.lastFinanceError).toMatch(/^财务报表更新失败/)
    expect(market.financeSyncDate).toBe(todayString())

    fetchMock.mockClear()
    installFetch()
    expect(await market.refreshNow()).toBe(true)
    expect(repo.putFinStatements).toHaveBeenCalledTimes(6) // 首次安装需要 6 个报告期
    expect(market.lastFinanceError).toBeNull()
  })
})
