/**
 * 东财接口适配层 —— 全项目唯一允许出现网络请求与东财字段名的文件。
 *
 * 业务代码只依赖这里导出的领域模型（StockBasic / Quote / FinQuarter / DividendRecord…），
 * 不得出现 f2、f115 之类的字段名。
 *
 * 接口说明（2026-12 实测，见 docs/phase1/03-技术选型与系统架构方案.md 第 5 章）：
 * - 行情列表：/api/qt/clist/get，每页上限 100 条，全市场约 60 页
 * - 快路径行情：/api/qt/ulist.np/get，secids=市场.代码，一次最多约 200 个代码
 * - 季度业绩：datacenter RPT_LICO_FN_CPD，按 REPORTDATE 过滤，每页上限 500
 * - 三大报表：datacenter RPT_F10_FINANCE_GBALANCE / GINCOME / GCASHFLOW，按 REPORT_DATE 过滤，每页 500（约 14 页/张）；
 *   返回里混有新三板等非 A 股，解析时只保留 SECUCODE 以 .SH / .SZ / .BJ 结尾的行
 * - 个股分红：datacenter RPT_SHAREBONUS_DET
 * - PE 历史：datacenter RPT_VALUEANALYSIS_DET
 *
 * ============================ 数据源封禁与应对（2026-12-08 实测） ============================
 * 现象：push2.eastmoney.com 的行情列表接口（clist）与快路径列表接口（ulist）会按“网络地址”封禁。
 *   连续请求约 60–90 次（当时为 3 个并发、页间 150 毫秒、失败后重试）后，之后的请求一律被直接断开连接
 *   （浏览器里表现为 fetch 抛 TypeError: Failed to fetch，curl 退出码 56），封禁持续 30 小时以上；
 *   同样的请求换一个网络地址即可正常返回。封禁的精确触发规则没有测清，请勿再做连续探测。
 * 应对策略：
 *   1. 全市场行情改为串行分页，页间随机等待 600–900 毫秒；任何一页失败立即结束本轮，不写入部分数据。
 *   2. 连接被断开（网络失败）不重试；只有 HTTP 5xx 或超时才允许重试 1 次，重试前等待 3 秒。
 *   3. 一轮因连接被断开而失败后进入 30 分钟冷却（截止时间持久化在 meta 表），
 *      冷却期间不发起任何列表类行情请求（clist、ulist），行情改走备用来源腾讯（见 sources/tencent.ts）。
 *   4. 回退策略：每一轮刷新只走一条来源链路（东方财富 → 腾讯），不在两个来源之间来回重试。
 *      - 快路径：ulist 因连接被断开失败，或处于冷却期时，自选与持仓行情改用腾讯批量行情（一次请求）。
 *      - 全市场行情：clist 本轮因连接被断开失败，或处于冷却期时，改用腾讯批量行情按批串行获取；
 *        腾讯没有的数据项（上市日期、60 日涨幅、东财行业、地域、概念）保留本地已有值。
 *      - 腾讯请求失败时保留旧数据并提示，不再回到东方财富重试。
 *      原来的 stock/get 单只接口回退已于 2026-12-09 移除：该接口同样按请求频率限制，回退不可靠。
 * 请求节奏上限（修改时不要放宽，除非已确认数据源规则变化）：
 *   - clist：串行，同一时刻最多 1 个请求，页间不小于 600 毫秒；一轮约 60 个请求，耗时 1 分钟以上。
 *   - ulist：串行，批间不小于 600 毫秒。
 *   - 腾讯（备用来源）：串行，单批不超过 600 只，批间 1 秒；节奏见 sources/tencent.ts 文件头。
 *   - 冷却期内：clist、ulist 请求数为 0；手动重试在 30 分钟内最多触发 1 次。
 */

import type { Board, DividendRecord, FinQuarter, FinStatement, Market, StatementKind, StockBasic } from '../../types'

const QUOTE_HOST = 'https://push2.eastmoney.com'
const DATA_HOST = 'https://datacenter-web.eastmoney.com'

/** 全市场范围：深主板、创业板、沪主板、科创板、北交所 */
const MARKET_FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048'
const MARKET_FIELDS = 'f2,f3,f8,f10,f12,f13,f14,f18,f20,f24,f26,f100,f102,f103,f115'
const FAST_FIELDS = 'f2,f3,f12,f18,f20,f115'

export const MARKET_PAGE_SIZE = 100
export const FIN_PAGE_SIZE = 500
export const FAST_BATCH_SIZE = 200

/* ---------------- 请求节奏与冷却（上限说明见文件头注释） ---------------- */

/** 全市场分页：页间随机等待的下限 / 上限（毫秒） */
export const MARKET_PAGE_GAP_MIN_MS = 600
export const MARKET_PAGE_GAP_MAX_MS = 900
/** ulist 分批之间的等待（毫秒） */
export const FAST_BATCH_GAP_MS = 600
/** HTTP 5xx / 超时：最多重试 1 次，重试前等待 */
export const RETRY_WAIT_MS = 3000
/** 连接被断开后的冷却时长 */
export const QUOTE_COOLDOWN_MS = 30 * 60 * 1000

export type FetchFailure = 'network' | 'timeout' | 'http' | 'invalid' | 'cooldown'

export class DataSourceError extends Error {
  readonly api: string
  /** 失败类型：network=连接被断开或网络不可用；timeout=超时；http=状态码异常；invalid=响应格式异常；cooldown=冷却期内主动拦截 */
  readonly kind: FetchFailure
  readonly status: number | null
  constructor(api: string, message: string, kind: FetchFailure = 'http', status: number | null = null) {
    super(`[${api}] ${message}`)
    this.name = 'DataSourceError'
    this.api = api
    this.kind = kind
    this.status = status
  }
}

/** 连接被数据源断开（或网络不通）：fetch 抛出 TypeError，不是超时、也不是 HTTP 状态码 */
export function isConnectionDropped(err: unknown): boolean {
  return err instanceof DataSourceError && err.kind === 'network'
}

/** 浏览器明确报告离线时为 true；注意连不上网但系统显示“在线”时这里仍是 false */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

interface GetJsonOptions {
  timeoutMs?: number
  retryWaitMs?: number
  /** 数据中心接口（未被封禁）允许在网络失败后重试 1 次；行情接口保持 false */
  retryOnNetwork?: boolean
}

/**
 * 带超时的 GET JSON。重试规则（见文件头）：
 * - 连接被断开 / 网络失败：默认不重试，立即抛出；
 * - HTTP 5xx、超时：最多重试 1 次，重试前等待 retryWaitMs（默认 3 秒）；
 * - HTTP 4xx、响应格式异常：不重试。
 */
export async function getJson<T>(api: string, url: string, options: GetJsonOptions = {}): Promise<T> {
  const { timeoutMs = 15000, retryWaitMs = RETRY_WAIT_MS, retryOnNetwork = false } = options
  for (let attempt = 0; ; attempt++) {
    let err: DataSourceError
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null
      let json: T
      try {
        const res = await fetch(url, { signal: ctrl?.signal, headers: { Accept: 'application/json' } })
        if (!res.ok) throw new DataSourceError(api, `HTTP ${res.status}`, 'http', res.status)
        json = (await res.json()) as T
      } finally {
        if (timer) clearTimeout(timer)
      }
      return json
    } catch (e) {
      err = toSourceError(api, e)
    }
    const retriable = err.kind === 'timeout' || (err.kind === 'http' && (err.status ?? 0) >= 500) || (retryOnNetwork && err.kind === 'network')
    if (attempt >= 1 || !retriable) throw err
    await sleep(retryWaitMs)
  }
}

function toSourceError(api: string, err: unknown): DataSourceError {
  if (err instanceof DataSourceError) return err
  if (err instanceof Error && err.name === 'AbortError') return new DataSourceError(api, '请求超时', 'timeout')
  if (err instanceof SyntaxError) return new DataSourceError(api, '响应不是合法的 JSON', 'invalid')
  return new DataSourceError(api, '网络请求失败（连接被断开或网络不可用）', 'network')
}

/* ---------------- 冷却：冷却期内不发起任何列表类行情请求（clist、ulist） ---------------- */

let quoteCooldownUntil = 0

/** 冷却截止时间戳（毫秒）；0 表示不在冷却期 */
export function getQuoteCooldownUntil(): number {
  return quoteCooldownUntil
}

export function setQuoteCooldownUntil(until: number): void {
  quoteCooldownUntil = until
}

function assertListAllowed(api: 'clist' | 'ulist'): void {
  if (Date.now() < quoteCooldownUntil) throw new DataSourceError(api, '数据源暂时限制访问，冷却中', 'cooldown')
}

/** 从下限到上限之间取一个随机整数毫秒 */
function randomGap(min: number, max: number, random: () => number = Math.random): number {
  return min + Math.round(random() * (max - min))
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function num(v: unknown): number | null {
  if (v === '-' || v === '--' || v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v)
}

function ymd(v: unknown): string | null {
  const s = str(v)
  const m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

export function deriveBoard(code: string): Board {
  if (/^(688|689)/.test(code)) return 4
  if (/^(300|301)/.test(code)) return 3
  if (/^(8|4|92)/.test(code)) return 5
  if (/^6/.test(code)) return 1
  return 2
}

/** 行情列表行（股票基础信息 + 行情快照合并） */
export interface MarketQuoteRow {
  stock: StockBasic
  emIndustry: string | null
  region: string | null
  concepts: string[]
  price: number | null
  prevClose: number | null
  changePct: number | null
  turnoverRate: number | null
  volumeRatio: number | null
  chg60d: number | null
  totalMv: number | null
  peTtm: number | null
  suspended: boolean
}

interface ClistResponse {
  rc: number
  data?: { total?: number; diff?: Array<Record<string, unknown>> }
}

/** 解析 clist 单页（纯函数，便于单测） */
export function parseMarketPage(json: ClistResponse): { items: MarketQuoteRow[]; total: number } {
  const data = json?.data
  if (!data || !Array.isArray(data.diff)) {
    throw new DataSourceError('clist', '响应缺少 data.diff 字段')
  }
  const items: MarketQuoteRow[] = []
  for (const d of data.diff) {
    const code = str(d.f12)
    if (!/^\d{6}$/.test(code)) continue
    const name = str(d.f14)
    const market = num(d.f13)
    const rawPrice = d.f2
    const price = num(rawPrice)
    const suspended = price === null || price <= 0
    const regionRaw = str(d.f102)
    const concepts = str(d.f103)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    items.push({
      stock: {
        code,
        market: (market === 1 ? 1 : 0) as Market,
        name,
        isSt: /ST/i.test(name),
        listDate: ymd(d.f26),
        board: deriveBoard(code),
      },
      emIndustry: str(d.f100) || null,
      region: regionRaw ? regionRaw.replace(/板块$/, '') : null,
      concepts,
      price: price === null ? null : Math.round(price * 10000),
      prevClose: num(d.f18) === null ? null : Math.round((num(d.f18) as number) * 10000),
      changePct: num(d.f3),
      turnoverRate: num(d.f8),
      volumeRatio: num(d.f10),
      chg60d: num(d.f24),
      totalMv: num(d.f20) === null ? null : Math.round(num(d.f20) as number),
      peTtm: num(d.f115),
      suspended,
    })
  }
  return { items, total: num(data.total) ?? items.length }
}

export function marketPageUrl(page: number, pageSize = MARKET_PAGE_SIZE): string {
  const params = new URLSearchParams({
    pn: String(page),
    pz: String(pageSize),
    po: '1',
    np: '1',
    fltt: '2',
    invt: '2',
    fid: 'f12',
    fs: MARKET_FS,
    fields: MARKET_FIELDS,
  })
  return `${QUOTE_HOST}/api/qt/clist/get?${params.toString()}`
}

/** 全市场行情：第 page 页（冷却期内不发请求，直接抛出 cooldown 错误） */
export async function fetchMarketQuotesPage(page: number): Promise<{ items: MarketQuoteRow[]; total: number }> {
  assertListAllowed('clist')
  const json = await getJson<ClistResponse>('clist', marketPageUrl(page))
  return parseMarketPage(json)
}

export interface MarketPageResult {
  items: MarketQuoteRow[]
  total: number
}

export interface MarketFetchOptions {
  /** 替换等待函数（单测用），默认 sleep */
  wait?: (ms: number) => Promise<void>
  /** 替换随机函数（单测用），默认 Math.random */
  random?: () => number
  /** 每完成一页回调一次（用于进度显示） */
  onPage?: (done: number, total: number) => void
  /** 替换单页请求（单测用），默认 fetchMarketQuotesPage */
  fetchPage?: (page: number) => Promise<MarketPageResult>
}

/**
 * 串行拉取全市场行情（同一时刻只有一个请求，页间随机等待 600–900 毫秒）。
 * 任何一页失败都立即结束并抛出错误，不返回部分数据：调用方据此保留旧数据，不写入。
 */
export async function fetchAllMarketPages(options: MarketFetchOptions = {}): Promise<MarketPageResult> {
  const wait = options.wait ?? sleep
  const random = options.random ?? Math.random
  const fetchPage = options.fetchPage ?? fetchMarketQuotesPage
  const first = await fetchPage(1)
  const total = first.total
  const pages = Math.max(1, Math.ceil(total / MARKET_PAGE_SIZE))
  const items = [...first.items]
  options.onPage?.(1, pages)
  for (let page = 2; page <= pages; page++) {
    await wait(randomGap(MARKET_PAGE_GAP_MIN_MS, MARKET_PAGE_GAP_MAX_MS, random))
    const res = await fetchPage(page)
    items.push(...res.items)
    options.onPage?.(page, pages)
  }
  return { items, total }
}

export interface FastQuote {
  code: string
  price: number | null
  prevClose: number | null
  changePct: number | null
  totalMv: number | null
  peTtm: number | null
  suspended: boolean
}

interface UlistResponse {
  rc: number
  data?: { diff?: Array<Record<string, unknown>> }
}

export function parseFastQuotes(json: UlistResponse): FastQuote[] {
  const diff = json?.data?.diff
  if (!Array.isArray(diff)) throw new DataSourceError('ulist', '响应缺少 data.diff 字段')
  const out: FastQuote[] = []
  for (const d of diff) {
    const code = str(d.f12)
    if (!/^\d{6}$/.test(code)) continue
    const price = num(d.f2)
    out.push({
      code,
      price: price === null ? null : Math.round(price * 10000),
      prevClose: num(d.f18) === null ? null : Math.round((num(d.f18) as number) * 10000),
      changePct: num(d.f3),
      totalMv: num(d.f20) === null ? null : Math.round(num(d.f20) as number),
      peTtm: num(d.f115),
      suspended: price === null || price <= 0,
    })
  }
  return out
}

export function secidOf(stock: Pick<StockBasic, 'code' | 'market'>): string {
  return `${stock.market === 1 ? 1 : 0}.${stock.code}`
}

/**
 * 自选 / 持仓行情的快路径：ulist 串行请求（一次不超过 200 个代码，批间等待 600 毫秒）。
 * ulist 连接被断开、或处于冷却期时不再请求东方财富，返回 fallback=true 且不带行情，
 * 由调用方改用腾讯批量行情（sources/tencent.ts）完成本轮更新。
 * 其他失败（HTTP 异常、超时、响应格式异常）直接抛出，不降级。
 */
export interface FastQuoteResult {
  quotes: FastQuote[]
  /** ulist 被断开或处于冷却期：本轮没有取得行情，调用方应改用腾讯备用来源 */
  fallback: boolean
}

export async function fetchFastQuotes(
  stocks: Pick<StockBasic, 'code' | 'market'>[],
  options: { wait?: (ms: number) => Promise<void> } = {},
): Promise<FastQuoteResult> {
  const wait = options.wait ?? sleep
  const quotes: FastQuote[] = []
  if (Date.now() < quoteCooldownUntil) return { quotes, fallback: true }
  for (let i = 0; i < stocks.length; i += FAST_BATCH_SIZE) {
    const chunk = stocks.slice(i, i + FAST_BATCH_SIZE)
    const params = new URLSearchParams({ fltt: '2', invt: '2', fields: FAST_FIELDS, secids: chunk.map(secidOf).join(',') })
    let json: UlistResponse
    try {
      assertListAllowed('ulist')
      json = await getJson<UlistResponse>('ulist', `${QUOTE_HOST}/api/qt/ulist.np/get?${params.toString()}`)
    } catch (err) {
      if (!(err instanceof DataSourceError) || (err.kind !== 'network' && err.kind !== 'cooldown')) throw err
      // 已成功批次的数据不采用：整轮改用腾讯，避免同一轮行情来自两个时刻
      return { quotes: [], fallback: true }
    }
    quotes.push(...parseFastQuotes(json))
    if (i + FAST_BATCH_SIZE < stocks.length) await wait(FAST_BATCH_GAP_MS)
  }
  return { quotes, fallback: false }
}

interface DatacenterResponse {
  success?: boolean
  message?: string
  result?: { pages?: number; count?: number; data?: Array<Record<string, unknown>> }
}

/**
 * 数据中心不再提供的字段：接口返回“X返回字段不存在”时记下字段名 X，之后的请求不再带上它，
 * 对应的指标按缺失处理。字段改名或下架时（如 2026-12-10 的应付债券）整张报表的同步不会因此中断。
 */
const droppedColumns = new Map<string, Set<string>>()

/** 从“X返回字段不存在”的响应里取出字段名；其他失败返回 null */
export function missingColumnOf(json: { success?: boolean; message?: string } | undefined): string | null {
  if (!json || json.success !== false) return null
  const m = /^([A-Z0-9_]+)返回字段不存在/.exec(json.message ?? '')
  return m ? m[1] : null
}

/** 某个接口当前应请求的字段（去掉已被确认不存在的） */
function liveColumns(key: string, columns: string[]): string[] {
  const dropped = droppedColumns.get(key)
  return dropped ? columns.filter((c) => !dropped.has(c)) : columns
}

/** 已被确认不存在、不再请求的字段（诊断用） */
export function getDroppedColumns(key: string): string[] {
  return [...(droppedColumns.get(key) ?? [])]
}

const MAX_DROPPED_COLUMNS = 8

function datacenterUrl(reportName: string, columns: string, filter: string, page: number, pageSize: number, sortColumns: string): string {
  const params = new URLSearchParams({
    reportName,
    columns,
    filter,
    pageSize: String(pageSize),
    pageNumber: String(page),
    sortColumns,
    sortTypes: '1',
    source: 'WEB',
    client: 'WEB',
  })
  return `${DATA_HOST}/api/data/v1/get?${params.toString()}`
}

export interface FinPage {
  items: FinQuarter[]
  pages: number
  count: number
}

/** 数据中心接口未被封禁：网络失败后允许重试 1 次（行情接口不允许，见 getJson） */
const DATACENTER_RETRY = { retryOnNetwork: true }

/** 季度业绩：某个报告期的第 page 页 */
export async function fetchFinQuarterPage(reportDate: string, page: number): Promise<FinPage> {
  const columns = 'SECURITY_CODE,REPORTDATE,TOTAL_OPERATE_INCOME,PARENT_NETPROFIT,WEIGHTAVG_ROE,BPS,BASIC_EPS,NOTICE_DATE,DATEMMDD'
  const url = datacenterUrl('RPT_LICO_FN_CPD', columns, `(REPORTDATE='${reportDate}')`, page, FIN_PAGE_SIZE, 'SECURITY_CODE')
  const json = await getJson<DatacenterResponse>('fin', url, DATACENTER_RETRY)
  const result = json?.result
  if (!result || !Array.isArray(result.data)) throw new DataSourceError('fin', `报告期 ${reportDate} 响应缺少 result.data`)
  const items: FinQuarter[] = []
  for (const d of result.data) {
    const code = str(d.SECURITY_CODE)
    if (!/^\d{6}$/.test(code)) continue
    items.push({
      code,
      reportDate: ymd(d.REPORTDATE) ?? reportDate,
      revenueCum: num(d.TOTAL_OPERATE_INCOME) === null ? null : Math.round((num(d.TOTAL_OPERATE_INCOME) as number) * 100),
      npCum: num(d.PARENT_NETPROFIT) === null ? null : Math.round((num(d.PARENT_NETPROFIT) as number) * 100),
      bps: num(d.BPS),
      epsCum: num(d.BASIC_EPS),
      roeWeightCum: num(d.WEIGHTAVG_ROE),
      noticeDate: ymd(d.NOTICE_DATE),
      reportType: str(d.DATEMMDD) || reportTypeOf(reportDate),
    })
  }
  return { items, pages: num(result.pages) ?? 1, count: num(result.count) ?? items.length }
}

export function reportTypeOf(reportDate: string): string {
  const md = reportDate.slice(5)
  if (md === '03-31') return '一季报'
  if (md === '06-30') return '半年报'
  if (md === '09-30') return '三季报'
  return '年报'
}

/* ======================= 三大报表（数据中心 F10 报表接口，按报告期批量） ======================= */

/** 三张报表对应的报表名与字段清单（2026-12-09 实测：按 REPORT_DATE 过滤，每页 500 行，约 14 页） */
export const STATEMENT_REPORTS: Record<StatementKind, { reportName: string; columns: string[] }> = {
  balance: {
    reportName: 'RPT_F10_FINANCE_GBALANCE',
    columns: [
      'SECURITY_CODE',
      'SECUCODE',
      'REPORT_DATE',
      'NOTICE_DATE',
      'MONETARYFUNDS',
      'NOTE_ACCOUNTS_RECE',
      'INVENTORY',
      'CONTRACT_LIAB',
      'FIXED_ASSET',
      'CIP',
      'GOODWILL',
      'TOTAL_PARENT_EQUITY',
      'TOTAL_ASSETS',
      'TOTAL_LIABILITIES',
      'TOTAL_CURRENT_ASSETS',
      'TOTAL_CURRENT_LIAB',
      'SHORT_LOAN',
      'NONCURRENT_LIAB_1YEAR',
      'LONG_LOAN',
      // 应付债券。2026-12-10 实测接口字段名为 BOND_PAYABLE（此前为 BONDS_PAYABLE，改名后旧请求整张报表失败）
      'BOND_PAYABLE',
      'LEASE_LIAB',
    ],
  },
  income: {
    reportName: 'RPT_F10_FINANCE_GINCOME',
    columns: [
      'SECURITY_CODE',
      'SECUCODE',
      'REPORT_DATE',
      'NOTICE_DATE',
      'TOTAL_OPERATE_INCOME',
      'OPERATE_COST',
      'NETPROFIT',
      'PARENT_NETPROFIT',
      'DEDUCT_PARENT_NETPROFIT',
      'OPERATE_PROFIT',
      'BASIC_EPS',
      'RESEARCH_EXPENSE',
      'SALE_EXPENSE',
      'MANAGE_EXPENSE',
      'FINANCE_EXPENSE',
      'CREDIT_IMPAIRMENT_INCOME',
      'ASSET_IMPAIRMENT_INCOME',
    ],
  },
  cashflow: {
    reportName: 'RPT_F10_FINANCE_GCASHFLOW',
    columns: [
      'SECURITY_CODE',
      'SECUCODE',
      'REPORT_DATE',
      'NOTICE_DATE',
      'SALES_SERVICES',
      'NETCASH_OPERATE',
      'CONSTRUCT_LONG_ASSET',
      'NETCASH_INVEST',
      'RECEIVE_LOAN_CASH',
      'PAY_DEBT_CASH',
      'ASSIGN_DIVIDEND_PORFIT',
      'NETCASH_FINANCE',
      'CCE_ADD',
      'END_CCE',
    ],
  },
}

export type FinStatementPart = Pick<FinStatement, 'code' | 'reportDate' | 'noticeDate'> & Partial<FinStatement>

/** 元 → 分（整数；无效值返回 null） */
function cents(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : Math.round(n * 100)
}

/** 多项相加（分）：全部缺失时为 null；部分缺失时按 0 计 */
function sumCents(...vals: unknown[]): number | null {
  let total = 0
  let any = false
  for (const v of vals) {
    const n = cents(v)
    if (n === null) continue
    any = true
    total += n
  }
  return any ? total : null
}

/** 报表行 → 领域模型的一张报表（纯函数）。只保留沪深北 A 股（SECUCODE 以 .SH / .SZ / .BJ 结尾），跳过新三板等 */
export function parseStatementRow(kind: StatementKind, d: Record<string, unknown>, fallbackReportDate: string): FinStatementPart | null {
  const secucode = str(d.SECUCODE)
  const code = str(d.SECURITY_CODE)
  if (!/^\d{6}$/.test(code) || !/\.(SH|SZ|BJ)$/.test(secucode)) return null
  const base = { code, reportDate: ymd(d.REPORT_DATE) ?? fallbackReportDate, noticeDate: ymd(d.NOTICE_DATE) }
  if (kind === 'balance') {
    return {
      ...base,
      monetaryFunds: cents(d.MONETARYFUNDS),
      notesAndAccountsRece: cents(d.NOTE_ACCOUNTS_RECE),
      inventory: cents(d.INVENTORY),
      contractLiab: cents(d.CONTRACT_LIAB),
      fixedAsset: cents(d.FIXED_ASSET),
      cip: cents(d.CIP),
      goodwill: cents(d.GOODWILL),
      parentEquity: cents(d.TOTAL_PARENT_EQUITY),
      totalAssets: cents(d.TOTAL_ASSETS),
      totalLiabilities: cents(d.TOTAL_LIABILITIES),
      currentAssets: cents(d.TOTAL_CURRENT_ASSETS),
      currentLiab: cents(d.TOTAL_CURRENT_LIAB),
      interestDebt: sumCents(d.SHORT_LOAN, d.NONCURRENT_LIAB_1YEAR, d.LONG_LOAN, d.BOND_PAYABLE ?? d.BONDS_PAYABLE, d.LEASE_LIAB),
    }
  }
  if (kind === 'income') {
    /** 减值类科目在报表上以负数表示损失；存成“损失为正”，便于按“损失金额”筛选 */
    const loss = (v: unknown) => (cents(v) === null ? null : Math.abs(cents(v) as number))
    return {
      ...base,
      revenue: cents(d.TOTAL_OPERATE_INCOME),
      operateCost: cents(d.OPERATE_COST),
      np: cents(d.NETPROFIT),
      parentNp: cents(d.PARENT_NETPROFIT),
      deductParentNp: cents(d.DEDUCT_PARENT_NETPROFIT),
      operateProfit: cents(d.OPERATE_PROFIT),
      basicEps: num(d.BASIC_EPS),
      rdExpense: cents(d.RESEARCH_EXPENSE),
      periodExpense: sumCents(d.SALE_EXPENSE, d.MANAGE_EXPENSE, d.RESEARCH_EXPENSE, d.FINANCE_EXPENSE),
      creditImpairmentLoss: loss(d.CREDIT_IMPAIRMENT_INCOME),
      assetImpairmentLoss: loss(d.ASSET_IMPAIRMENT_INCOME),
    }
  }
  return {
    ...base,
    salesReceived: cents(d.SALES_SERVICES),
    ocf: cents(d.NETCASH_OPERATE),
    capex: cents(d.CONSTRUCT_LONG_ASSET),
    icf: cents(d.NETCASH_INVEST),
    borrowReceived: cents(d.RECEIVE_LOAN_CASH),
    debtRepaid: cents(d.PAY_DEBT_CASH),
    dividendInterestPaid: cents(d.ASSIGN_DIVIDEND_PORFIT),
    fcfFinancing: cents(d.NETCASH_FINANCE),
    cceAdd: cents(d.CCE_ADD),
    endCce: cents(d.END_CCE),
  }
}

export interface StatementPage {
  items: FinStatementPart[]
  pages: number
  count: number
}

/** 某张报表在某个报告期的第 page 页 */
export async function fetchStatementPage(kind: StatementKind, reportDate: string, page: number): Promise<StatementPage> {
  const { reportName, columns: allColumns } = STATEMENT_REPORTS[kind]
  for (let attempt = 0; ; attempt++) {
    const columns = liveColumns(kind, allColumns)
    const url = datacenterUrl(reportName, columns.join(','), `(REPORT_DATE='${reportDate}')`, page, FIN_PAGE_SIZE, 'SECURITY_CODE')
    const json = await getJson<DatacenterResponse>('statement', url, DATACENTER_RETRY)
    // 字段不存在：去掉这个字段后重发（最多去掉 MAX_DROPPED_COLUMNS 个）
    const missing = missingColumnOf(json)
    if (missing && columns.includes(missing) && attempt < MAX_DROPPED_COLUMNS) {
      let dropped = droppedColumns.get(kind)
      if (!dropped) {
        dropped = new Set()
        droppedColumns.set(kind, dropped)
      }
      dropped.add(missing)
      continue
    }
    const result = json?.result
    if (!result || !Array.isArray(result.data)) throw new DataSourceError('statement', `报表 ${reportName} 报告期 ${reportDate} 响应缺少 result.data`)
    const items: FinStatementPart[] = []
    for (const d of result.data) {
      const row = parseStatementRow(kind, d, reportDate)
      if (row) items.push(row)
    }
    return { items, pages: num(result.pages) ?? 1, count: num(result.count) ?? items.length }
  }
}

/** 个股分红明细（含未实施，调用方按除权日过滤） */
export async function fetchDividends(code: string): Promise<DividendRecord[]> {
  const columns = 'REPORT_DATE,ASSIGN_PROGRESS,PRETAX_BONUS_RMB,EX_DIVIDEND_DATE,TOTAL_SHARES,IMPL_PLAN_PROFILE'
  const url = datacenterUrl('RPT_SHAREBONUS_DET', columns, `(SECURITY_CODE="${code}")`, 1, 50, 'REPORT_DATE')
  const sortUrl = url.replace('sortTypes=1', 'sortTypes=-1')
  const json = await getJson<DatacenterResponse>('dividend', sortUrl, DATACENTER_RETRY)
  const data = json?.result?.data
  if (!Array.isArray(data)) throw new DataSourceError('dividend', `代码 ${code} 响应缺少 result.data`)
  const out: DividendRecord[] = []
  for (const d of data) {
    out.push({
      reportDate: ymd(d.REPORT_DATE) ?? '',
      exDate: ymd(d.EX_DIVIDEND_DATE) ?? '',
      dpsPretax: num(d.PRETAX_BONUS_RMB) === null ? null : (num(d.PRETAX_BONUS_RMB) as number) / 10,
      totalShares: num(d.TOTAL_SHARES),
      planText: str(d.IMPL_PLAN_PROFILE) || null,
    })
  }
  return out
}

export interface PeHistoryPoint {
  date: string
  peTtm: number | null
}

/** 个股 PE(TTM) 历史（按日期升序） */
export async function fetchPeHistory(code: string, pageSize = 1300): Promise<PeHistoryPoint[]> {
  const columns = 'TRADE_DATE,PE_TTM,PB_MRQ'
  const url = datacenterUrl('RPT_VALUEANALYSIS_DET', columns, `(SECURITY_CODE="${code}")`, 1, pageSize, 'TRADE_DATE').replace(
    'sortTypes=1',
    'sortTypes=-1',
  )
  const json = await getJson<DatacenterResponse>('pe', url, DATACENTER_RETRY)
  const data = json?.result?.data
  if (!Array.isArray(data)) throw new DataSourceError('pe', `代码 ${code} 响应缺少 result.data`)
  const points: PeHistoryPoint[] = []
  for (const d of data) {
    const date = ymd(d.TRADE_DATE)
    if (!date) continue
    points.push({ date, peTtm: num(d.PE_TTM) })
  }
  return points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}
