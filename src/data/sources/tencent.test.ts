/**
 * 腾讯行情适配层的单元测试。测试输入是 2026-12-09 10:22（北交所无成交样本为 10:23）真实请求得到的响应，
 * 经 GBK 解码后的文本原样以转义字符串写入（每只股票一行），不是手工构造的样本。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TENCENT_BATCH_GAP_MS,
  TENCENT_BATCH_SIZE,
  fetchTencentFastQuotes,
  fetchTencentMarketQuotes,
  fetchTencentText,
  parseTencentFastQuotes,
  parseTencentMarketQuotes,
  tencentBatchUrl,
  tencentSymbol,
} from './tencent'
import { DataSourceError } from './eastmoney'

const LINE_600519 = "v_sh600519=\"1~贵州茅台~600519~1516.00~1502.00~1510.00~10132~5267~4860~1516.00~5~1515.90~1~1515.81~1~1515.78~1~1515.70~3~1516.33~6~1516.51~3~1516.78~1~1516.80~4~1516.90~1~~20261209102234~14.00~0.93~1518.92~1503.10~1516.00/10132/1532734324~10132~153273~0.08~23.07~~1518.92~1503.10~1.05~18951.24~18951.24~6.99~1652.20~1351.80~1.09~-4~1512.77~22.05~23.02~~~-0.09~153273.4324~0.0000~0~   A~GP-A~12.37~2.31~3.43~30.29~26.74~1539.98~1151.01~2.79~8.11~15.79~1250081601~1250081601~-15.38~4.05~1250081601~~~12.38~0.10~~CNY~0~___D__F__N~1515.00~31~\";"
const LINE_000001 = "v_sz000001=\"51~平安银行~000001~12.08~12.19~12.16~677603~204916~472668~12.07~576~12.06~2460~12.05~2032~12.04~3323~12.03~3357~12.08~6951~12.09~5064~12.10~5671~12.11~5133~12.12~3994~~20261209102236~-0.11~-0.90~12.20~11.93~12.08/677603/814616562~677603~81462~0.35~5.39~~12.20~11.93~2.21~2344.21~2344.23~0.49~13.41~10.97~2.41~-15065~12.02~4.49~5.50~~~0.02~81461.6562~0.0000~0~   A~GP-A~11.84~-0.25~5.04~7.81~0.73~12.51~9.74~-2.58~3.16~4.76~19405684991~19405918198~-39.07~15.92~19405684991~~~11.63~0.08~~CNY~0~~12.15~-8665~\";"
const LINE_920002 = "v_bj920002=\"62~万达轴承~920002~44.86~44.32~43.81~4638~2670~1968~44.86~10~44.84~1~44.82~8~44.81~15~44.80~97~44.95~2~45.10~2~45.14~1~45.16~13~45.20~1~~20261209102228~0.54~1.22~45.35~43.65~44.86/4638/20816820~4638~2081.68~1.04~40.42~~45.35~43.65~3.84~20.01~28.58~3.69~57.61~31.03~1.95~112~44.88~38.46~45.60~~~~2081.6820~0.0000~0~ ~GP~-42.68~-5.86~0.00~9.06~8.19~83.39~39.94~5.43~-11.13~-15.20~44597153~63704155~74.67~-28.29~44597153~~~-38.88~-0.22~~CNY~1~NBFND~0.00~0\";"
/** bj810011（优机定转）：当天没有成交，腾讯仍给出昨收作为现价 */
const LINE_810011 = "v_bj810011=\"62~优机定转~810011~99.800~99.800~0.000~0~0~0~0.000~0~0.000~0~0.000~0~0.000~0~0.000~0~0.000~0~0.000~0~0.000~0~0.000~0~0.000~0~~20261209102304~0.000~0.00~0.000~0.000~99.800/0/0~0~0.00~~~~0.000~0.000~0.00~~~0.00~-1~-1~0.00~0~99.800~~~~~~0.0000~0.0000~0~ ~~~~~~~~~~~~~~~~~~~~0.00~~CNY~0~~0.000~0\";"
/** 同一批真实响应的 GBK 原始字节（Base64），用于验证浏览器端的解码方式 */
const REAL_GBK_B64 = 'dl9zaDYwMDUxOT0iMX6589bdw6nMqH42MDA1MTl+MTUxNi4wMH4xNTAyLjAwfjE1MTAuMDB+MTAxMzJ+NTI2N340ODYwfjE1MTYuMDB+NX4xNTE1LjkwfjF+MTUxNS44MX4xfjE1MTUuNzh+MX4xNTE1LjcwfjN+MTUxNi4zM342fjE1MTYuNTF+M34xNTE2Ljc4fjF+MTUxNi44MH40fjE1MTYuOTB+MX5+MjAyNjEyMDkxMDIyMzR+MTQuMDB+MC45M34xNTE4LjkyfjE1MDMuMTB+MTUxNi4wMC8xMDEzMi8xNTMyNzM0MzI0fjEwMTMyfjE1MzI3M34wLjA4fjIzLjA3fn4xNTE4LjkyfjE1MDMuMTB+MS4wNX4xODk1MS4yNH4xODk1MS4yNH42Ljk5fjE2NTIuMjB+MTM1MS44MH4xLjA5fi00fjE1MTIuNzd+MjIuMDV+MjMuMDJ+fn4tMC4wOX4xNTMyNzMuNDMyNH4wLjAwMDB+MH4gICBBfkdQLUF+MTIuMzd+Mi4zMX4zLjQzfjMwLjI5fjI2Ljc0fjE1MzkuOTh+MTE1MS4wMX4yLjc5fjguMTF+MTUuNzl+MTI1MDA4MTYwMX4xMjUwMDgxNjAxfi0xNS4zOH40LjA1fjEyNTAwODE2MDF+fn4xMi4zOH4wLjEwfn5DTll+MH5fX19EX19GX19OfjE1MTUuMDB+MzF+IjsKdl9zejAwMDAwMT0iNTF+xr2wstL40NB+MDAwMDAxfjEyLjA4fjEyLjE5fjEyLjE2fjY3NzYwM34yMDQ5MTZ+NDcyNjY4fjEyLjA3fjU3Nn4xMi4wNn4yNDYwfjEyLjA1fjIwMzJ+MTIuMDR+MzMyM34xMi4wM34zMzU3fjEyLjA4fjY5NTF+MTIuMDl+NTA2NH4xMi4xMH41NjcxfjEyLjExfjUxMzN+MTIuMTJ+Mzk5NH5+MjAyNjEyMDkxMDIyMzZ+LTAuMTF+LTAuOTB+MTIuMjB+MTEuOTN+MTIuMDgvNjc3NjAzLzgxNDYxNjU2Mn42Nzc2MDN+ODE0NjJ+MC4zNX41LjM5fn4xMi4yMH4xMS45M34yLjIxfjIzNDQuMjF+MjM0NC4yM34wLjQ5fjEzLjQxfjEwLjk3fjIuNDF+LTE1MDY1fjEyLjAyfjQuNDl+NS41MH5+fjAuMDJ+ODE0NjEuNjU2Mn4wLjAwMDB+MH4gICBBfkdQLUF+MTEuODR+LTAuMjV+NS4wNH43LjgxfjAuNzN+MTIuNTF+OS43NH4tMi41OH4zLjE2fjQuNzZ+MTk0MDU2ODQ5OTF+MTk0MDU5MTgxOTh+LTM5LjA3fjE1LjkyfjE5NDA1Njg0OTkxfn5+MTEuNjN+MC4wOH5+Q05ZfjB+fjEyLjE1fi04NjY1fiI7CnZfYmo5MjAwMDI9IjYyfs3ytO/W4bPQfjkyMDAwMn40NC44Nn40NC4zMn40My44MX40NjM4fjI2NzB+MTk2OH40NC44Nn4xMH40NC44NH4xfjQ0Ljgyfjh+NDQuODF+MTV+NDQuODB+OTd+NDQuOTV+Mn40NS4xMH4yfjQ1LjE0fjF+NDUuMTZ+MTN+NDUuMjB+MX5+MjAyNjEyMDkxMDIyMjh+MC41NH4xLjIyfjQ1LjM1fjQzLjY1fjQ0Ljg2LzQ2MzgvMjA4MTY4MjB+NDYzOH4yMDgxLjY4fjEuMDR+NDAuNDJ+fjQ1LjM1fjQzLjY1fjMuODR+MjAuMDF+MjguNTh+My42OX41Ny42MX4zMS4wM34xLjk1fjExMn40NC44OH4zOC40Nn40NS42MH5+fn4yMDgxLjY4MjB+MC4wMDAwfjB+IH5HUH4tNDIuNjh+LTUuODZ+MC4wMH45LjA2fjguMTl+ODMuMzl+MzkuOTR+NS40M34tMTEuMTN+LTE1LjIwfjQ0NTk3MTUzfjYzNzA0MTU1fjc0LjY3fi0yOC4yOX40NDU5NzE1M35+fi0zOC44OH4tMC4yMn5+Q05ZfjF+TkJGTkR+MC4wMH4wIjsK'

const REAL_TEXT = [LINE_600519, LINE_000001, LINE_920002].join('\n') + '\n'

describe('腾讯行情解析（2026-12-09 真实响应）', () => {
  it('快路径：输出与东方财富 FastQuote 完全一致的结构与单位', () => {
    const res = parseTencentFastQuotes(REAL_TEXT, 3)
    expect(res.missing).toBe(0)
    expect(res.items).toEqual([
      { code: '600519', price: 15160000, prevClose: 15020000, changePct: 0.93, totalMv: 1895124000000, peTtm: 23.07, suspended: false },
      { code: '000001', price: 120800, prevClose: 121900, changePct: -0.9, totalMv: 234423000000, peTtm: 5.39, suspended: false },
      { code: '920002', price: 448600, prevClose: 443200, changePct: 1.22, totalMv: 2858000000, peTtm: 40.42, suspended: false },
    ])
  })

  it('全市场：只输出腾讯提供的行情数据项，缺失的股票单独计数', () => {
    const res = parseTencentMarketQuotes(REAL_TEXT, 5)
    expect(res.missing).toBe(2)
    expect(Object.keys(res.items[1]).sort()).toEqual(['changePct', 'code', 'peTtm', 'prevClose', 'price', 'suspended', 'totalMv', 'turnoverRate', 'volumeRatio'])
    expect(res.items[1]).toEqual({
      code: '000001',
      price: 120800,
      prevClose: 121900,
      changePct: -0.9,
      turnoverRate: 0.35,
      volumeRatio: 2.41,
      peTtm: 5.39,
      totalMv: 234423000000,
      suspended: false,
    })
    // 北交所行只有 87 个字段，用到的位置同样可读
    expect(res.items[2]).toMatchObject({ code: '920002', turnoverRate: 1.04, volumeRatio: 1.95, peTtm: 40.42 })
    // 没有估算值：腾讯未给出的数据项不会出现在输出里
    expect(res.items[1]).not.toHaveProperty('chg60d')
    expect(res.items[1]).not.toHaveProperty('listDate')
  })

  it('停牌：现价为 0；或交易时段内今开与成交量都为 0（腾讯仍给出昨收）', () => {
    const [q] = parseTencentMarketQuotes(LINE_810011, 1).items
    expect(q).toEqual({ code: '810011', price: null, prevClose: 998000, changePct: null, turnoverRate: null, volumeRatio: 0, peTtm: null, totalMv: null, suspended: true })

    // 行情时间在开盘前：今开与成交量为 0 是正常状态，不能判为停牌
    const beforeOpen = LINE_810011.replace('20261209102304', '20261209091004')
    expect(parseTencentMarketQuotes(beforeOpen, 1).items[0]).toMatchObject({ price: 998000, changePct: 0, suspended: false })

    const zeroPrice = LINE_000001.replace('~12.08~12.19~', '~0.00~12.19~')
    expect(parseTencentFastQuotes(zeroPrice, 1).items[0]).toEqual({ code: '000001', price: null, prevClose: 121900, changePct: null, totalMv: 234423000000, peTtm: 5.39, suspended: true })
  })

  it('无法识别的代码行被跳过；响应里没有行情时抛出带来源名的错误', () => {
    const res = parseTencentFastQuotes(REAL_TEXT + 'v_pv_none_match="1";' + '\n', 4)
    expect(res.items).toHaveLength(3)
    expect(res.missing).toBe(1)
    expect(() => parseTencentMarketQuotes('v_pv_none_match="1";' + '\n', 2)).toThrow(DataSourceError)
    expect(() => parseTencentMarketQuotes('<html></html>', 2)).toThrow(/tencent/)
  })
})

describe('腾讯行情：代码前缀与请求', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('代码到市场前缀的规则', () => {
    expect(tencentSymbol('600519')).toBe('sh600519')
    expect(tencentSymbol('688981')).toBe('sh688981')
    expect(tencentSymbol('689009')).toBe('sh689009')
    expect(tencentSymbol('510300')).toBe('sh510300')
    expect(tencentSymbol('000001')).toBe('sz000001')
    expect(tencentSymbol('300750')).toBe('sz300750')
    expect(tencentSymbol('200011')).toBe('sz200011')
    expect(tencentSymbol('920002')).toBe('bj920002')
    expect(tencentSymbol('830799')).toBe('bj830799')
    expect(tencentSymbol('430047')).toBe('bj430047')
    expect(tencentBatchUrl(['600519', '000001', '920002'])).toBe('https://qt.gtimg.cn/q=sh600519,sz000001,bj920002')
  })

  it('浏览器端：取 ArrayBuffer 后按 GBK 解码，真实字节解码结果与原始文本一致', async () => {
    const gbk = Buffer.from(REAL_GBK_B64, 'base64')
    // 中文在 GBK 与 UTF-8 下字节不同，确认测试用的确实是 GBK 字节
    expect(gbk.subarray(0, 40).toString('utf8')).not.toContain('贵州茅台')
    const fetchMock = vi.fn(async () => new Response(gbk))
    vi.stubGlobal('fetch', fetchMock)
    const text = await fetchTencentText('https://qt.gtimg.cn/q=sh600519,sz000001,bj920002')
    expect(text).toBe(REAL_TEXT)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('请求失败不重试：连接被断开只请求 1 次，HTTP 异常单独归类', async () => {
    const dropped = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', dropped)
    await expect(fetchTencentText('https://qt.gtimg.cn/q=sh600519')).rejects.toMatchObject({ api: 'tencent', kind: 'network' })
    expect(dropped).toHaveBeenCalledTimes(1)

    const bad = vi.fn(async () => new Response('x', { status: 503 }))
    vi.stubGlobal('fetch', bad)
    await expect(fetchTencentText('https://qt.gtimg.cn/q=sh600519')).rejects.toMatchObject({ api: 'tencent', kind: 'http', status: 503 })
    expect(bad).toHaveBeenCalledTimes(1)
  })

  it('超过单批上限时串行分批：批间等待 1 秒，缺失数量累加，进度逐批回调', async () => {
    const sizes: number[] = []
    const waits: number[] = []
    const pages: Array<[number, number]> = []
    const codes = Array.from({ length: TENCENT_BATCH_SIZE * 2 + 5 }, (_, i) => String(600000 + i))
    const res = await fetchTencentMarketQuotes(codes, {
      wait: async (ms) => {
        waits.push(ms)
      },
      onPage: (done, total) => pages.push([done, total]),
      fetchText: async (url) => {
        const requested = url.split('q=')[1].split(',')
        sizes.push(requested.length)
        // 每批最后一只不返回，模拟腾讯没有这只股票
        return requested
          .slice(0, -1)
          .map((s) => {
            const f = new Array(54).fill('')
            f[1] = '名称'
            f[2] = s.slice(2)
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
            return 'v_' + s + '="' + f.join('~') + '~";'
          })
          .join('\n')
      },
    })
    expect(sizes).toEqual([TENCENT_BATCH_SIZE, TENCENT_BATCH_SIZE, 5])
    expect(waits).toEqual([TENCENT_BATCH_GAP_MS, TENCENT_BATCH_GAP_MS])
    expect(pages).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ])
    expect(res.items).toHaveLength(TENCENT_BATCH_SIZE * 2 + 2)
    expect(res.missing).toBe(3)
    expect(res.items[0]).toMatchObject({ code: '600000', price: 100000, prevClose: 98000, changePct: 2.04, totalMv: 50100000000, peTtm: 12, turnoverRate: 0.5, volumeRatio: 1.2 })
  })

  it('分批中途失败：立即停止，不请求后续批次，也不返回部分数据', async () => {
    const fetchText = vi.fn(async () => LINE_600519)
    fetchText.mockImplementationOnce(async () => LINE_600519).mockImplementationOnce(async () => {
      throw new DataSourceError('tencent', '网络请求失败', 'network')
    })
    const onPage = vi.fn()
    const codes = Array.from({ length: TENCENT_BATCH_SIZE + 1 }, (_, i) => String(600000 + i))
    await expect(fetchTencentMarketQuotes(codes, { wait: async () => undefined, onPage, fetchText })).rejects.toMatchObject({ kind: 'network' })
    expect(fetchText).toHaveBeenCalledTimes(2)
    expect(onPage).toHaveBeenCalledTimes(1)
  })

  it('快路径请求按股票代码组成一个请求', async () => {
    const urls: string[] = []
    const res = await fetchTencentFastQuotes([{ code: '600519' }, { code: '000001' }], {
      fetchText: async (url) => {
        urls.push(url)
        return REAL_TEXT
      },
    })
    expect(urls).toEqual(['https://qt.gtimg.cn/q=sh600519,sz000001'])
    expect(res.items.map((item) => item.code)).toEqual(['600519', '000001', '920002'])
  })
})
