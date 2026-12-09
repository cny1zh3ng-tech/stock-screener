import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DataSourceError,
  FAST_BATCH_GAP_MS,
  MARKET_PAGE_GAP_MAX_MS,
  MARKET_PAGE_GAP_MIN_MS,
  deriveBoard,
  fetchAllMarketPages,
  fetchFastQuotes,
  fetchMarketQuotesPage,
  getJson,
  parseFastQuotes,
  parseMarketPage,
  setQuoteCooldownUntil,
} from './sources/eastmoney'

describe('东财适配层解析（样本响应）', () => {
  it('解析全市场行情单页，转换为整数价格与领域模型', () => {
    const page = parseMarketPage({
      rc: 0,
      data: {
        total: 2,
        diff: [
          { f2: 1688.0, f3: 2.14, f8: 0.21, f10: 0.98, f12: '600519', f13: 1, f14: '贵州茅台', f18: 1652.6, f20: 2118000000000, f24: 8.4, f26: 20010827, f100: '酿酒行业', f102: '贵州板块', f103: '白酒,消费龙头', f115: 24.1 },
          { f2: '-', f3: '-', f8: '-', f10: '-', f12: '000001', f13: 0, f14: '平安银行', f18: 10.5, f20: null, f24: null, f26: 19910403, f100: '银行', f102: '广东板块', f103: '', f115: '-' },
        ],
      },
    })
    expect(page.total).toBe(2)
    const moutai = page.items[0]
    expect(moutai.stock).toMatchObject({ code: '600519', market: 1, name: '贵州茅台', isSt: false, listDate: '2001-08-27', board: 1 })
    expect(moutai.price).toBe(16880000)
    expect(moutai.prevClose).toBe(16526000)
    expect(moutai.region).toBe('贵州')
    expect(moutai.concepts).toEqual(['白酒', '消费龙头'])
    expect(moutai.emIndustry).toBe('酿酒行业')
    const pingan = page.items[1]
    expect(pingan.price).toBeNull()
    expect(pingan.suspended).toBe(true)
    expect(pingan.peTtm).toBeNull()
    expect(pingan.stock.listDate).toBe('1991-04-03')
  })

  it('响应缺少字段时抛出带接口名的错误，不写入脏数据', () => {
    expect(() => parseMarketPage({ rc: 0, data: {} })).toThrow(DataSourceError)
    expect(() => parseMarketPage({ rc: 0, data: { diff: 'x' } } as unknown as Parameters<typeof parseMarketPage>[0])).toThrow(/clist/)
    expect(() => parseFastQuotes({ rc: 0 })).toThrow(/ulist/)
  })

  it('解析快路径行情', () => {
    const list = parseFastQuotes({ rc: 0, data: { diff: [{ f2: 48.2, f3: -0.62, f12: '601318', f18: 48.5, f20: 440000000000, f115: 9.8 }] } })
    expect(list[0]).toMatchObject({ code: '601318', price: 482000, prevClose: 485000, changePct: -0.62, totalMv: 440000000000, peTtm: 9.8, suspended: false })
  })

  it('按代码推导板块', () => {
    expect(deriveBoard('600519')).toBe(1)
    expect(deriveBoard('000001')).toBe(2)
    expect(deriveBoard('300750')).toBe(3)
    expect(deriveBoard('688981')).toBe(4)
    expect(deriveBoard('830799')).toBe(5)
    expect(deriveBoard('920002')).toBe(5)
  })
})

const noWait = async () => {}
const JSON_HEADERS = { status: 200, headers: { 'Content-Type': 'application/json' } }
const row = (code: string, price = 10) => ({ f2: price, f3: 1.5, f12: code, f18: 9.8, f20: 1e10, f115: 12.3 })
const stock = (code: string, market = 1) => ({ code, market: market as 1 | 0, name: code, isSt: false, listDate: null, board: 1 })

afterEach(() => {
  vi.unstubAllGlobals()
  setQuoteCooldownUntil(0)
})

describe('东财适配层：请求节奏与重试规则', () => {
  it('全市场分页串行请求，页间等待 600–900 毫秒，全部成功后返回', async () => {
    const calls: number[] = []
    const waits: number[] = []
    const pages = [1, 2, 3]
    const res = await fetchAllMarketPages({
      wait: async (ms) => {
        waits.push(ms)
      },
      random: () => 0.5,
      onPage: () => undefined,
      fetchPage: async (page) => {
        calls.push(page)
        return { items: [], total: 300 }
      },
    })
    expect(calls).toEqual(pages)
    expect(waits).toHaveLength(2)
    expect(waits[0]).toBeGreaterThanOrEqual(MARKET_PAGE_GAP_MIN_MS)
    expect(waits[0]).toBeLessThanOrEqual(MARKET_PAGE_GAP_MAX_MS)
    expect(res.total).toBe(300)
    await fetchAllMarketPages({ wait: async (ms) => {
          waits.push(ms)
        }, random: () => 0, fetchPage: async () => ({ items: [], total: 300 }) })
    expect(waits[2]).toBe(MARKET_PAGE_GAP_MIN_MS)
    await fetchAllMarketPages({ wait: async (ms) => {
          waits.push(ms)
        }, random: () => 1, fetchPage: async () => ({ items: [], total: 300 }) })
    expect(waits[4]).toBe(MARKET_PAGE_GAP_MAX_MS)
  })

  it('串行分页中途连接被断开：立即停止，不请求后续页，也不返回部分数据', async () => {
    const calls: number[] = []
    const onPage = vi.fn()
    const dropped = new DataSourceError('clist', '网络请求失败', 'network')
    await expect(
      fetchAllMarketPages({
        wait: noWait,
        onPage,
        fetchPage: async (page) => {
          calls.push(page)
          if (page === 3) throw dropped
          return { items: [], total: 600 }
        },
      }),
    ).rejects.toBe(dropped)
    expect(calls).toEqual([1, 2, 3])
    expect(onPage).toHaveBeenCalledTimes(2)
  })

  it('连接被断开不重试：fetch 只调用一次；HTTP 5xx 重试 1 次；HTTP 4xx 不重试', async () => {
    const dropped = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', dropped)
    await expect(getJson('clist', 'https://example.invalid/a', { retryWaitMs: 1 })).rejects.toMatchObject({ kind: 'network' })
    expect(dropped).toHaveBeenCalledTimes(1)

    const badGateway = vi.fn(async () => new Response('x', { status: 502 }))
    vi.stubGlobal('fetch', badGateway)
    await expect(getJson('clist', 'https://example.invalid/b', { retryWaitMs: 1 })).rejects.toMatchObject({ kind: 'http', status: 502 })
    expect(badGateway).toHaveBeenCalledTimes(2)

    const notFound = vi.fn(async () => new Response('x', { status: 404 }))
    vi.stubGlobal('fetch', notFound)
    await expect(getJson('clist', 'https://example.invalid/c', { retryWaitMs: 1 })).rejects.toMatchObject({ kind: 'http', status: 404 })
    expect(notFound).toHaveBeenCalledTimes(1)
  })

  it('冷却期内不发起全市场行情和快路径列表请求，快路径返回 fallback 交由备用来源', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response('{}', JSON_HEADERS))
    vi.stubGlobal('fetch', fetchMock)
    setQuoteCooldownUntil(Date.now() + 60_000)
    await expect(fetchMarketQuotesPage(1)).rejects.toMatchObject({ kind: 'cooldown' })
    expect(fetchMock).not.toHaveBeenCalled()

    // 冷却期内快路径不请求东方财富，直接返回 fallback（调用方改用腾讯）
    expect(await fetchFastQuotes([stock('000001', 0), stock('600519')], { wait: noWait })).toEqual({ quotes: [], fallback: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('东财适配层：快路径 ulist 与备用来源的衔接', () => {
  it('ulist 连接被断开：不再请求东方财富，返回 fallback（调用方改用腾讯）', async () => {
    const paths: string[] = []
    const waits: number[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      paths.push(new URL(url).pathname)
      throw new TypeError('Failed to fetch')
    })
    const stocks = Array.from({ length: 3 }, (_, i) => stock(`60000${i}`))
    expect(await fetchFastQuotes(stocks, { wait: async (ms) => {
      waits.push(ms)
    } })).toEqual({ quotes: [], fallback: true })
    expect(paths).toEqual(['/api/qt/ulist.np/get'])
    expect(waits).toEqual([])
  })

  it('超过 200 只分批请求，批间等待不少于 600 毫秒', async () => {
    const waits: number[] = []
    const paths: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      paths.push(new URL(url).pathname)
      const codes = (new URL(url).searchParams.get('secids') ?? '').split(',')
      return new Response(JSON.stringify({ rc: 0, data: { diff: codes.map((c) => row(c.split('.')[1])) } }), JSON_HEADERS)
    })
    const stocks = Array.from({ length: 201 }, (_, i) => stock(String(600000 + i)))
    const res = await fetchFastQuotes(stocks, { wait: async (ms) => {
      waits.push(ms)
    } })
    expect(paths).toHaveLength(2)
    expect(res.fallback).toBe(false)
    expect(res.quotes).toHaveLength(201)
    expect(waits).toEqual([FAST_BATCH_GAP_MS])
  })

  it('ulist 正常时返回行情；HTTP 异常直接抛出，不降级', async () => {
    const paths: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      paths.push(new URL(url).pathname)
      return new Response(JSON.stringify({ rc: 0, data: { diff: [row('600519')] } }), JSON_HEADERS)
    })
    const ok = await fetchFastQuotes([stock('600519')], { wait: noWait })
    expect(ok).toEqual({ quotes: [{ code: '600519', price: 100000, prevClose: 98000, changePct: 1.5, totalMv: 1e10, peTtm: 12.3, suspended: false }], fallback: false })
    expect(paths).toEqual(['/api/qt/ulist.np/get'])

    vi.stubGlobal('fetch', async () => new Response('x', { status: 403 }))
    await expect(fetchFastQuotes([stock('600519')], { wait: noWait })).rejects.toMatchObject({ kind: 'http' })
  })
})
