import { SW_UNCLASSIFIED, type BoardInfo, type FinStatement, type Indicator, type Quote, type StockBasic } from '../types'
import { computeFinMetrics, marketInputs, type FinField, type FinMetrics } from './finmetrics'
import { daysBetween, todayString } from './money'

/**
 * 筛选引擎：内存列式快照 + 逐条件掩码合并（条件之间固定为「并且」）
 * - 同一指标连续存放（Float64Array），行号即股票下标
 * - 缺失值用 NaN 表示；缺失值不满足任何数值区间条件
 * - 排序只对命中行做，稳定排序，缺失值排最后
 */

export type NumericField =
  | 'price'
  | 'changePct'
  | 'peTtm'
  | 'payout'
  | 'roe'
  | 'totalMv'
  | 'turnover'
  | 'volumeRatio'
  | 'chg60d'
  | FinField

/** 可设置区间条件的字段：行情与估值字段 + 三大报表指标 */
export type RangeField = 'peTtm' | 'payout' | 'roe' | 'totalMv' | 'changePct' | 'turnover' | 'volumeRatio' | 'chg60d' | FinField
export type SortField = NumericField | 'code'

/** 报表指标字段（顺序与 FIN_FIELDS 的资产负债表、利润表、现金流量表、关键指标一致） */
export const FIN_FIELD_LIST: FinField[] = [
  'interestDebt', 'netDebt', 'monetaryFunds', 'restrictedFunds', 'debtRatio', 'notesRece', 'inventory', 'parentEquity', 'goodwill',
  'currentRatio', 'quickRatio', 'contractLiab', 'fixedAssets',
  'parentNp', 'revenue', 'deductNp', 'grossMargin', 'netMargin', 'periodExpenseRatio', 'eps', 'operateProfit', 'rdExpense', 'impairmentLoss',
  'ocf', 'ncfRatio', 'fcf', 'capex', 'salesReceived', 'icf', 'financingCf', 'divInterestPaid', 'cceAdd', 'borrowReceived', 'debtRepaid',
  'roa', 'bps', 'ocfPerShare', 'pb', 'pcf',
]

export const RANGE_FIELDS: RangeField[] = ['peTtm', 'payout', 'roe', 'totalMv', 'changePct', 'turnover', 'volumeRatio', 'chg60d', ...FIN_FIELD_LIST]

/** 需要三大报表数据的字段（报表未同步时置灰） */
export function isFinField(f: string): f is FinField {
  return (FIN_FIELD_LIST as string[]).includes(f)
}

export interface Snapshot {
  n: number
  codes: string[]
  names: string[]
  markets: Uint8Array
  columns: Record<NumericField, Float64Array>
  isSt: Uint8Array
  suspended: Uint8Array
  listDays: Int32Array // -1 = 未知上市日期
  /** 上市日期未知的股票数量（来源不提供上市日期时大于 0；这些股票不受“排除上市不满一年”影响） */
  listDateUnknown: number
  swCode: Int16Array
  emCode: Int16Array
  regionCode: Int16Array
  concepts: Uint16Array[]
  index: Map<string, number>
  lists: {
    sw: string[]
    em: string[]
    concepts: string[]
    regions: string[]
  }
  swLoaded: boolean
  builtAt: number
  today: string
}

export interface RangeCond {
  lo: number | null
  hi: number | null
}

export type StFilter = 'all' | 'non_st' | 'st'

export interface ScreenConditions {
  ranges: Partial<Record<RangeField, RangeCond>>
  st: StFilter
  sw: string[]
  em: string[]
  concepts: string[]
  regions: string[]
  /** 预留：下一步“标签”功能接入（多选为“或”） */
  tags: string[]
}

export interface ScreenOptions {
  excludeSuspended: boolean
  excludeNew: boolean
  newDays: number
}

export const DEFAULT_SCREEN_OPTIONS: ScreenOptions = {
  excludeSuspended: true,
  excludeNew: true,
  newDays: 365,
}

export function emptyConditions(): ScreenConditions {
  return { ranges: {}, st: 'all', sw: [], em: [], concepts: [], regions: [], tags: [] }
}

export function cloneConditions(c: ScreenConditions): ScreenConditions {
  const ranges: Partial<Record<RangeField, RangeCond>> = {}
  for (const k of Object.keys(c.ranges) as RangeField[]) {
    const r = c.ranges[k]
    if (r) ranges[k] = { ...r }
  }
  return {
    ranges,
    st: c.st,
    sw: [...c.sw],
    em: [...c.em],
    concepts: [...c.concepts],
    regions: [...c.regions],
    tags: [...c.tags],
  }
}

export function isRangeActive(r: RangeCond | undefined | null): boolean {
  return !!r && (r.lo !== null || r.hi !== null)
}

/** 当前生效的条件数量（用于筛选器 chip 行） */
export function countActiveConditions(c: ScreenConditions): number {
  let n = 0
  for (const f of RANGE_FIELDS) if (isRangeActive(c.ranges[f])) n += 1
  if (c.st !== 'all') n += 1
  if (c.sw.length) n += 1
  if (c.em.length) n += 1
  if (c.concepts.length) n += 1
  if (c.regions.length) n += 1
  if (c.tags.length) n += 1
  return n
}

function buildNameList(codes: Map<string, number>, names: string[]) {
  return { codes, names }
}

/** 由基础信息、行情、衍生指标、板块归属构建内存快照 */
export function buildSnapshot(input: {
  stocks: StockBasic[]
  quotes: Map<string, Quote>
  indicators: Map<string, Indicator>
  /** 三大报表行（按股票代码）；没有报表数据时传空 Map */
  financials?: Map<string, FinMetrics>
  statements?: Map<string, FinStatement[]>
  boards: Map<string, BoardInfo>
  swLoaded: boolean
  today?: string
}): Snapshot {
  const today = input.today ?? todayString()
  const stocks = input.stocks
  const n = stocks.length
  const codes: string[] = new Array(n)
  const names: string[] = new Array(n)
  const markets = new Uint8Array(n)
  const col = () => new Float64Array(n).fill(NaN)
  const columns = {
    price: col(),
    changePct: col(),
    peTtm: col(),
    payout: col(),
    roe: col(),
    totalMv: col(),
    turnover: col(),
    volumeRatio: col(),
    chg60d: col(),
    ...Object.fromEntries(FIN_FIELD_LIST.map((f) => [f, col()])),
  } as Record<NumericField, Float64Array>
  const statements = input.statements
  const isSt = new Uint8Array(n)
  const suspended = new Uint8Array(n)
  const listDays = new Int32Array(n).fill(-1)
  const swCode = new Int16Array(n)
  const emCode = new Int16Array(n)
  const regionCode = new Int16Array(n)
  const concepts: Uint16Array[] = new Array(n)
  const index = new Map<string, number>()

  const swNames = new Set<string>([SW_UNCLASSIFIED])
  const emNames = new Set<string>()
  const regionNames = new Set<string>()
  const conceptNames = new Set<string>()
  const boardRows: BoardInfo[] = new Array(n)
  let listDateUnknown = 0
  for (let i = 0; i < n; i++) {
    const s = stocks[i]
    codes[i] = s.code
    names[i] = s.name
    markets[i] = s.market
    index.set(s.code, i)
    isSt[i] = s.isSt ? 1 : 0
    if (s.listDate) listDays[i] = daysBetween(s.listDate, today)
    else listDateUnknown += 1
    const b = input.boards.get(s.code)
    boardRows[i] = b ?? { code: s.code, swL1: null, swL2: null, emIndustry: null, region: null, concepts: [] }
    if (b) {
      if (b.swL1) swNames.add(b.swL1)
      if (b.emIndustry) emNames.add(b.emIndustry)
      if (b.region) regionNames.add(b.region)
      for (const c of b.concepts) conceptNames.add(c)
    }
  }
  const swList = [SW_UNCLASSIFIED, ...[...swNames].filter((x) => x !== SW_UNCLASSIFIED).sort((a, b) => a.localeCompare(b, 'zh-CN'))]
  const emList = [...emNames].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const regionList = [...regionNames].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const conceptList = [...conceptNames].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const swIdx = buildNameList(new Map(swList.map((x, i) => [x, i])), swList)
  const emIdx = buildNameList(new Map(emList.map((x, i) => [x, i])), emList)
  const regionIdx = buildNameList(new Map(regionList.map((x, i) => [x, i])), regionList)
  const conceptIdx = new Map(conceptList.map((x, i) => [x, i]))

  for (let i = 0; i < n; i++) {
    const code = codes[i]
    const q = input.quotes.get(code)
    if (q) {
      if (q.price !== null) columns.price[i] = q.price / 10000
      if (q.changePct !== null) columns.changePct[i] = q.changePct
      if (q.peTtm !== null) columns.peTtm[i] = q.peTtm
      if (q.totalMv !== null) columns.totalMv[i] = q.totalMv
      if (q.turnoverRate !== null) columns.turnover[i] = q.turnoverRate
      if (q.volumeRatio !== null) columns.volumeRatio[i] = q.volumeRatio
      if (q.chg60d !== null) columns.chg60d[i] = q.chg60d
      suspended[i] = q.suspended ? 1 : 0
    }
    const ind = input.indicators.get(code)
    if (ind) {
      if (ind.payoutTtm !== null) columns.payout[i] = ind.payoutTtm
      if (ind.roeTtm !== null) columns.roe[i] = ind.roeTtm
    }
    // 三大报表指标：每次构建快照时按最新行情与报表重算（不落库）
    const finRows = statements?.get(code)
    const packed = input.financials?.get(code)
    if (packed || (finRows && finRows.length > 0)) {
      const { totalMv, price } = marketInputs(q ?? null)
      const m: FinMetrics = packed ?? computeFinMetrics(finRows ?? [], totalMv, price)
      for (const f of FIN_FIELD_LIST) {
        const v = m[f]
        if (v !== null && v !== undefined && Number.isFinite(v)) columns[f][i] = v
      }
    }
    const b = boardRows[i]
    swCode[i] = b.swL1 ? (swIdx.codes.get(b.swL1) ?? 0) : 0
    emCode[i] = b.emIndustry ? emIdx.codes.get(b.emIndustry) ?? -1 : -1
    regionCode[i] = b.region ? regionIdx.codes.get(b.region) ?? -1 : -1
    concepts[i] = Uint16Array.from(b.concepts.map((c) => conceptIdx.get(c) ?? 65535).filter((x) => x !== 65535))
  }

  return {
    n,
    codes,
    names,
    markets,
    columns,
    isSt,
    suspended,
    listDays,
    listDateUnknown,
    swCode,
    emCode,
    regionCode,
    concepts,
    index,
    lists: { sw: swList, em: emList, concepts: conceptList, regions: regionList },
    swLoaded: input.swLoaded,
    builtAt: Date.now(),
    today,
  }
}

/** 该指标的数值是否可用：全部缺失（例如备用行情来源不提供 60 日涨幅）时为 false，界面对应条件置灰 */
/** 三大报表指标是否已有数据（任一报表字段有值即为 true；全部为空时财务条件置灰） */
export function hasStatementData(s: Snapshot): boolean {
  for (const f of FIN_FIELD_LIST) if (hasColumnData(s, f)) return true
  return false
}

export function hasColumnData(s: Snapshot, field: NumericField): boolean {
  const col = s.columns[field]
  for (let i = 0; i < col.length; i++) if (!Number.isNaN(col[i])) return true
  return false
}

export interface FilterResult {
  rows: Uint32Array
  excluded: {
    suspended: number
    newStocks: number
    conditions: number
    /** 其中因 PE(TTM) ≤ 0（亏损）而被 PE 区间条件排除的数量；未启用 PE 条件时为 0 */
    lossMaking: number
  }
}

/** 亏损股（PE ≤ 0）不满足任何 PE 区间条件：按 PRD 第 9 章口径，负 PE 视为无效值 */
export function isLossMakingPe(v: number): boolean {
  return !Number.isNaN(v) && v <= 0
}

/** 返回因亏损（PE ≤ 0）被排除的数量 */
function rangeMask(col: Float64Array, r: RangeCond, mask: Uint8Array, field: NumericField): number {
  let lossMaking = 0
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const v = col[i]
    if (Number.isNaN(v) || (r.lo !== null && v < r.lo) || (r.hi !== null && v > r.hi)) {
      mask[i] = 0
      continue
    }
    if (field === 'peTtm' && isLossMakingPe(v)) {
      mask[i] = 0
      lossMaking += 1
    }
  }
  return lossMaking
}

/** 默认排除开关 + ST + 分类条件（不含数值区间条件） */
function baseMask(s: Snapshot, c: ScreenConditions, o: ScreenOptions): Uint8Array {
  const n = s.n
  const mask = new Uint8Array(n).fill(1)
  for (let i = 0; i < n; i++) {
    if (o.excludeSuspended && s.suspended[i]) {
      mask[i] = 0
      continue
    }
    if (o.excludeNew && s.listDays[i] >= 0 && s.listDays[i] < o.newDays) mask[i] = 0
  }
  if (c.st === 'non_st') {
    for (let i = 0; i < n; i++) if (mask[i] && s.isSt[i]) mask[i] = 0
  } else if (c.st === 'st') {
    for (let i = 0; i < n; i++) if (mask[i] && !s.isSt[i]) mask[i] = 0
  }
  applyEnumMask(s.swCode, c.sw, s.lists.sw, mask)
  applyEnumMask(s.emCode, c.em, s.lists.em, mask)
  applyEnumMask(s.regionCode, c.regions, s.lists.regions, mask)

  if (c.concepts.length) {
    const allowed = new Set<number>()
    for (const name of c.concepts) {
      const idx = s.lists.concepts.indexOf(name)
      if (idx >= 0) allowed.add(idx)
    }
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue
      const own = s.concepts[i]
      let hit = false
      for (let k = 0; k < own.length; k++) {
        if (allowed.has(own[k])) {
          hit = true
          break
        }
      }
      if (!hit) mask[i] = 0
    }
  }
  return mask
}

/** 执行筛选：先应用默认排除开关，再逐条件做“并且” */
export function runFilter(s: Snapshot, c: ScreenConditions, o: ScreenOptions = DEFAULT_SCREEN_OPTIONS): FilterResult {
  const mask = baseMask(s, c, o)
  let excludedSusp = 0
  let excludedNew = 0
  for (let i = 0; i < s.n; i++) {
    if (!mask[i]) {
      if (o.excludeSuspended && s.suspended[i]) excludedSusp += 1
      else if (o.excludeNew && s.listDays[i] >= 0 && s.listDays[i] < o.newDays) excludedNew += 1
    }
  }
  const before = mask.reduce((acc, v) => acc + v, 0)

  let lossMaking = 0
  for (const f of RANGE_FIELDS) {
    const r = c.ranges[f]
    if (!r || !isRangeActive(r)) continue
    lossMaking += rangeMask(s.columns[f], r, mask, f)
  }

  return finish(mask, { suspended: excludedSusp, newStocks: excludedNew }, before, lossMaking)
}

/** 收尾：统计数量并输出命中行 */
function finish(mask: Uint8Array, base: { suspended: number; newStocks: number }, before: number, lossMaking: number): FilterResult {
  let count = 0
  for (let i = 0; i < mask.length; i++) count += mask[i]
  const rows = new Uint32Array(count)
  let j = 0
  for (let i = 0; i < mask.length; i++) if (mask[i]) rows[j++] = i
  return { rows, excluded: { suspended: base.suspended, newStocks: base.newStocks, conditions: before - count, lossMaking } }
}

export interface ConditionBreakdown {
  field: RangeField
  /** 其余条件都满足、但该指标没有数据的股票数量 */
  missing: number
  /** 其余条件都满足、该指标有数据但不在设定范围内的股票数量 */
  outOfRange: number
}

/**
 * 结果为空时逐个数值条件说明原因：假设只去掉这一个条件，其余条件都满足的股票里，
 * 有多少只没有该指标的数据、有多少只有数据但不在范围内。用于界面上解释“为什么是 0 只”。
 */
export function explainConditions(s: Snapshot, c: ScreenConditions, o: ScreenOptions = DEFAULT_SCREEN_OPTIONS): ConditionBreakdown[] {
  const active = RANGE_FIELDS.filter((f) => isRangeActive(c.ranges[f]))
  if (!active.length) return []
  const base = baseMask(s, c, o)
  const out: ConditionBreakdown[] = []
  for (const f of active) {
    const mask = base.slice()
    for (const g of active) {
      if (g === f) continue
      rangeMask(s.columns[g], c.ranges[g] as RangeCond, mask, g)
    }
    let missing = 0
    let outOfRange = 0
    const col = s.columns[f]
    const r = c.ranges[f] as RangeCond
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue
      const v = col[i]
      if (Number.isNaN(v)) missing += 1
      else if ((r.lo !== null && v < r.lo) || (r.hi !== null && v > r.hi)) outOfRange += 1
    }
    out.push({ field: f, missing, outOfRange })
  }
  return out
}

function applyEnumMask(codes: Int16Array, selected: string[], names: string[], mask: Uint8Array): void {
  if (!selected.length) return
  const allowed = new Set<number>()
  for (const name of selected) {
    const idx = names.indexOf(name)
    if (idx >= 0) allowed.add(idx)
  }
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] && !allowed.has(codes[i])) mask[i] = 0
  }
}

/** 排序命中行（稳定；缺失值始终排最后） */
export function sortRows(s: Snapshot, rows: Uint32Array | number[], field: SortField, desc: boolean): Uint32Array {
  const col = field === 'code' ? null : s.columns[field]
  const arr = Array.from(rows)
  if (field === 'code') {
    arr.sort((a, b) => (desc ? s.codes[b].localeCompare(s.codes[a]) : s.codes[a].localeCompare(s.codes[b])))
    return Uint32Array.from(arr)
  }
  const direction = desc ? -1 : 1
  /** 亏损股的负 PE 不参与排序（视为缺失，排最后），与“不满足任何 PE 区间条件”的口径一致 */
  const missing = (v: number) => Number.isNaN(v) || (field === 'peTtm' && isLossMakingPe(v))
  arr.sort((a, b) => {
    const va = col![a]
    const vb = col![b]
    const na = missing(va)
    const nb = missing(vb)
    if (na && nb) return 0
    if (na) return 1
    if (nb) return -1
    if (va === vb) return 0
    return va < vb ? -direction : direction
  })
  return Uint32Array.from(arr)
}

/** 结果行展示数据（现价与涨跌幅等字段均为界面格式化函数要求的单位：现价为万分之一元） */
export interface ResultRow {
  i: number
  code: string
  name: string
  price: number | null
  changePct: number | null
  peTtm: number | null
  payout: number | null
  roe: number | null
  totalMv: number | null
  turnover: number | null
  volumeRatio: number | null
  chg60d: number | null
}

export function resultRow(s: Snapshot, i: number): ResultRow {
  const f = (k: NumericField) => {
    const v = s.columns[k][i]
    return Number.isNaN(v) ? null : v
  }
  /** 亏损股的 PE 显示「—」（PRD 第 9 章：亏损时显示「—」） */
  const pe = f('peTtm')
  // 快照里的现价按“元”存（区间条件用元）；界面按“万分之一元”格式化，这里换算回去
  const price = f('price')
  return {
    i,
    code: s.codes[i],
    name: s.names[i],
    price: price === null ? null : Math.round(price * 10000),
    changePct: f('changePct'),
    peTtm: pe !== null && isLossMakingPe(pe) ? null : pe,
    payout: f('payout'),
    roe: f('roe'),
    totalMv: f('totalMv'),
    turnover: f('turnover'),
    volumeRatio: f('volumeRatio'),
    chg60d: f('chg60d'),
  }
}

export function boardOf(s: Snapshot, i: number): { sw: string; em: string | null; region: string | null; concepts: string[] } {
  const sw = s.lists.sw[s.swCode[i]] ?? SW_UNCLASSIFIED
  const em = s.emCode[i] >= 0 ? s.lists.em[s.emCode[i]] : null
  const region = s.regionCode[i] >= 0 ? s.lists.regions[s.regionCode[i]] : null
  const concepts = Array.from(s.concepts[i]).map((k) => s.lists.concepts[k]).filter(Boolean)
  return { sw, em, region, concepts }
}
