import type { AlertRule, ErrorLogRow, FinQuarter, FinStatement, Indicator, MetaRow, PeHistoryRow, PerfLogRow, StockBasic, Trade, WatchItem } from '../types'
import type { BoardInfo, DividendRecord, Quote, Settings } from '../types'
import { DEFAULT_SETTINGS } from '../types'
import Dexie, { type Table } from 'dexie'

/**
 * 本地数据库（IndexedDB，经 Dexie 封装）
 * - 主键统一用业务键（股票代码、模板 ID 等）
 * - 用户可编辑的数据带软删除 deleted_at
 * - 金额用整数「分」，价格用整数「万分之一元」
 */

export interface FilterTemplate {
  templateId: string
  name: string
  /** 筛选条件（ScreenConditions 的 JSON） */
  conditionsJson: string
  sortField: string
  sortDesc: boolean
  excludeSuspended: boolean
  excludeNew: boolean
  useCount: number
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export interface TagRow {
  tagId: string
  name: string
  kind: 1 | 2 // 1 规则标签 2 手动标签
  ruleJson: string | null
  color: string
  sort: number
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export interface TagStockRow {
  id: string // tagId#code
  tagId: string
  code: string
  source: 1 | 2
  updatedAt: number
}

export interface FinQuarterRow extends FinQuarter {
  id: string // code#reportDate
}

export interface FinStatementRow extends FinStatement {
  id: string // code#reportDate
}

export interface DividendRow extends DividendRecord {
  id: string // code#reportDate#seq
  code: string
  seq: number
  updatedAt: number
}

class StockDb extends Dexie {
  stock!: Table<StockBasic, string>
  quote!: Table<Quote, string>
  fin_quarter!: Table<FinQuarterRow, string>
  fin_statement!: Table<FinStatementRow, string>
  indicator!: Table<Indicator, string>
  board_map!: Table<BoardInfo, string>
  dividend!: Table<DividendRow, string>
  tag!: Table<TagRow, string>
  tag_stock!: Table<TagStockRow, string>
  filter_template!: Table<FilterTemplate, string>
  watchlist!: Table<WatchItem, string>
  trade!: Table<Trade, string>
  alert_rule!: Table<AlertRule, string>
  pe_history!: Table<PeHistoryRow, string>
  perf_log!: Table<PerfLogRow, number>
  error_log!: Table<ErrorLogRow, number>
  meta!: Table<MetaRow, string>

  constructor() {
    super('stock-screener')
    this.version(1).stores({
      stock: 'code',
      quote: 'code',
      fin_quarter: 'id, code, reportDate, [code+reportDate]',
      indicator: 'code',
      board_map: 'code',
      dividend: 'id, code',
      tag: 'tagId, kind',
      tag_stock: 'id, tagId, code',
      filter_template: 'templateId',
      watchlist: 'code, sort',
      trade: 'tradeId, code, tradeDate, [code+tradeDate]',
      alert_rule: 'ruleId, code',
      pe_history: 'code',
      perf_log: '++id, metric',
      error_log: '++id, source',
      meta: 'key',
    })
    // v2：新增三大报表（v1 的表结构原样保留，老数据无需迁移）
    this.version(2).stores({
      stock: 'code',
      quote: 'code',
      fin_quarter: 'id, code, reportDate, [code+reportDate]',
      fin_statement: 'id, code, reportDate',
      indicator: 'code',
      board_map: 'code',
      dividend: 'id, code',
      tag: 'tagId, kind',
      tag_stock: 'id, tagId, code',
      filter_template: 'templateId',
      watchlist: 'code, sort',
      trade: 'tradeId, code, tradeDate, [code+tradeDate]',
      alert_rule: 'ruleId, code',
      pe_history: 'code',
      perf_log: '++id, metric',
      error_log: '++id, source',
      meta: 'key',
    })
  }
}

export const db = new StockDb()

/* ---------------- meta / settings ---------------- */

export async function getMeta(key: string): Promise<string | null> {
  const row = await db.meta.get(key)
  return row?.value ?? null
}

export async function setMeta(key: string, value: string): Promise<void> {
  await db.meta.put({ key, value, updatedAt: Date.now() })
}

export async function loadSettings(): Promise<Settings> {
  const raw = await getMeta('settings_json')
  if (!raw) return { ...DEFAULT_SETTINGS }
  try {
    const parsed = JSON.parse(raw) as Partial<Settings>
    return { ...DEFAULT_SETTINGS, ...parsed }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await setMeta('settings_json', JSON.stringify(settings))
}

/* ---------------- 日志 ---------------- */

const LOG_RETENTION_MS = 30 * 86400000

export async function logError(source: string, message: string, stack = ''): Promise<void> {
  try {
    await db.error_log.add({ source, message, stack, createdAt: Date.now() })
  } catch {
    /* 日志失败不影响业务 */
  }
}

export async function logPerf(metric: string, valueMs: number, deviceHint = ''): Promise<void> {
  try {
    await db.perf_log.add({ metric, valueMs, deviceHint, createdAt: Date.now() })
  } catch {
    /* ignore */
  }
}

export async function pruneLogs(now = Date.now()): Promise<void> {
  const cutoff = now - LOG_RETENTION_MS
  await db.transaction('rw', db.perf_log, db.error_log, async () => {
    await db.perf_log.filter((r) => r.createdAt < cutoff).delete()
    await db.error_log.filter((r) => r.createdAt < cutoff).delete()
  })
}
