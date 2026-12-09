import type { BoardInfo, DividendRecord } from '../../types'

/**
 * 静态数据包（由 tools/build_static_pack.py 生成，随应用一起托管在 /public/data/）
 * - sw_industry.json：申万一级行业映射
 * - trade_calendar.json：交易日历
 * - dividends.json：全市场分红汇总（生成耗时较长，未就绪时应用显示“数据准备中”）
 */

export interface StaticSwIndustry {
  version: string
  items: Record<string, { sw_l1: string | null; sw_l2: string | null }>
}

export interface StaticTradeCalendar {
  version: string
  dates: string[]
}

export interface StaticDividendItem {
  report_date: string
  ex_date: string | null
  pretax_bonus: number | null // 每 10 股派息（税前，元）
  total_shares: number | null
  plan?: string | null
}

export interface StaticDividends {
  version: string
  generated_at?: string
  items: Record<string, StaticDividendItem[]>
}

export interface StaticPack {
  swIndustry: Map<string, { swL1: string | null; swL2: string | null }> | null
  swVersion: string | null
  calendar: Set<string> | null
  calendarVersion: string | null
  dividends: Map<string, DividendRecord[]>
  dividendVersion: string | null
  dividendGeneratedAt: string | null
}

export interface StaticPackManifest {
  sw_version: string | null
  calendar_version: string | null
  dividends_version: string | null
  dividends_generated_at: string | null
}

/** stock_list.json：全市场股票清单（代码、市场、名称），首次安装且东方财富不可用时作为备用行情的股票清单 */
export interface StaticStockList {
  version: string
  generated_at?: string
  items: Array<{ code: string; market: 0 | 1; name: string }>
}

function dataUrl(name: string): string {
  const base = import.meta.env.BASE_URL || '/'
  return `${base}data/${name}`
}

async function fetchJson<T>(name: string): Promise<T | null> {
  try {
    const res = await fetch(dataUrl(name), { cache: 'no-cache' })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

/** 只读取版本清单（很小），用于判断哪些文件需要重新下载 */
export async function fetchStaticManifest(): Promise<StaticPackManifest | null> {
  return fetchJson<StaticPackManifest>('manifest.json')
}

/** 读取全市场股票清单（约 300KB）；读取失败返回 null */
export async function fetchStaticStockList(): Promise<StaticStockList | null> {
  return fetchJson<StaticStockList>('stock_list.json')
}

/** 按需下载静态数据包；任一失败返回 null（调用方沿用本地缓存） */
export async function downloadStaticPack(need: { sw: boolean; calendar: boolean; dividends: boolean }): Promise<{
  sw: StaticSwIndustry | null
  calendar: StaticTradeCalendar | null
  dividends: StaticDividends | null
}> {
  const [sw, calendar, dividends] = await Promise.all([
    need.sw ? fetchJson<StaticSwIndustry>('sw_industry.json') : Promise.resolve(null),
    need.calendar ? fetchJson<StaticTradeCalendar>('trade_calendar.json') : Promise.resolve(null),
    need.dividends ? fetchJson<StaticDividends>('dividends.json') : Promise.resolve(null),
  ])
  return { sw, calendar, dividends }
}

export function toBoardInfoRows(sw: StaticSwIndustry | null): BoardInfo[] {
  if (!sw?.items) return []
  const rows: BoardInfo[] = []
  for (const [code, v] of Object.entries(sw.items)) {
    if (!/^\d{6}$/.test(code)) continue
    rows.push({ code, swL1: v.sw_l1 ?? null, swL2: v.sw_l2 ?? null, emIndustry: null, region: null, concepts: [] })
  }
  return rows
}

export function toDividendRecords(items: StaticDividendItem[] | undefined): DividendRecord[] {
  if (!Array.isArray(items)) return []
  return items
    .filter((it) => it && it.ex_date && (it.pretax_bonus ?? 0) > 0)
    .map((it) => ({
      reportDate: it.report_date ?? '',
      exDate: it.ex_date as string,
      dpsPretax: (it.pretax_bonus ?? 0) / 10,
      totalShares: it.total_shares ?? null,
      planText: it.plan ?? null,
    }))
}
