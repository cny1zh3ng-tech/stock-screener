import type { AlertRule, BoardInfo, DividendRecord, FinQuarter, FinStatement, Indicator, Market, Quote, QuoteSource, StockBasic, Trade, WatchItem } from '../types'
import { SW_UNCLASSIFIED } from '../types'
import { db, getMeta, setMeta, type DividendRow, type FilterTemplate, type FinQuarterRow } from './db'
import { deriveBoard, type FastQuote, type MarketQuoteRow } from './sources/eastmoney'
import type { TencentMarketQuote } from './sources/tencent'

/** 全量内存数据（筛选快照与各页面共用） */
export interface DataBundle {
  stocks: Map<string, StockBasic>
  quotes: Map<string, Quote>
  indicators: Map<string, Indicator>
  boards: Map<string, BoardInfo>
  dividends: Map<string, DividendRecord[]>
  finCount: number
  latestReport: string | null
  quoteTime: number | null
  financeSyncDate: string | null
  swVersion: string | null
  calendar: Set<string> | null
  calendarVersion: string | null
  dividendVersion: string | null
  dividendGeneratedAt: string | null
  lastMarketSyncError: string | null
  /** 最近一次行情错误来自哪条路径（fast / market） */
  lastMarketSyncErrorSource: 'fast' | 'market' | null
  /** 最近一次成功更新的行情来源（meta 表 quote_source）；null 表示还没有行情 */
  quoteSource: QuoteSource | null
  /** 行情列表接口冷却截止时间（毫秒时间戳；0 或空表示不在冷却期） */
  quoteCooldownUntil: number
  /** 最近一次“冷却期内手动重试”的时间（毫秒时间戳；同一冷却期最多一次） */
  quoteManualRetryAt: number
}

function finId(code: string, reportDate: string): string {
  return `${code}#${reportDate}`
}

export class Repository {
  /* ---------- 读 ---------- */

  async loadBundle(): Promise<DataBundle> {
    const [stocks, quotes, fins, indicators, boards, dividendRows, metaRows] = await Promise.all([
      db.stock.toArray(),
      db.quote.toArray(),
      db.fin_quarter.toArray(),
      db.indicator.toArray(),
      db.board_map.toArray(),
      db.dividend.toArray(),
      db.meta.toArray(),
    ])
    const meta = new Map(metaRows.map((m) => [m.key, m.value]))
    const stockMap = new Map(stocks.map((s) => [s.code, s]))
    const quoteMap = new Map(quotes.map((q) => [q.code, q]))
    const boardMap = new Map(boards.map((b) => [b.code, b]))
    for (const row of dividendRows) {
      const b = boardMap.get(row.code) ?? { code: row.code, swL1: null, swL2: null, emIndustry: null, region: null, concepts: [] }
      boardMap.set(row.code, b)
    }
    const dividendMap = new Map<string, DividendRecord[]>()
    for (const row of dividendRows) {
      const list = dividendMap.get(row.code) ?? []
      list.push({ reportDate: row.reportDate, exDate: row.exDate, dpsPretax: row.dpsPretax, totalShares: row.totalShares, planText: row.planText })
      dividendMap.set(row.code, list)
    }
    const calendarRaw = meta.get('trade_calendar')
    let calendar: Set<string> | null = null
    if (calendarRaw) {
      try {
        const parsed = JSON.parse(calendarRaw) as { dates?: string[] }
        if (Array.isArray(parsed.dates)) calendar = new Set(parsed.dates)
      } catch {
        /* ignore */
      }
    }
    return {
      stocks: stockMap,
      quotes: quoteMap,
      indicators: new Map(indicators.map((i) => [i.code, i])),
      boards: boardMap,
      dividends: dividendMap,
      finCount: fins.length,
      latestReport: meta.get('fin_latest_report') ?? null,
      quoteTime: Number(meta.get('quote_sync_time') ?? 0) || null,
      financeSyncDate: meta.get('finance_sync_date') ?? null,
      swVersion: meta.get('static_sw_version') ?? null,
      calendar,
      calendarVersion: meta.get('static_calendar_version') ?? null,
      dividendVersion: meta.get('static_dividends_version') ?? null,
      dividendGeneratedAt: meta.get('static_dividends_generated_at') ?? null,
      lastMarketSyncError: meta.get('last_market_sync_error') ?? null,
      lastMarketSyncErrorSource: meta.get('last_market_sync_error_source') === 'fast' ? 'fast' : meta.get('last_market_sync_error_source') === 'market' ? 'market' : null,
      quoteSource: meta.get('quote_source') === 'tencent' ? 'tencent' : meta.get('quote_source') === 'eastmoney' ? 'eastmoney' : null,
      quoteCooldownUntil: Number(meta.get('quote_cooldown_until') ?? 0) || 0,
      quoteManualRetryAt: Number(meta.get('quote_manual_retry_at') ?? 0) || 0,
    }
  }

  async loadWatchlist(): Promise<WatchItem[]> {
    return (await db.watchlist.toArray()).filter((w) => !w.deletedAt).sort((a, b) => a.sort - b.sort)
  }

  async loadTrades(): Promise<Trade[]> {
    return (await db.trade.toArray()).filter((t) => !t.deletedAt)
  }

  async loadAlertRules(): Promise<AlertRule[]> {
    return (await db.alert_rule.toArray()).filter((r) => !r.deletedAt)
  }

  async loadTemplates(): Promise<FilterTemplate[]> {
    return (await db.filter_template.toArray()).filter((t) => !t.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /* ---------- 行情 / 基础信息 ---------- */

  /**
   * 把腾讯行情合并成全市场行情行（纯函数）：腾讯提供的数据项覆盖，腾讯没有的数据项（上市日期、60 日涨幅、
   * 东财行业、地域、概念）保留本地已有值，本地也没有的保持为空，不做估算。腾讯未返回的股票沿用本地旧行情。
   * base 为股票清单（本地股票表，或首次安装时的静态数据包 stock_list.json）。
   */
  mergeTencentMarketRows(
    base: Array<Pick<StockBasic, 'code' | 'market' | 'name'>>,
    items: TencentMarketQuote[],
    local: { stocks: Map<string, StockBasic>; quotes: Map<string, Quote>; boards: Map<string, BoardInfo> },
  ): MarketQuoteRow[] {
    const byCode = new Map(items.map((it) => [it.code, it]))
    const rows: MarketQuoteRow[] = []
    for (const b of base) {
      const code = b.code
      const q = byCode.get(code) ?? null
      const prevStock = local.stocks.get(code)
      const prevQuote = local.quotes.get(code)
      const prevBoard = local.boards.get(code)
      const name = prevStock?.name ?? b.name
      const market: Market = prevStock?.market ?? b.market
      rows.push({
        stock: prevStock ?? { code, market, name, isSt: /ST/i.test(name), listDate: null, board: deriveBoard(code) },
        emIndustry: prevBoard?.emIndustry ?? null,
        region: prevBoard?.region ?? null,
        concepts: prevBoard?.concepts ?? [],
        price: q?.price ?? prevQuote?.price ?? null,
        prevClose: q?.prevClose ?? prevQuote?.prevClose ?? null,
        changePct: q?.changePct ?? prevQuote?.changePct ?? null,
        turnoverRate: q?.turnoverRate ?? prevQuote?.turnoverRate ?? null,
        volumeRatio: q?.volumeRatio ?? prevQuote?.volumeRatio ?? null,
        chg60d: prevQuote?.chg60d ?? null,
        totalMv: q?.totalMv ?? prevQuote?.totalMv ?? null,
        peTtm: q?.peTtm ?? prevQuote?.peTtm ?? null,
        // 没有任何行情的股票视为停牌（没有最新价）；已有行情的沿用原有判断
        suspended: q?.suspended ?? prevQuote?.suspended ?? true,
      })
    }
    return rows
  }

  /** 全市场行情整体覆盖（单事务），失败不写入部分数据；source 为本轮行情来源，写入 meta 表 quote_source */
  async replaceMarket(rows: MarketQuoteRow[], now = Date.now(), source: QuoteSource = 'eastmoney'): Promise<void> {
    await db.transaction('rw', [db.stock, db.quote, db.board_map, db.meta], async () => {
      const existingBoards = new Map((await db.board_map.toArray()).map((b) => [b.code, b]))
      const quotes: Quote[] = []
      const stocks: StockBasic[] = []
      const boardRows: BoardInfo[] = []
      for (const r of rows) {
        stocks.push(r.stock)
        quotes.push({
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
        const prev = existingBoards.get(r.stock.code)
        boardRows.push({
          code: r.stock.code,
          swL1: prev?.swL1 ?? null,
          swL2: prev?.swL2 ?? null,
          emIndustry: r.emIndustry,
          region: r.region,
          concepts: r.concepts,
        })
      }
      await db.stock.clear()
      await db.quote.clear()
      await db.stock.bulkPut(stocks)
      await db.quote.bulkPut(quotes)
      await db.board_map.bulkPut(boardRows)
      await setMeta('quote_sync_time', String(now))
      await setMeta('quote_source', source)
      await setMeta('last_market_sync_error', '')
    })
  }

  /** 快路径行情合并（只更新返回的代码）；source 为本轮行情来源，写入 meta 表 quote_source */
  async mergeFastQuotes(list: FastQuote[], now = Date.now(), source: QuoteSource = 'eastmoney'): Promise<void> {
    await db.transaction('rw', [db.quote, db.meta], async () => {
      const updates: Quote[] = []
      for (const f of list) {
        const prev = await db.quote.get(f.code)
        if (!prev) continue
        updates.push({
          ...prev,
          price: f.price,
          prevClose: f.prevClose,
          changePct: f.changePct,
          totalMv: f.totalMv,
          peTtm: f.peTtm,
          suspended: f.suspended,
        })
      }
      if (updates.length) await db.quote.bulkPut(updates)
      if (list.length) {
        await setMeta('quote_sync_time', String(now))
        await setMeta('quote_source', source)
      }
    })
  }

  async setMarketSyncError(message: string, source: 'fast' | 'market' | null = null): Promise<void> {
    await setMeta('last_market_sync_error', message)
    await setMeta('last_market_sync_error_source', source ?? '')
  }

  /** 行情冷却状态：until 为 0 表示不在冷却期 */
  async setQuoteCooldown(until: number, manualRetryAt: number): Promise<void> {
    await db.transaction('rw', db.meta, async () => {
      await setMeta('quote_cooldown_until', String(until))
      await setMeta('quote_manual_retry_at', String(manualRetryAt))
    })
  }

  /* ---------- 财务 / 指标 ---------- */

  async putFinQuarters(rows: FinQuarter[]): Promise<void> {
    const typed: FinQuarterRow[] = rows.map((r) => ({ ...r, id: finId(r.code, r.reportDate) }))
    await db.fin_quarter.bulkPut(typed)
  }

  async setFinanceSync(reportDate: string | null, syncDate: string): Promise<void> {
    if (reportDate) await setMeta('fin_latest_report', reportDate)
    await setMeta('finance_sync_date', syncDate)
  }

  /* ---------- 三大报表 ---------- */

  /** 全部报表行（每行含同一报告期的三张报表；未取得的报表项目为 null） */
  async allFinStatements(): Promise<FinStatement[]> {
    return (await db.fin_statement.toArray()).map(({ id: _id, ...rest }) => rest)
  }

  async putFinStatements(rows: FinStatement[]): Promise<void> {
    await db.fin_statement.bulkPut(rows.map((r) => ({ ...r, id: finId(r.code, r.reportDate) })))
  }

  /** 三大报表最近一次同步的日期（YYYY-MM-DD）；从未同步过时为 null */
  async getStatementSyncDate(): Promise<string | null> {
    return getMeta('statement_sync_date')
  }

  async setStatementSyncDate(syncDate: string): Promise<void> {
    await setMeta('statement_sync_date', syncDate)
  }

  /** 三大报表的下载记录：键为“报告期|报表类型”，值为最近一次完整下载完成的日期（YYYY-MM-DD） */
  async getStatementSynced(): Promise<Record<string, string>> {
    return parseStatementSynced(await getMeta('statement_synced_json'))
  }

  async setStatementSynced(map: Record<string, string>): Promise<void> {
    await setMeta('statement_synced_json', JSON.stringify(map))
  }

  async putIndicators(list: Indicator[]): Promise<void> {
    await db.indicator.bulkPut(list)
  }

  async allFinQuarters(): Promise<FinQuarter[]> {
    return (await db.fin_quarter.toArray()).map(({ id: _id, ...rest }) => rest)
  }

  /* ---------- 静态数据包 ---------- */

  async applySwIndustry(rows: BoardInfo[], version: string): Promise<void> {
    await db.transaction('rw', [db.board_map, db.meta], async () => {
      for (const chunk of chunks(rows, 2000)) {
        const existing = await Promise.all(chunk.map((r) => db.board_map.get(r.code)))
        await db.board_map.bulkPut(
          chunk.map((r, i) => ({
            code: r.code,
            swL1: r.swL1,
            swL2: r.swL2,
            emIndustry: existing[i]?.emIndustry ?? null,
            region: existing[i]?.region ?? null,
            concepts: existing[i]?.concepts ?? [],
          })),
        )
      }
      await setMeta('static_sw_version', version)
    })
  }

  async applyCalendar(dates: string[], version: string): Promise<void> {
    await setMeta('trade_calendar', JSON.stringify({ dates }))
    await setMeta('static_calendar_version', version)
  }

  async applyDividends(items: Map<string, DividendRecord[]>, version: string, generatedAt: string): Promise<void> {
    await db.transaction('rw', [db.dividend, db.meta], async () => {
      await db.dividend.clear()
      const rows: DividendRow[] = []
      for (const [code, list] of items) {
        list.forEach((d, seq) => rows.push({ ...d, id: `${code}#${d.reportDate}#${seq}`, code, seq, updatedAt: Date.now() }))
      }
      for (const chunk of chunks(rows, 5000)) await db.dividend.bulkPut(chunk)
      await setMeta('static_dividends_version', version)
      await setMeta('static_dividends_generated_at', generatedAt)
    })
  }

  async saveDividendsForCode(code: string, list: DividendRecord[]): Promise<void> {
    await db.transaction('rw', db.dividend, async () => {
      const existing = (await db.dividend.where('code').equals(code).toArray()).filter((r) => !list.some((d) => d.exDate === r.exDate && d.reportDate === r.reportDate))
      await db.dividend.bulkPut(
        list.map((d, seq) => ({ ...d, id: `${code}#${d.reportDate}#${seq}`, code, seq, updatedAt: Date.now() })),
      )
      const staleIds = existing.map((e) => e.id)
      if (staleIds.length) await db.dividend.bulkDelete(staleIds)
    })
  }

  /* ---------- 自选 ---------- */

  async addWatch(code: string): Promise<void> {
    const existing = await db.watchlist.get(code)
    const now = Date.now()
    if (existing) {
      await db.watchlist.put({ ...existing, deletedAt: null })
      return
    }
    const count = await db.watchlist.count()
    await db.watchlist.put({ code, note: '', sort: count, createdAt: now, deletedAt: null })
  }

  async removeWatch(code: string): Promise<void> {
    const existing = await db.watchlist.get(code)
    if (!existing) return
    await db.watchlist.put({ ...existing, deletedAt: Date.now() })
  }

  /* ---------- 成交 ---------- */

  async putTrade(trade: Trade): Promise<void> {
    await db.trade.put({ ...trade, updatedAt: Date.now() })
  }

  async softDeleteTrade(tradeId: string): Promise<void> {
    const t = await db.trade.get(tradeId)
    if (!t) return
    await db.trade.put({ ...t, deletedAt: Date.now(), updatedAt: Date.now() })
  }

  /* ---------- 止盈止损 ---------- */

  async putAlertRule(rule: AlertRule): Promise<void> {
    await db.alert_rule.put({ ...rule, updatedAt: Date.now() })
  }

  async softDeleteAlertRule(ruleId: string): Promise<void> {
    const r = await db.alert_rule.get(ruleId)
    if (!r) return
    await db.alert_rule.put({ ...r, deletedAt: Date.now(), updatedAt: Date.now() })
  }

  /** 移除自选时一并软删除该股票的止盈止损规则（与界面确认文案一致） */
  async softDeleteAlertRulesForCode(code: string): Promise<void> {
    const rows = await db.alert_rule.where('code').equals(code).toArray()
    const now = Date.now()
    await db.alert_rule.bulkPut(rows.filter((r) => !r.deletedAt).map((r) => ({ ...r, deletedAt: now, updatedAt: now })))
  }

  /* ---------- 模板 ---------- */

  async putTemplate(t: FilterTemplate): Promise<void> {
    await db.filter_template.put({ ...t, updatedAt: Date.now() })
  }

  async softDeleteTemplate(id: string): Promise<void> {
    const t = await db.filter_template.get(id)
    if (!t) return
    await db.filter_template.put({ ...t, deletedAt: Date.now(), updatedAt: Date.now() })
  }

  async countTemplates(): Promise<number> {
    return (await db.filter_template.toArray()).filter((t) => !t.deletedAt).length
  }

  /* ---------- 其它 ---------- */

  async getMetaValue(key: string): Promise<string | null> {
    return getMeta(key)
  }

  async setMetaValue(key: string, value: string): Promise<void> {
    await setMeta(key, value)
  }

  async estimatedStorage(): Promise<{ usage: number; quota: number } | null> {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null
    try {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate()
      return { usage, quota }
    } catch {
      return null
    }
  }
}

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

export const SW_UNCLASSIFIED_LABEL = SW_UNCLASSIFIED

/** 本地库里保存的报表下载记录（JSON 字符串）→ 记录表；内容损坏或为空时返回空表 */
export function parseStatementSynced(raw: string | null): Record<string, string> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const isMark = (k: unknown, v: unknown): k is string =>
      typeof k === 'string' && /^\d{4}-\d{2}-\d{2}\|(balance|income|cashflow)$/.test(k) && typeof v === 'string'
    return Object.fromEntries(Object.entries(parsed).filter(([k, v]) => isMark(k, v)))
  } catch {
    return {}
  }
}
