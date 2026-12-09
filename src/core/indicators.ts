import type { DividendRecord, FinQuarter, Indicator, Quote } from '../types'
import { addDays, daysBetween } from './money'

/**
 * 衍生指标（口径与 PRD 第 9 章一致）
 * - 归母净利润 TTM：NP_cum(Q) + NP_cum(Q−4) − NP_cum(Q−1)；Q 为年报时直接取 NP_cum(Q)
 * - ROE TTM：NP_ttm ÷ 平均归母净资产 × 100%，净资产 = BPS × 总股本，平均 = (期末 + 去年同期期末) ÷ 2
 * - 股息支付率：近 12 个月（按除权除息日）现金分红总额 ÷ 归母净利润 TTM × 100%
 * - 股息率：近 12 个月每股税前派息 ÷ 最新价
 */

export function quarterEnds(latest: string, count: number): string[] {
  const out: string[] = []
  let y = Number(latest.slice(0, 4))
  const md = latest.slice(5)
  let q = md === '03-31' ? 1 : md === '06-30' ? 2 : md === '09-30' ? 3 : 4
  for (let i = 0; i < count; i++) {
    out.push(`${y}-${['03-31', '06-30', '09-30', '12-31'][q - 1]}`)
    q -= 1
    if (q === 0) {
      q = 4
      y -= 1
    }
  }
  return out
}

/** 累计值 → TTM：TTM(Q) = 累计(Q) + 去年年报 − 去年同期累计；Q 为年报时直接取累计值 */
export function ttmFromCum(getCum: (reportDate: string) => number | null, latest: string): number | null {
  const cum = getCum(latest)
  if (cum === null) return null
  if (latest.endsWith('12-31')) return cum
  const ends = quarterEnds(latest, 5)
  const year = Number(latest.slice(0, 4))
  const prevYearAnnual = getCum(`${year - 1}-12-31`)
  const sameQuarterLastYear = getCum(ends[4])
  if (prevYearAnnual === null || sameQuarterLastYear === null) return null
  return cum + prevYearAnnual - sameQuarterLastYear
}

/** 报告期累计同比 %（上年同期为负或缺失时为 null） */
export function cumYoy(getCum: (reportDate: string) => number | null, latest: string): number | null {
  const cur = getCum(latest)
  const ends = quarterEnds(latest, 5)
  const prev = getCum(ends[4])
  if (cur === null || prev === null || prev <= 0) return null
  return ((cur - prev) / prev) * 100
}

export interface DividendLike {
  exDate: string
  dpsPretax: number | null
  totalShares: number | null
}

/** 近 12 个月（按除权除息日）已实施的分红 */
export function recentDividends(records: DividendLike[], today: string): DividendLike[] {
  const from = addDays(today, -365)
  return records.filter((r) => r.exDate && r.exDate >= from && r.exDate <= today && r.dpsPretax !== null && r.dpsPretax > 0)
}

/**
 * 近 12 个月现金分红总额（分）与每股税前派息（万分之一元）
 * 优先用除权日总股本；缺总股本时退化为按当前总股本；再缺则按每股口径
 */
export function dividendTotals(
  records: DividendLike[],
  today: string,
  currentTotalShares: number | null,
): { totalCents: number | null; dps: number | null } {
  const recent = recentDividends(records, today)
  if (recent.length === 0) return { totalCents: null, dps: null }
  let dpsSum = 0
  let total = 0
  let totalKnown = true
  for (const r of recent) {
    const dps = r.dpsPretax as number
    dpsSum += dps
    const shares = r.totalShares ?? currentTotalShares
    if (shares && shares > 0) total += dps * shares
    else totalKnown = false
  }
  const dpsScaled = Math.round(dpsSum * 10000)
  return { totalCents: totalKnown ? Math.round(total * 100) : null, dps: dpsScaled }
}

export interface IndicatorInput {
  code: string
  fins: FinQuarter[] // 该股票全部季度
  dividends: DividendRecord[]
  quote: Quote | null
  today: string
}

/** 计算一只股票的衍生指标 */
export function computeIndicator(input: IndicatorInput, now = Date.now()): Indicator {
  const { code, dividends, quote, today } = input
  const result: Indicator = {
    code,
    npTtm: null,
    revenueTtm: null,
    roeTtm: null,
    npReportYoy: null,
    revReportYoy: null,
    dpsTtm: null,
    payoutTtm: null,
    divYield: null,
    latestReport: null,
    updatedAt: now,
  }
  const byDate = new Map<string, FinQuarter>()
  for (const f of input.fins) {
    const prev = byDate.get(f.reportDate)
    if (!prev || (f.noticeDate ?? '') >= (prev.noticeDate ?? '')) byDate.set(f.reportDate, f)
  }
  if (byDate.size === 0) return result
  const dates = [...byDate.keys()].sort()
  const latest = dates[dates.length - 1]
  result.latestReport = latest
  const cumNp = (d: string) => byDate.get(d)?.npCum ?? null
  const cumRev = (d: string) => byDate.get(d)?.revenueCum ?? null
  result.npTtm = ttmFromCum(cumNp, latest)
  result.revenueTtm = ttmFromCum(cumRev, latest)
  result.npReportYoy = cumYoy(cumNp, latest)
  result.revReportYoy = cumYoy(cumRev, latest)

  // 总股本（股）= 总市值 ÷ 现价
  const priceYuan = quote?.price != null ? quote.price / 10000 : null
  const totalShares = quote?.totalMv != null && priceYuan ? quote.totalMv / priceYuan : null

  // ROE TTM = NP_ttm / 平均净资产
  if (result.npTtm !== null && totalShares) {
    const latestFin = byDate.get(latest)
    const equityEnd = latestFin?.bps != null ? latestFin.bps * totalShares : null // 元
    const yearAgo = quarterEnds(latest, 5)[4]
    const yearAgoFin = byDate.get(yearAgo)
    const equityYearAgo = yearAgoFin?.bps != null ? yearAgoFin.bps * totalShares : null
    const avgEquityYuan = equityEnd !== null && equityYearAgo !== null ? (equityEnd + equityYearAgo) / 2 : equityEnd
    if (avgEquityYuan && avgEquityYuan > 0) {
      result.roeTtm = (result.npTtm / 100 / avgEquityYuan) * 100
    }
  }

  // 分红
  const { totalCents, dps } = dividendTotals(
    dividends.map((d) => ({ exDate: d.exDate, dpsPretax: d.dpsPretax, totalShares: d.totalShares })),
    today,
    totalShares,
  )
  result.dpsTtm = dps
  if (dps !== null && priceYuan && priceYuan > 0) {
    result.divYield = (dps / 10000 / priceYuan) * 100
  }
  if (dps !== null && result.npTtm !== null && result.npTtm > 0) {
    if (totalCents !== null) {
      result.payoutTtm = (totalCents / result.npTtm) * 100
    } else {
      // 退化为每股口径：Σ每股派息 ÷ EPS_ttm
      const epsTtm = totalShares ? result.npTtm / 100 / totalShares : null
      if (epsTtm && epsTtm > 0) result.payoutTtm = (dps / 10000 / epsTtm) * 100
    }
  }
  return result
}

/** 数据是否过期（超过 maxAgeDays 天） */
export function isStale(dateStr: string | null, today: string, maxAgeDays: number): boolean {
  if (!dateStr) return true
  return daysBetween(dateStr, today) > maxAgeDays
}
