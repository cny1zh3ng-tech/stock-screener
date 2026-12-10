import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type { FinQuarter, FinStatement, Indicator, Quote, QuoteSource, StatementKind, StockBasic } from '../types'
import type { BoardInfo, DividendRecord } from '../types'
import { buildSnapshot, hasColumnData, hasStatementData, type Snapshot } from '../core/screener'
import { computeIndicator, quarterEnds } from '../core/indicators'
import { isTradingTime } from '../core/calendar'
import { formatTime, todayString } from '../core/money'
import { Repository } from '../data/repository'
import { logError, logPerf, db } from '../data/db'
import {
  fetchFastQuotes,
  fetchAllMarketPages,
  fetchFinQuarterPage,
  fetchStatementPage,
  DataSourceError,
  isConnectionDropped,
  isOffline,
  setQuoteCooldownUntil,
  QUOTE_COOLDOWN_MS,
  sleep,
  type FastQuote,
  type FinStatementPart,
  type MarketQuoteRow,
} from '../data/sources/eastmoney'
import { fetchTencentFastQuotes, fetchTencentMarketQuotes } from '../data/sources/tencent'
import {
  downloadStaticPack,
  fetchStaticManifest,
  fetchStaticStockList,
  toBoardInfoRows,
  toDividendRecords,
} from '../data/sources/staticPack'
import { useSettingsStore } from './settings'

export type MarketStatus = 'idle' | 'loading' | 'ready' | 'error'

/** 行情失败的原因，决定提示文案与重试按钮：
 * cooldown=数据源按网络地址限制访问（冷却中）；offline=设备离线；incomplete=数据不完整；source=其他数据源异常 */
export type MarketErrorKind = 'cooldown' | 'offline' | 'incomplete' | 'source' | null

export interface MarketProgress {
  label: string
  done: number
  total: number
}

/** 全市场行情超过该时长未刷新，进入筛选页时触发刷新 */
export const MARKET_TTL_MS = 5 * 60 * 1000

/** 自动重试每日数据（季度财务、三大报表）的最小间隔 */
export const DAILY_RETRY_MS = 10 * 60 * 1000

/** 披露期结束后，各报告期的报表每隔这么多天重新下载一次（补上期间新上市的股票与更正的数据） */
export const STATEMENT_RECHECK_DAYS = 7

/** 报表某一页请求失败后的重试等待（毫秒）；数据中心偶发“返回数据为空 / 服务器繁忙”，稍后重试通常可以恢复 */
let statementRetryWaits = [3000, 8000]

/** 测试用：替换报表页的重试等待时间 */
export function setStatementRetryWaits(waits: number[]): void {
  statementRetryWaits = waits
}

/** 报告期的法定披露截止日：过了这一天，这个报告期基本不会再有新的披露 */
export function disclosureDeadline(reportDate: string): string {
  const y = Number(reportDate.slice(0, 4))
  const md = reportDate.slice(5)
  if (md === '03-31') return `${y}-04-30`
  if (md === '06-30') return `${y}-08-31`
  if (md === '09-30') return `${y}-10-31`
  return `${y + 1}-04-30`
}

const STATEMENT_LABEL: Record<StatementKind, string> = { balance: '资产负债表', income: '利润表', cashflow: '现金流量表' }

const QUOTE_SOURCE_LABEL: Record<QuoteSource, string> = { eastmoney: '东方财富', tencent: '腾讯' }

/** 失败来自备用行情来源（腾讯）：保留旧数据并提示，不触发东方财富的冷却逻辑 */
function isTencentError(err: unknown): boolean {
  return err instanceof DataSourceError && err.api === 'tencent'
}

const repo = new Repository()

class MarketState {
  stocks = new Map<string, StockBasic>()
  quotes = new Map<string, Quote>()
  indicators = new Map<string, Indicator>()
  boards = new Map<string, BoardInfo>()
  dividends = new Map<string, DividendRecord[]>()
  fins = new Map<string, FinQuarter[]>()
  statements = new Map<string, FinStatement[]>()
  calendar: Set<string> | null = null
  calendarVersion: string | null = null
  swVersion: string | null = null
  dividendVersion: string | null = null
  dividendGeneratedAt: string | null = null
  quoteTime: number | null = null
  quoteSource: QuoteSource | null = null
  financeSyncDate: string | null = null
  /** 已完整下载的报表（键为“报告期|报表类型”，值为下载完成的日期）；保存在本地库里，应用被系统关闭后可以接着下载 */
  statementSynced = new Map<string, string>()
  /** 最近一次自动检查每日数据的时间 */
  dailyAttemptAt = 0
}

export const useMarketStore = defineStore('market', () => {
  const status = ref<MarketStatus>('idle')
  const snapshot = shallowRef<Snapshot | null>(null)
  const state = new MarketState()
  const progress = ref<MarketProgress | null>(null)
  const fastRefreshing = ref(false)
  const marketRefreshing = ref(false)
  const error = ref<string | null>(null)
  const errorKind = ref<MarketErrorKind>(null)
  /** 最近一次失败来自哪条路径，决定“重试”按钮走快路径还是全市场刷新 */
  const errorSource = ref<'fast' | 'market' | null>(null)
  const quoteTime = ref<number | null>(null)
  /** 最近一次成功更新的行情来源：东方财富（主）或腾讯（东方财富限制访问时的备用来源） */
  const quoteSource = ref<QuoteSource | null>(null)
  const financeSyncDate = ref<string | null>(null)
  const financeLatestReport = ref<string | null>(null)
  const dividendReady = ref(false)
  const dividendGeneratedAt = ref<string | null>(null)
  const swReady = ref(false)
  const lastFinanceError = ref<string | null>(null)
  /** 季度财务或三大报表正在后台同步（打开应用时或跨天后自动开始，不是用户点的“刷新”） */
  const financeSyncing = ref(false)
  const staticPackStale = ref(false)
  const persistedStorage = ref<boolean | null>(null)

  let inited = false
  let timer: ReturnType<typeof setInterval> | null = null
  let financeRunning = false
  let staticRunning = false
  let cooldownTimer: ReturnType<typeof setTimeout> | null = null

  /** 数据源冷却截止时间；null 表示不在冷却期 */
  const cooldownUntil = ref<number | null>(null)
  /** 最近一次“冷却期内手动重试”的时间：30 分钟内最多触发一次 */
  const manualRetryAt = ref(0)
  /** 非错误类的提示：备用来源未返回部分股票（沿用上次数据） */
  const fastHint = ref<string | null>(null)

  const quoteTimeLabel = computed(() => (quoteTime.value ? formatTime(quoteTime.value) : null))
  const quoteSourceLabel = computed(() => (quoteSource.value ? QUOTE_SOURCE_LABEL[quoteSource.value] : ''))
  /** 备用行情来源（腾讯）不提供 60 日涨幅：快照里所有股票的该指标都为空时，对应筛选条件置灰 */
  const chg60dAvailable = computed(() => (snapshot.value ? hasColumnData(snapshot.value, 'chg60d') : true))
  /** 三大报表数据是否已有（没有时财务报表条件置灰） */
  const finReady = computed(() => (snapshot.value ? hasStatementData(snapshot.value) : false))
  /** 报表数据对应的最新报告期 */
  const finReportDate = computed(() => {
    let latest: string | null = null
    for (const rows of state.statements.values()) {
      for (const r of rows) if (!latest || r.reportDate > latest) latest = r.reportDate
    }
    return latest
  })
  /** 上市日期未知的股票数量；这些股票不受“排除上市不满一年”开关影响 */
  const listDateUnknown = computed(() => snapshot.value?.listDateUnknown ?? 0)
  const coolingDown = computed(() => cooldownUntil.value !== null && Date.now() < cooldownUntil.value)
  const cooldownLabel = computed(() => (cooldownUntil.value ? formatTime(cooldownUntil.value) : ''))
  const manualRetryAvailable = computed(() => Date.now() - manualRetryAt.value >= QUOTE_COOLDOWN_MS)
  /** 提示条按钮文案：冷却中显示“立即重试”；本次冷却期已手动重试过则不再显示按钮 */
  const errorActionText = computed(() => (errorKind.value === 'cooldown' ? (manualRetryAvailable.value ? '立即重试' : '') : '重试'))
  /** 启动页（首次打开且没有行情）失败时的原因说明与下一步 */
  const errorHint = computed(() => {
    switch (errorKind.value) {
      case 'cooldown':
        return '东方财富按请求频率限制了行情接口，冷却时间到后会自动重试，通常可以恢复。期间行情改用腾讯备用来源更新（腾讯不提供上市日期、60 日涨幅、行业与板块归属，这些条件暂不可用）。如果长时间不恢复，可以换一个网络（例如手机流量）后再重试。请勿频繁点击重试，连续请求会延长限制时间。'
      case 'offline':
        return '设备当前没有连接网络。请连接 Wi-Fi 或移动数据后重试；已经同步到本机的数据不会丢失。'
      case 'incomplete':
        return '行情列表没有完整返回。为避免显示残缺的结果，本次没有写入，稍后重试即可。'
      default:
        return '行情与财务数据来自东方财富公开接口。首次同步先下载基础数据与季度财务，最后更新全市场行情（约 60 次请求，需要 1 分钟以上）；已有行情时日常只更新自选与持仓，请勿连续点击重试。'
    }
  })
  /** 非错误类的提示：冷却中（行情改走腾讯备用来源）、备用来源未返回部分股票（沿用上次数据） */
  const sourceNotice = computed(() => {
    const parts: string[] = []
    if (coolingDown.value && errorKind.value !== 'cooldown') {
      parts.push(`东方财富暂时限制访问，全市场行情将于 ${cooldownLabel.value} 后自动重试；期间行情改用腾讯备用来源`)
    }
    if (fastHint.value) parts.push(fastHint.value)
    return parts.join('；') || null
  })
  const isTradingNow = computed(() => (typeof document !== 'undefined' && isTradingTime(new Date(), state.calendar) ? true : false))

  function rebuildSnapshot() {
    const t0 = performance.now()
    snapshot.value = buildSnapshot({
      stocks: [...state.stocks.values()].sort((a, b) => a.code.localeCompare(b.code)),
      quotes: state.quotes,
      indicators: state.indicators,
      statements: state.statements,
      boards: state.boards,
      swLoaded: !!state.swVersion,
    })
    logPerf('snapshot_build', performance.now() - t0)
  }

  function quoteOf(code: string): Quote | undefined {
    return state.quotes.get(code)
  }

  function stockOf(code: string): StockBasic | undefined {
    return state.stocks.get(code)
  }

  function indicatorOf(code: string): Indicator | undefined {
    return state.indicators.get(code)
  }

  function dividendsOf(code: string): DividendRecord[] {
    return state.dividends.get(code) ?? []
  }

  /** 启动：先显示缓存，再后台刷新 */
  async function init() {
    if (inited) return
    inited = true
    status.value = 'loading'
    const settings = useSettingsStore()
    await settings.load()
    const t0 = performance.now()
    const bundle = await repo.loadBundle()
    state.stocks = bundle.stocks
    state.quotes = bundle.quotes
    state.indicators = bundle.indicators
    state.boards = bundle.boards
    state.dividends = bundle.dividends
    state.calendar = bundle.calendar
    state.calendarVersion = bundle.calendarVersion
    state.swVersion = bundle.swVersion
    state.dividendVersion = bundle.dividendVersion
    state.dividendGeneratedAt = bundle.dividendGeneratedAt
    state.quoteTime = bundle.quoteTime
    state.quoteSource = bundle.quoteSource
    state.financeSyncDate = bundle.financeSyncDate
    quoteTime.value = bundle.quoteTime
    quoteSource.value = bundle.quoteSource
    financeSyncDate.value = bundle.financeSyncDate
    dividendReady.value = bundle.dividendVersion !== null && bundle.dividendVersion !== '' && bundle.dividends.size > 0
    dividendGeneratedAt.value = bundle.dividendGeneratedAt
    swReady.value = !!bundle.swVersion
    manualRetryAt.value = bundle.quoteManualRetryAt
    if (bundle.quoteCooldownUntil > Date.now()) {
      cooldownUntil.value = bundle.quoteCooldownUntil
      setQuoteCooldownUntil(bundle.quoteCooldownUntil)
      scheduleCooldownEnd(bundle.quoteCooldownUntil)
    } else if (bundle.quoteCooldownUntil) {
      // 上次退出时仍在冷却，现在已到期：清掉本地记录
      setQuoteCooldownUntil(0)
      void repo.setQuoteCooldown(0, manualRetryAt.value).catch(() => undefined)
    }
    if (bundle.lastMarketSyncError) {
      error.value = bundle.lastMarketSyncError
      errorSource.value = bundle.lastMarketSyncErrorSource ?? (bundle.lastMarketSyncError.includes('更新失败') ? 'fast' : 'market')
      errorKind.value = coolingDown.value ? 'cooldown' : errorKindFromText(bundle.lastMarketSyncError)
    }
    const fins = await repo.allFinQuarters()
    groupFins(fins)
    state.statements = groupStatements(await repo.allFinStatements())
    state.statementSynced = new Map(Object.entries(await repo.getStatementSynced()))
    // 启动时按当前的行情和财务数据重算一遍指标（只在内存里，不写库），
    // 避免上次保存的指标停留在旧行情上（例如上次行情没有总市值时 ROE 会算不出来）
    recomputeIndicators(undefined, false)
    financeLatestReport.value = latestReport()
    rebuildSnapshot()
    logPerf('cold_start_cache_render', performance.now() - t0)
    if (bundle.quoteTime) status.value = 'ready'

    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      navigator.storage.persist().then((ok) => (persistedStorage.value = ok)).catch(() => (persistedStorage.value = false))
    }
    pruneLogsSoon()

    const hasQuotes = state.quotes.size > 0
    const hasFins = state.fins.size > 0
    await syncStaticPack()
    if (!hasQuotes || !hasFins) {
      await firstSync()
    } else {
      void refreshFast()
      void syncFinance(false)
    }
    startTimer()
  }

  /**
   * 首次同步：先拉季度财务（数据中心接口），最后才拉全市场行情（行情列表接口，最容易被限制）。
   * 基础数据包已在 init 里先于这里同步。manual=true 表示用户点了“立即重试”，冷却期内允许手动重试一次。
   */
  async function firstSync(manual = false) {
    error.value = null
    progress.value = { label: '正在连接数据源…', done: 0, total: 1 }
    try {
      if (state.fins.size === 0) await syncFinance(false, true)
    } catch (err) {
      lastFinanceError.value = describe(err)
      logError('finance_first_sync', describe(err), String((err as Error)?.stack ?? ''))
    }
    if (state.quotes.size === 0) {
      const ok = await refreshMarket(manual)
      if (!ok) {
        status.value = 'error'
        progress.value = null
        return
      }
    }
    progress.value = null
    status.value = 'ready'
  }

  /** 启动页“立即重试”：按失败原因重试；重试后仍未拿到行情时回到错误页 */
  async function retryFromBoot(): Promise<void> {
    if (status.value === 'loading') return
    status.value = 'loading'
    await firstSync(true)
    if (status.value === 'loading') status.value = 'error'
  }

  function pruneLogsSoon() {
    setTimeout(() => {
      import('../data/db').then((m) => m.pruneLogs()).catch(() => undefined)
    }, 3000)
  }

  function groupStatements(rows: FinStatement[]): Map<string, FinStatement[]> {
    const map = new Map<string, FinStatement[]>()
    for (const r of rows) {
      const list = map.get(r.code) ?? []
      list.push(r)
      map.set(r.code, list)
    }
    return map
  }

  function groupFins(rows: FinQuarter[]) {
    const map = new Map<string, FinQuarter[]>()
    for (const r of rows) {
      const list = map.get(r.code) ?? []
      list.push(r)
      map.set(r.code, list)
    }
    state.fins = map
  }

  function latestReport(): string | null {
    let best: string | null = null
    for (const list of state.fins.values()) {
      for (const f of list) if (!best || f.reportDate > best) best = f.reportDate
    }
    return best
  }

  /** 界面“重试”按钮统一入口：按最近一次失败的路径重试 */
  async function retryLast(): Promise<boolean> {
    if (errorSource.value === 'market') return refreshMarket(true)
    return refreshFast()
  }

  /* ---------------- 数据源冷却 ---------------- */

  function cooldownMessage(suffix: string): string {
    return `数据源暂时限制访问，将于 ${cooldownLabel.value} 后自动重试${suffix}`
  }

  const staleSuffix = () => (state.quotes.size > 0 && quoteTimeLabel.value ? `，正在显示 ${quoteTimeLabel.value} 的行情` : '')

  function setMarketError(kind: MarketErrorKind, message: string, source: 'fast' | 'market') {
    error.value = message
    errorKind.value = kind
    errorSource.value = source
    void repo.setMarketSyncError(message, source).catch(() => undefined)
  }

  /** 行情列表接口连接被断开：进入 30 分钟冷却，期间不发任何列表类行情请求 */
  async function startCooldown(): Promise<void> {
    const until = Date.now() + QUOTE_COOLDOWN_MS
    cooldownUntil.value = until
    setQuoteCooldownUntil(until)
    scheduleCooldownEnd(until)
    await repo.setQuoteCooldown(until, manualRetryAt.value).catch((err) => logError('cooldown_write', describe(err)))
  }

  async function clearCooldown(): Promise<void> {
    cooldownUntil.value = null
    setQuoteCooldownUntil(0)
    await repo.setQuoteCooldown(0, manualRetryAt.value).catch(() => undefined)
  }

  /** 冷却到期：清掉“冷却中”的提示；页面在前台时自动重试一次全市场行情 */
  function scheduleCooldownEnd(until: number) {
    if (cooldownTimer) clearTimeout(cooldownTimer)
    cooldownTimer = setTimeout(
      async () => {
        cooldownTimer = null
        await clearCooldown()
        await settleAfterCooldown()
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') void refreshMarket(false)
      },
      Math.min(until - Date.now() + 1000, 2147483647),
    )
    if (typeof cooldownTimer === 'object' && typeof cooldownTimer.unref === 'function') cooldownTimer.unref()
  }

  async function settleAfterCooldown(): Promise<void> {
    if (errorKind.value !== 'cooldown' || coolingDown.value) return
    error.value = null
    errorKind.value = null
    errorSource.value = null
    await repo.setMarketSyncError('', null).catch(() => undefined)
  }

  /* ---------------- 快路径 ---------------- */

  /** 自选 + 持仓行情快路径；codes 由调用方提供（默认从自选与成交表汇总）。
   * 东方财富 ulist 连接被断开或处于冷却期时，本轮改用腾讯批量行情（只切换一次，不回到东方财富重试） */
  async function refreshFast(codes?: string[]): Promise<boolean> {
    const list = codes ?? (await loadTrackedCodes())
    const stocks = list.map((c) => state.stocks.get(c)).filter((s): s is StockBasic => !!s)
    if (!stocks.length) return true
    if (fastRefreshing.value) return false
    fastRefreshing.value = true
    fastHint.value = null
    const t0 = performance.now()
    try {
      const em = await fetchFastQuotes(stocks)
      let fast: FastQuote[] = em.quotes
      let source: QuoteSource = 'eastmoney'
      if (em.fallback) {
        if (!coolingDown.value) await startCooldown()
        const tx = await fetchTencentFastQuotes(stocks)
        fast = tx.items
        source = 'tencent'
        if (tx.missing) fastHint.value = `腾讯备用行情未返回 ${tx.missing} 只自选或持仓股票，沿用上次数据`
      }
      const now = Date.now()
      for (const f of fast) {
        const prev = state.quotes.get(f.code)
        if (!prev) continue
        state.quotes.set(f.code, {
          ...prev,
          price: f.price,
          prevClose: f.prevClose,
          changePct: f.changePct,
          totalMv: f.totalMv,
          peTtm: f.peTtm,
          suspended: f.suspended,
        })
      }
      await repo.mergeFastQuotes(fast, now, source)
      state.quoteTime = now
      state.quoteSource = source
      quoteTime.value = now
      quoteSource.value = source
      recomputeIndicators(fast.map((f) => f.code))
      rebuildSnapshot()
      logPerf('fast_path_refresh', performance.now() - t0)
      return true
    } catch (err) {
      const suffix = staleSuffix()
      if (isTencentError(err)) {
        // 备用来源失败：保留旧数据并提示，不回到东方财富重试
        setMarketError('source', `腾讯备用行情更新失败，自选与持仓行情暂未更新${suffix}`, 'fast')
      } else if (isOffline()) {
        setMarketError('offline', `网络不可用，行情更新失败${suffix}`, 'fast')
      } else if (isConnectionDropped(err)) {
        await startCooldown()
        setMarketError('cooldown', cooldownMessage(`，自选与持仓行情暂未更新${suffix}`), 'fast')
      } else {
        setMarketError('source', `行情更新失败${suffix}`, 'fast')
      }
      logError('fast_path', describe(err))
      return false
    } finally {
      fastRefreshing.value = false
    }
  }

  async function loadTrackedCodes(): Promise<string[]> {
    const watch = await db.watchlist.toArray()
    const trades = await db.trade.toArray()
    const set = new Set<string>()
    for (const w of watch) if (!w.deletedAt) set.add(w.code)
    for (const t of trades) if (!t.deletedAt) set.add(t.code)
    return [...set]
  }

  /* ---------------- 慢路径：全市场 ---------------- */

  /** 进入筛选页时调用：数据超过 5 分钟且处于交易时段才刷新 */
  async function ensureMarketFresh() {
    const last = state.quoteTime ?? 0
    if (Date.now() - last < MARKET_TTL_MS) return
    if (!isTradingTime(new Date(), state.calendar)) return
    await refreshMarket(false)
  }

  /**
   * 全市场行情。每一轮只走一条来源链路：
   * - 东方财富：串行分页（页间 600–900 毫秒）；任何一页失败立即结束并保留旧数据。
   * - 东方财富本轮因连接被断开失败，或处于冷却期：整轮改用腾讯批量行情（只切换一次，不回到东方财富重试）。
   * manual=true 为用户主动点击（重试 / 立即更新）：冷却期内允许对东方财富触发一次，之后 30 分钟内不再放行；
   * 不放行时仍会用腾讯完成这次更新。
   */
  async function refreshMarket(manual: boolean): Promise<boolean> {
    if (marketRefreshing.value) return false
    if (coolingDown.value) {
      if (!manual || !manualRetryAvailable.value) return runMarketRefresh(loadAndWriteMarketFromTencent)
      manualRetryAt.value = Date.now()
      await clearCooldown()
    }
    return runMarketRefresh(async () => {
      try {
        const { items, total } = await fetchAllMarketPages({
          onPage: (done, pages) => {
            progress.value = { label: '正在更新全市场行情', done, total: pages }
          },
        })
        // 完整性校验：行数明显少于接口声明的总数时不写入
        if (items.length < total * 0.95) {
          setMarketError('incomplete', `行情数据不完整（${items.length}/${total}），${state.quotes.size > 0 ? '已保留上次数据' : '本次未写入'}`, 'market')
          return false
        }
        return writeMarket(items, 'eastmoney')
      } catch (err) {
        if (!isConnectionDropped(err) && !(err instanceof DataSourceError && err.kind === 'cooldown')) throw err
        // 东方财富连接被断开：进入 30 分钟冷却，本轮改用腾讯完成（只切换一次）
        await startCooldown()
        return loadAndWriteMarketFromTencent()
      }
    })
  }

  /** 一轮全市场刷新的公共部分：进度、耗时、失败分类；行情是否取得以及来自哪个来源由 run 决定 */
  async function runMarketRefresh(run: () => Promise<boolean>): Promise<boolean> {
    marketRefreshing.value = true
    const t0 = performance.now()
    try {
      const ok = await run()
      if (ok) logPerf('market_refresh_total', performance.now() - t0)
      return ok
    } catch (err) {
      logError('market_refresh', describe(err))
      const suffix = staleSuffix()
      if (isTencentError(err)) {
        // 备用来源失败：保留旧数据并提示，不回到东方财富重试
        setMarketError('source', `腾讯备用行情更新失败，全市场行情暂未更新${suffix}`, 'market')
      } else if (isOffline()) {
        setMarketError('offline', `网络不可用，无法更新全市场行情${suffix}`, 'market')
      } else if (isConnectionDropped(err)) {
        await startCooldown()
        setMarketError('cooldown', cooldownMessage(`，全市场行情暂不更新${suffix}`), 'market')
      } else if (err instanceof DataSourceError && err.kind === 'cooldown') {
        setMarketError('cooldown', cooldownMessage(`，全市场行情暂不更新${suffix}`), 'market')
      } else {
        const reason = err instanceof DataSourceError && err.kind === 'http' ? '数据源返回异常' : '无法连接数据源'
        setMarketError('source', `${reason}${suffix}`, 'market')
      }
      return false
    } finally {
      marketRefreshing.value = false
      if (progress.value && progress.value.label.startsWith('正在更新全市场')) progress.value = null
    }
  }

  /**
   * 用腾讯备用来源更新全市场行情。股票清单取本地股票表，首次安装（本地没有股票）时取静态数据包 stock_list.json。
   * 腾讯提供的数据项覆盖到快照；腾讯没有的数据项保留本地已有值。腾讯请求失败时抛出，由调用方保留旧数据并提示。
   */
  async function loadAndWriteMarketFromTencent(): Promise<boolean> {
    fastHint.value = null
    let base: Array<Pick<StockBasic, 'code' | 'market' | 'name'>> = [...state.stocks.values()]
    if (!base.length) {
      const pack = await fetchStaticStockList()
      if (!pack?.items?.length) throw new DataSourceError('stock_list', '读取不到股票清单（stock_list.json）', 'invalid')
      base = pack.items
    }
    const { items, missing } = await fetchTencentMarketQuotes(
      base.map((b) => b.code),
      {
        onPage: (done, total) => {
          progress.value = { label: '正在更新全市场行情（备用来源）', done, total }
        },
      },
    )
    // 完整性校验：腾讯返回的只数明显少于清单时不写入（不能整批用旧行情或空值顶替）
    if (items.length < base.length * 0.95) {
      setMarketError('incomplete', `行情数据不完整（${items.length}/${base.length}），${state.quotes.size > 0 ? '已保留上次数据' : '本次未写入'}`, 'market')
      return false
    }
    if (missing > 0) fastHint.value = `腾讯备用行情未返回 ${missing} 只股票，这些股票沿用上次数据`
    const rows = repo.mergeTencentMarketRows(base, items, state)
    return writeMarket(rows, 'tencent')
  }

  /** 写入一轮完整的全市场行情并退出错误状态 */
  async function writeMarket(rows: MarketQuoteRow[], source: QuoteSource): Promise<boolean> {
    const now = Date.now()
    const tWrite = performance.now()
    await repo.replaceMarket(rows, now, source)
    logPerf('market_snapshot_write', performance.now() - tWrite)
    applyMarketRows(rows, now)
    state.quoteSource = source
    quoteSource.value = source
    error.value = null
    errorKind.value = null
    errorSource.value = null
    await repo.setMarketSyncError('', null).catch(() => undefined)
    // 首次同步失败后，从其他入口（如页面提示条的重试、设置页的立即更新）成功拿到全市场行情时，也要退出错误页
    if (status.value !== 'ready') {
      progress.value = null
      status.value = 'ready'
    }
    return true
  }

  function applyMarketRows(rows: Array<Parameters<Repository['replaceMarket']>[0][number]>, now: number) {
    const boards = state.boards
    for (const r of rows) {
      state.stocks.set(r.stock.code, r.stock)
      state.quotes.set(r.stock.code, {
        code: r.stock.code,
        price: r.price,
        prevClose: r.prevClose,
        changePct: r.changePct,
        turnoverRate: r.turnoverRate,
        volumeRatio: r.volumeRatio,
        chg60d: r.chg60d,
        totalMv: r.totalMv,
        peTtm: r.peTtm,
        suspended: r.suspended,
      })
      const prev = boards.get(r.stock.code)
      boards.set(r.stock.code, {
        code: r.stock.code,
        swL1: prev?.swL1 ?? null,
        swL2: prev?.swL2 ?? null,
        emIndustry: r.emIndustry,
        region: r.region,
        concepts: r.concepts,
      })
    }
    state.quoteTime = now
    quoteTime.value = now
    recomputeIndicators()
    rebuildSnapshot()
  }

  /* ---------------- 财务与衍生指标 ---------------- */

  function recomputeIndicators(onlyCodes?: string[], persist = true) {
    const today = todayString()
    const codes = onlyCodes ?? [...state.stocks.keys()]
    const list: Indicator[] = []
    for (const code of codes) {
      const fins = state.fins.get(code)
      if (!fins || fins.length === 0) continue
      list.push(computeIndicator({ code, fins, dividends: state.dividends.get(code) ?? [], quote: state.quotes.get(code) ?? null, today }))
    }
    for (const ind of list) state.indicators.set(ind.code, ind)
    if (persist) void repo.putIndicators(list).catch((err) => logError('indicator_write', describe(err)))
    financeLatestReport.value = latestReport()
  }

  /** 三大报表是否已完整下载过：最近 6 个报告期的三张报表都有下载记录。否则按“首次下载”处理（没有记录的逐张补齐） */
  function statementsComplete(): boolean {
    for (const reportDate of quarterEnds(mostRecentQuarterEnd(todayString()), 6)) {
      for (const kind of ['balance', 'income', 'cashflow']) {
        if (!state.statementSynced.has(`${reportDate}|${kind}`)) return false
      }
    }
    return state.statements.size > 0
  }

  /** 每日首次打开更新季度财务；首次安装拉 8 个季度 */
  async function syncFinance(force: boolean, initial = false): Promise<void> {
    if (financeRunning) return
    const today = todayString()
    // 已经装过、当天已同步过季度财务，但三大报表还没有下载完整：仍要补下载报表
    const needStatements = !statementsComplete()
    if (!force && !initial && state.financeSyncDate === today && !needStatements) return
    financeRunning = true
    financeSyncing.value = true
    try {
      const mostRecent = mostRecentQuarterEnd(today)
      const quarters = initial ? quarterEnds(mostRecent, 8) : quarterEnds(mostRecent, 2)
      const collected: FinQuarter[] = []
      let failures = 0
      for (const [qi, q] of quarters.entries()) {
        try {
          const pages = await fetchQuarter(q)
          collected.push(...pages)
          if (pages.length === 0 && initial) {
            // 该报告期尚无数据（例如刚进入新季度），跳过
          }
        } catch (err) {
          failures += 1
          logError('finance_quarter', `${q}: ${describe(err)}`)
          // 网络不可用时不再逐个报告期重试（每个报告期带 1s/3s 退避，8 个季度会让用户等半分钟才看到错误）
          if (collected.length === 0 && describe(err).includes('网络请求失败')) {
            failures += quarters.length - qi - 1
            break
          }
        }
      }
      if (collected.length > 0) {
        for (const row of collected) {
          const list = state.fins.get(row.code) ?? []
          const idx = list.findIndex((f) => f.reportDate === row.reportDate)
          if (idx >= 0) list[idx] = row
          else list.push(row)
          state.fins.set(row.code, list)
        }
        await repo.putFinQuarters(collected)
      }
      state.financeSyncDate = today
      financeSyncDate.value = today
      await repo.setFinanceSync(latestReport(), today)
      recomputeIndicators()
      // 三大报表失败（数据中心偶发“返回数据为空”）不能让整次同步中断：季度财务已经更新，报表沿用上次数据并稍后重试
      let statementFailed = false
      try {
        await syncStatements(initial || needStatements)
      } catch (err) {
        statementFailed = true
        logError('finance_statements', describe(err))
      }
      rebuildSnapshot()
      if (failures > 0 && collected.length === 0) {
        lastFinanceError.value = initial ? '季度财务同步失败，请检查网络后重试' : '今日财务数据更新失败，沿用上次数据'
      } else if (statementFailed) {
        lastFinanceError.value = '财务报表更新失败，沿用上次数据；稍后回到前台或点主页“刷新”会自动重试'
      } else {
        lastFinanceError.value = failures > 0 ? `部分报告期财务数据更新失败（${failures} 个），沿用上次数据` : null
      }
    } catch (err) {
      // 写入本地库等意外错误：不能让同步中途抛出（主页的“刷新”会一直停在“刷新中”）
      logError('finance_sync', describe(err), String((err as Error)?.stack ?? ''))
      lastFinanceError.value = `财务数据同步出错（${describe(err)}），请稍后重试`
    } finally {
      financeRunning = false
      financeSyncing.value = false
    }
  }

  /** 某张报表在 day 那天下载过，今天是否需要重新下载：披露期内每天一次；之后每隔 STATEMENT_RECHECK_DAYS 天一次 */
  function statementDue(reportDate: string, day: string, today: string): boolean {
    if (today <= disclosureDeadline(reportDate)) return day !== today
    return (Date.parse(today) - Date.parse(day)) / 86400000 >= STATEMENT_RECHECK_DAYS
  }

  const STATEMENT_KINDS: StatementKind[] = ['balance', 'income', 'cashflow']

  async function persistStatementSynced(): Promise<void> {
    try {
      await repo.setStatementSynced(Object.fromEntries(state.statementSynced))
    } catch (err) {
      // 这只是“接着下载”用的记录，写不进去不影响已下载的数据
      logError('statement_sync_mark', describe(err))
    }
  }

  /** 报表某一页：偶发的“返回数据为空 / 服务器繁忙”稍后重试，最多 1 + 重试次数 次 */
  async function fetchStatementPageWithRetry(kind: StatementKind, reportDate: string, page: number) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetchStatementPage(kind, reportDate, page)
      } catch (err) {
        // 设备离线时不再重试
        if (attempt >= statementRetryWaits.length || describe(err).includes('网络请求失败')) throw err
        logError('statement_page_retry', `${reportDate} ${kind} 第 ${page} 页第 ${attempt + 1} 次失败：${describe(err)}`)
        await sleep(statementRetryWaits[attempt])
      }
    }
  }

  /**
   * 三大报表：按“报告期 × 报表类型”逐张取全市场。首次安装取最近 6 个报告期（TTM 需要去年同期与去年年报），
   * 之后只看最近 2 个报告期：披露期内每天重新下载一次（补上当天新披露的公司），之后每周一次。
   * 每张报表下载完就写入本地库并记下来；中途失败或应用被系统关闭，下次从没下载完的那张接着下载。
   */
  async function syncStatements(initial: boolean): Promise<void> {
    const today = todayString()
    const mostRecent = mostRecentQuarterEnd(today)
    const wanted = quarterEnds(mostRecent, initial ? 6 : 2)
    const todo: Array<[string, StatementKind]> = []
    for (const reportDate of wanted) {
      for (const kind of STATEMENT_KINDS) {
        const day = state.statementSynced.get(`${reportDate}|${kind}`)
        // 从未下载过的总是要下载；下载过的按披露期与间隔决定是否重新下载
        if (!day || statementDue(reportDate, day, today)) todo.push([reportDate, kind])
      }
    }
    if (todo.length === 0) return
    let failed = 0
    for (const [reportDate, kind] of todo) {
      try {
        await downloadStatement(reportDate, kind)
      } catch (err) {
        // 一张报表失败不影响后面的报表（没下载完的下次接着下载）
        failed += 1
        logError('finance_statements', `${reportDate} ${kind}: ${describe(err)}`)
      }
    }
    if (failed > 0) throw new DataSourceError('statement', `${failed} 张报表下载失败`)
  }

  /** 下载某张报表的全部页并写入本地库 */
  async function downloadStatement(reportDate: string, kind: StatementKind): Promise<void> {
    const label = `正在同步财务报表（${reportTypeLabel(reportDate)} ${STATEMENT_LABEL[kind]}）`
    const parts: FinStatementPart[] = []
    let pages = 1
    for (let p = 1; ; p++) {
      progress.value = { label, done: p - 1, total: pages }
      const res = await fetchStatementPageWithRetry(kind, reportDate, p)
      parts.push(...res.items)
      pages = Math.max(1, res.pages)
      if (p >= pages) break
      await sleep(120)
    }
    progress.value = { label, done: pages, total: pages }
    // 与本地已有的同一报告期的行合并：三张报表各自独立保存，一张失败不影响另外两张
    const rows: FinStatement[] = []
    for (const part of parts) {
      const list = state.statements.get(part.code) ?? []
      const at = list.findIndex((r) => r.reportDate === part.reportDate)
      const row = { ...(at >= 0 ? list[at] : { code: part.code, reportDate: part.reportDate, noticeDate: part.noticeDate }), ...part } as FinStatement
      if (at >= 0) list[at] = row
      else list.push(row)
      state.statements.set(part.code, list)
      rows.push(row)
    }
    await repo.putFinStatements(rows)
    state.statementSynced.set(`${reportDate}|${kind}`, todayString())
    await persistStatementSynced()
  }

  async function fetchQuarter(reportDate: string): Promise<FinQuarter[]> {
    const first = await fetchFinQuarterPage(reportDate, 1)
    const items = [...first.items]
    const pages = Math.max(1, first.pages)
    const label = `正在同步季度财务（${reportTypeLabel(reportDate)}）`
    for (let p = 2; p <= pages; p++) {
      progress.value = { label, done: p - 1, total: pages }
      const res = await fetchFinQuarterPage(reportDate, p)
      items.push(...res.items)
      await sleep(100)
    }
    progress.value = { label, done: pages, total: pages }
    return items
  }
  /* ---------------- 静态数据包 ---------------- */

  async function syncStaticPack(): Promise<void> {
    if (staticRunning) return
    staticRunning = true
    try {
      const manifest = await fetchStaticManifest()
      if (!manifest) return
      const needSw = !!manifest.sw_version && manifest.sw_version !== state.swVersion
      const needCalendar = !!manifest.calendar_version && manifest.calendar_version !== state.calendarVersion
      const needDiv = !!manifest.dividends_version && manifest.dividends_version !== state.dividendVersion
      if (!needSw && !needCalendar && !needDiv) return
      const pack = await downloadStaticPack({ sw: needSw, calendar: needCalendar, dividends: needDiv })
      if (pack.sw && pack.sw.version) {
        const rows = toBoardInfoRows(pack.sw)
        await repo.applySwIndustry(rows, pack.sw.version)
        for (const r of rows) {
          const prev = state.boards.get(r.code) ?? { code: r.code, swL1: null, swL2: null, emIndustry: null, region: null, concepts: [] }
          state.boards.set(r.code, { ...prev, swL1: r.swL1, swL2: r.swL2 })
        }
        state.swVersion = pack.sw.version
        swReady.value = true
        rebuildSnapshot()
      }
      if (pack.calendar && pack.calendar.version) {
        await repo.applyCalendar(pack.calendar.dates, pack.calendar.version)
        state.calendar = new Set(pack.calendar.dates)
        state.calendarVersion = pack.calendar.version
      }
      if (pack.dividends && pack.dividends.version) {
        const map = new Map<string, DividendRecord[]>()
        for (const [code, items] of Object.entries(pack.dividends.items ?? {})) {
          map.set(code, toDividendRecords(items))
        }
        await repo.applyDividends(map, pack.dividends.version, pack.dividends.generated_at ?? '')
        state.dividends = map
        state.dividendVersion = pack.dividends.version
        dividendReady.value = map.size > 0
        dividendGeneratedAt.value = pack.dividends.generated_at ?? null
        recomputeIndicators()
        rebuildSnapshot()
      }
      checkDividendStale()
    } catch (err) {
      logError('static_pack', describe(err))
    } finally {
      staticRunning = false
    }
  }

  function checkDividendStale() {
    if (!dividendGeneratedAt.value) return
    const days = (Date.now() - new Date(dividendGeneratedAt.value + 'T00:00:00').getTime()) / 86400000
    staticPackStale.value = days > 14
  }

  /** 详情页按需拉取的个股分红：合并进内存与本地库，股息支付率可据此兜底计算 */
  async function mergeDividendsForCode(code: string, records: DividendRecord[]): Promise<void> {
    if (!records.length) return
    const merged = new Map<string, DividendRecord>()
    for (const d of state.dividends.get(code) ?? []) merged.set(`${d.reportDate}|${d.exDate}`, d)
    for (const d of records) merged.set(`${d.reportDate}|${d.exDate}`, d)
    const list = [...merged.values()]
    state.dividends.set(code, list)
    await repo.saveDividendsForCode(code, records).catch((err) => logError('dividend_write', describe(err)))
    recomputeIndicators([code])
    rebuildSnapshot()
  }

  /* ---------------- 定时刷新 ---------------- */

  /**
   * 用户主动刷新（主页右上角的“刷新”）：更新全市场行情，并补做每日一次的检查——
   * 季度财务与三大报表当天还没同步过时一并同步，分红汇总等静态数据有新版本时一并更新。当天已同步过的直接跳过。
   */
  async function refreshNow(): Promise<boolean> {
    try {
      const ok = await refreshMarket(true)
      try {
        await syncDaily(true)
      } catch (err) {
        logError('daily_sync', describe(err), String((err as Error)?.stack ?? ''))
        lastFinanceError.value = `财务数据同步出错（${describe(err)}），请稍后重试`
      }
      return ok
    } finally {
      // 同步结束后清掉进度文字，避免残留的“正在同步……”让人误以为还在进行
      progress.value = null
    }
  }

  /** 每日一次的检查：季度财务、三大报表与静态数据包。应用在后台挂起时不会重新启动，所以除了启动时，回到前台与手动刷新时也要检查 */
  async function syncDaily(manual = false): Promise<void> {
    // 自动重试最多每 10 分钟一次，避免数据中心繁忙时频繁请求；用户点“刷新”不受此限制
    if (!manual && Date.now() - state.dailyAttemptAt < DAILY_RETRY_MS) return
    state.dailyAttemptAt = Date.now()
    // 上一次同步有报告期或报表失败时不再等第二天：这次补齐
    await syncFinance(lastFinanceError.value !== null)
    await syncStaticPack()
  }

  function startTimer() {
    if (timer) return
    const tick = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (!isTradingTime(new Date(), state.calendar)) return
      const interval = useSettingsStore().settings.refreshIntervalMin * 60000
      if (Date.now() - (state.quoteTime ?? 0) >= interval) {
        await refreshFast()
      }
    }
    timer = setInterval(tick, 30000)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible)
    }
  }

  function onVisible() {
    if (document.visibilityState !== 'visible') return
    // 冷却已到期（定时器可能在后台被浏览器延后）：先清掉“冷却中”的提示
    if (errorKind.value === 'cooldown' && !coolingDown.value) void settleAfterCooldown()
    // 从后台回到前台（应用可能挂起了几天）：补做每日一次的检查，当天已做过时不会产生任何请求
    void syncDaily()
    void refreshFast()
  }

  function stopTimer() {
    if (timer) clearInterval(timer)
    timer = null
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
  }

  return {
    status,
    snapshot,
    progress,
    fastRefreshing,
    marketRefreshing,
    error,
    errorKind,
    errorSource,
    errorActionText,
    errorHint,
    coolingDown,
    cooldownLabel,
    manualRetryAvailable,
    sourceNotice,
    retryLast,
    retryFromBoot,
    quoteTime,
    quoteTimeLabel,
    quoteSource,
    quoteSourceLabel,
    chg60dAvailable,
    listDateUnknown,
    financeSyncDate,
    financeLatestReport,
    dividendReady,
    dividendGeneratedAt,
    dividendReadyLabel: computed(() => (dividendReady.value ? '已就绪' : '数据准备中')),
    swReady,
    lastFinanceError,
    financeSyncing,
    finReady,
    finReportDate,
    staticPackStale,
    persistedStorage,
    isTradingNow,
    init,
    firstSync,
    refreshFast,
    refreshMarket,
    refreshNow,
    ensureMarketFresh,
    syncFinance,
    syncStaticPack,
    mergeDividendsForCode,
    quoteOf,
    stockOf,
    indicatorOf,
    dividendsOf,
    stopTimer,
  }
})

function mostRecentQuarterEnd(today: string): string {
  const y = Number(today.slice(0, 4))
  const md = today.slice(5)
  if (md >= '12-31') return `${y}-12-31`
  if (md >= '09-30') return `${y}-09-30`
  if (md >= '06-30') return `${y}-06-30`
  if (md >= '03-31') return `${y}-03-31`
  return `${y - 1}-12-31`
}

function reportTypeLabel(reportDate: string): string {
  const y = reportDate.slice(0, 4)
  const md = reportDate.slice(5)
  const name = md === '03-31' ? '一季报' : md === '06-30' ? '半年报' : md === '09-30' ? '三季报' : '年报'
  return `${y} ${name}`
}

/** 从持久化的错误文案恢复原因分类（旧版本没有保存分类时使用） */
function errorKindFromText(text: string): MarketErrorKind {
  if (text.includes('数据源暂时限制访问')) return 'cooldown'
  if (text.includes('网络不可用')) return 'offline'
  if (text.includes('不完整')) return 'incomplete'
  return 'source'
}

function describe(err: unknown): string {
  if (err instanceof DataSourceError) return err.message
  if (err instanceof Error) return err.message
  return String(err)
}
