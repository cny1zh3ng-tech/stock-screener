/**
 * 腾讯行情适配层（备用行情来源）—— 东财行情接口连接被断开或处于冷却期时使用。
 *
 * 与 eastmoney.ts 的分工：业务代码只依赖这里导出的领域模型，腾讯返回的字段位置只出现在本文件。
 * 每一轮刷新只走一条来源链路（东方财富 → 腾讯），不在两个来源之间来回重试；
 * 本文件的请求一律不重试，失败即抛出，由调用方保留旧数据并提示。
 *
 * ============================ 接口（2026-12-09 10:22 用本机 Chrome 在页面内跨域 fetch 实测） ============================
 * 地址：https://qt.gtimg.cn/q=sh600519,sz000001,bj920002   （市场前缀 + 代码，逗号分隔）
 * 响应：HTTP 200，浏览器跨域可用（页面源为 http://localhost:5181，不需要代理）；
 *   正文是 GBK 编码文本，每只股票一行，形如  v_sz000001="51~名称~代码~现价~…";  字段用 ~ 分隔。
 *   沪、深股票 88 个字段，北交所 87 个字段（末尾少一个空字段），本文件用到的位置都在前 54 个之内。
 *
 * 字段位置对照（位置从 0 开始；已用真实响应逐个核对）：
 *   位置   含义              实测 000001（深）   600519（沪）    920002（北交所）
 *   1      名称              平安银行           贵州茅台         万达轴承
 *   2      代码              000001             600519           920002
 *   3      现价（元）        12.08              1516.00          44.86
 *   4      昨收（元）        12.19              1502.00          44.32
 *   5      今开（元）        12.16              1510.00          43.81
 *   6      成交量（手）      677603             10132            4638
 *   30     行情时间          20261209102236     20261209102234   20261209102228（yyyyMMddHHmmss）
 *   31     涨跌额（元）      -0.11              14.00            0.54
 *   32     涨跌幅（%）       -0.90              0.93              1.22
 *   36     （含义未确认）    677603             153273           4638（深市、北交所样本等于位置 6，沪市样本不等于，不使用）
 *   37     成交额（万元）    81462              153273           2081（等于位置 35 的成交额元 ÷ 10000。团长交接稿把位置 37 写作“成交量（手）”，按实测数值更正；本文件不使用该位置）
 *   38     换手率（%）       0.35               0.08              1.04（成交量 ÷ 流通股本，与界面口径一致）
 *   39     市盈率 TTM        5.39               23.07            40.42
 *   41     最高（元）        12.20              1518.92          45.35
 *   42     最低（元）        11.93              1503.10          43.65
 *   43     振幅（%）         2.21               1.05             3.84
 *   44     流通市值（亿元）  2344.21            18951.24         20.01
 *   45     总市值（亿元）    2344.23            18951.24         28.58
 *   46     市净率            0.49               6.99             3.69
 *   49     量比              2.41               1.09             1.95
 *   51     均价（元）        12.02              1512.77          44.88
 *   52     市盈率（动态）    4.49               22.05            45.60
 *   其余位置没有逐个核对，不要使用。位置 32 确认为涨跌幅（-0.11 ÷ 12.19 = -0.90%）。
 * 口径对照：同一时刻东方财富给出平安银行市盈率 TTM 5.41、总市值 2352 亿元；腾讯 5.39、2344 亿元，
 *   差异来自两次请求的现价不同，口径一致（团长 2026-12-09 10:15 核对）。
 *
 * 代码到市场前缀的规则（2026-12-09 用 600 只样本请求核对：沪、深、北交所的代码均按请求时的代码原样返回）：
 *   4、8、92 开头 → bj；6、5、9 开头（且不是 92 开头）→ sh；其余 → sz。
 *
 * 停牌判断：
 *   1. 现价为空或小于等于 0：视为停牌（与东财口径相同），此时现价、涨跌幅输出 null。
 *   2. 行情时间在 09:30–15:00 之间、今开为 0 且成交量为 0：视为停牌。实测样本 bj810011（优机定转，没有交易）
 *      返回现价 99.800（等于昨收）、今开 0.000、成交量 0、换手率为空、量比 0.00——即腾讯对没有成交的品种仍给出昨收作为现价，
 *      仅按第 1 条判断会把它当成正常交易。第 2 条按行情时间判断，开盘前（今开与成交量都是 0）不会被误判。
 *      当天普通停牌的股票没有取到样本，第 2 条是按上述样本推断的规则，尚未用真实停牌股验证。
 *
 * 批量上限实测（2026-12-09 10:22–10:23，串行请求，批间间隔 1 秒，共 5 次请求）：
 *   - 300 只：成功，55 毫秒，返回 299 行（920097 未返回）；
 *   - 600 只：成功两次，76 毫秒与 346 毫秒，返回 598 行（920097、920113 未返回）；
 *   - 1000 只：失败一次（fetch 抛 TypeError: Failed to fetch），按规则退回上一次成功的值，没有重试。
 *     失败原因没有查明，推测与请求地址过长有关（1000 个代码约 9,000 个字符）。
 *   所以单批上限取 600。全市场约 5,935 只，一轮 10 个请求，批间等待 1 秒。
 *   920097、920113 在本地股票清单中存在但腾讯没有返回（原因未查明），按“缺失”计数，保留本地已有数据。
 */

import { DataSourceError, sleep, type FastQuote, type MarketQuoteRow } from './eastmoney'
import type { StockBasic } from '../../types'

const TENCENT_HOST = 'https://qt.gtimg.cn'
const TENCENT_API = 'tencent'

/** 单次请求的代码上限（实测结果见文件头注释） */
export const TENCENT_BATCH_SIZE = 600
/** 批次之间的等待（毫秒） */
export const TENCENT_BATCH_GAP_MS = 1000
/** 单次请求的超时（毫秒） */
export const TENCENT_TIMEOUT_MS = 15000

/** 腾讯提供的全市场行情数据项：含义与 MarketQuoteRow 的行情部分一致；腾讯没有的数据项不在此处 */
export type TencentMarketQuote = Pick<
  MarketQuoteRow,
  'price' | 'prevClose' | 'changePct' | 'turnoverRate' | 'volumeRatio' | 'totalMv' | 'peTtm' | 'suspended'
> & { code: string }

export interface TencentParseResult<T> {
  items: T[]
  /** 请求的代码中，响应里没有返回的股票数量 */
  missing: number
}

export interface TencentFetchOptions {
  /** 替换等待函数（单测用），默认 sleep */
  wait?: (ms: number) => Promise<void>
  /** 每完成一批回调一次（用于进度显示） */
  onPage?: (done: number, total: number) => void
  /** 替换单批请求（单测用），默认 fetchTencentText */
  fetchText?: (url: string) => Promise<string>
}

/* ---------------- 代码与地址 ---------------- */

/** 代码 → 市场前缀 + 代码（规则见文件头注释） */
export function tencentSymbol(code: string): string {
  if (/^(4|8|92)/.test(code)) return `bj${code}`
  if (/^(6|5|9)/.test(code)) return `sh${code}`
  return `sz${code}`
}

export function tencentBatchUrl(codes: string[]): string {
  return `${TENCENT_HOST}/q=${codes.map(tencentSymbol).join(',')}`
}

/* ---------------- 解析（纯函数） ---------------- */

const LINE_RE = /^v_(sh|sz|bj)(\d{6})="(.*)";?\s*$/

function num(v: string | undefined): number | null {
  if (v === undefined || v === '' || v === '-') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** 价格：元 → 万分之一元（整数） */
function priceOf(v: string | undefined): number | null {
  const n = num(v)
  return n === null ? null : Math.round(n * 10000)
}

/** 行情时间（yyyyMMddHHmmss）是否落在当日连续交易时段 09:30–15:00 内（含午休，午休期间成交量仍是上午的累计值） */
function inTradingSession(time: string | undefined): boolean {
  if (!time || !/^\d{14}$/.test(time)) return false
  const hhmm = Number(time.slice(8, 12))
  return hhmm >= 930 && hhmm <= 1500
}

function quoteFields(f: string[]) {
  const price = num(f[3])
  const noTrade = inTradingSession(f[30]) && num(f[5]) === 0 && num(f[6]) === 0
  const suspended = price === null || price <= 0 || noTrade
  return {
    // 停牌时现价、涨跌幅按东财口径输出 null（腾讯对停牌品种仍给出昨收）
    price: suspended ? null : priceOf(f[3]),
    prevClose: priceOf(f[4]),
    changePct: suspended ? null : num(f[32]),
    turnoverRate: num(f[38]),
    volumeRatio: num(f[49]),
    peTtm: num(f[39]),
    // 总市值：亿元 → 元（整数）
    totalMv: num(f[45]) === null ? null : Math.round((num(f[45]) as number) * 1e8),
    suspended,
  }
}

/** 解析一批腾讯行情文本（GBK 解码后的文本），返回代码 → 字段数组 */
function parseLines(text: string): Map<string, { code: string; fields: string[] }> {
  const rows = new Map<string, { code: string; fields: string[] }>()
  for (const line of text.split(/\r?\n/)) {
    const m = LINE_RE.exec(line)
    if (!m) continue // 腾讯对无法识别的代码会返回 v_pv_none_match="1"; 之类的行，跳过
    rows.set(m[2], { code: m[2], fields: m[3].split('~') })
  }
  return rows
}

function missingOf(rows: Map<string, unknown>, requested: number): number {
  return Math.max(0, requested - rows.size)
}

/** 解析批量快路径行情；输出结构与东方财富快路径（FastQuote）完全一致 */
export function parseTencentFastQuotes(text: string, requested: number): TencentParseResult<FastQuote> {
  const rows = parseLines(text)
  if (!rows.size) throw new DataSourceError(TENCENT_API, '响应中没有行情数据', 'invalid')
  const items: FastQuote[] = []
  for (const { code, fields } of rows.values()) {
    const q = quoteFields(fields)
    items.push({ code, price: q.price, prevClose: q.prevClose, changePct: q.changePct, totalMv: q.totalMv, peTtm: q.peTtm, suspended: q.suspended })
  }
  return { items, missing: missingOf(rows, requested) }
}

/** 解析一批全市场行情；只输出腾讯提供的数据项（含义见 TencentMarketQuote） */
export function parseTencentMarketQuotes(text: string, requested: number): TencentParseResult<TencentMarketQuote> {
  const rows = parseLines(text)
  if (!rows.size) throw new DataSourceError(TENCENT_API, '响应中没有行情数据', 'invalid')
  const items: TencentMarketQuote[] = []
  for (const { code, fields } of rows.values()) {
    items.push({ code, ...quoteFields(fields) })
  }
  return { items, missing: missingOf(rows, requested) }
}

/* ---------------- 请求 ---------------- */

/** 取一批行情并按 GBK 解码；不重试 */
export async function fetchTencentText(url: string): Promise<string> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TENCENT_TIMEOUT_MS) : null
  try {
    const res = await fetch(url, { signal: ctrl?.signal })
    if (!res.ok) throw new DataSourceError(TENCENT_API, `HTTP ${res.status}`, 'http', res.status)
    const buf = await res.arrayBuffer()
    return new TextDecoder('gbk').decode(buf)
  } catch (err) {
    if (err instanceof DataSourceError) throw err
    if (err instanceof Error && err.name === 'AbortError') throw new DataSourceError(TENCENT_API, '请求超时', 'timeout')
    throw new DataSourceError(TENCENT_API, '网络请求失败（连接被断开或网络不可用）', 'network')
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 串行分批请求：同一时刻只有一个请求，批间等待 1 秒；任何一批失败立即抛出，不返回部分数据 */
async function fetchTencentQuotes<T>(
  codes: string[],
  parse: (text: string, requested: number) => TencentParseResult<T>,
  options: TencentFetchOptions = {},
): Promise<TencentParseResult<T>> {
  const wait = options.wait ?? sleep
  const fetchText = options.fetchText ?? fetchTencentText
  const pages = Math.max(1, Math.ceil(codes.length / TENCENT_BATCH_SIZE))
  const items: T[] = []
  let missing = 0
  for (let page = 1; page <= pages; page++) {
    if (page > 1) await wait(TENCENT_BATCH_GAP_MS)
    const chunk = codes.slice((page - 1) * TENCENT_BATCH_SIZE, page * TENCENT_BATCH_SIZE)
    const res = parse(await fetchText(tencentBatchUrl(chunk)), chunk.length)
    items.push(...res.items)
    missing += res.missing
    options.onPage?.(page, pages)
  }
  return { items, missing }
}

/** 自选 / 持仓行情（东方财富快路径失败或冷却期时使用），通常一次请求即可 */
export async function fetchTencentFastQuotes(
  stocks: Pick<StockBasic, 'code'>[],
  options: TencentFetchOptions = {},
): Promise<TencentParseResult<FastQuote>> {
  return fetchTencentQuotes(
    stocks.map((s) => s.code),
    parseTencentFastQuotes,
    options,
  )
}

/** 全市场行情（东方财富行情列表失败或冷却期时使用），股票清单由调用方提供 */
export async function fetchTencentMarketQuotes(codes: string[], options: TencentFetchOptions = {}): Promise<TencentParseResult<TencentMarketQuote>> {
  return fetchTencentQuotes(codes, parseTencentMarketQuotes, options)
}
