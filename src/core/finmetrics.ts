import type { FinStatement, Quote } from '../types'
import { quarterEnds, ttmFromCum } from './indicators'

/**
 * 财务报表指标（由三大报表计算，供筛选器使用）
 * - 资产负债表项目：最新报告期期末余额；比率类用同一期末余额计算
 * - 利润表、现金流量表项目：TTM（最近四个季度），TTM(Q) = 累计(Q) + 去年年报 − 去年同期累计；Q 为年报时直接取累计值
 * - 金额类指标的存储单位为「元」，界面按「亿」显示（scale = 1e8）
 * - 任一所需数据缺失时该指标为 null，不满足任何区间条件
 */

export type FinModule = 'balance' | 'income' | 'cashflow' | 'key'

export type FinField =
  // 资产负债表
  | 'interestDebt'
  | 'netDebt'
  | 'monetaryFunds'
  | 'restrictedFunds'
  | 'debtRatio'
  | 'notesRece'
  | 'inventory'
  | 'parentEquity'
  | 'goodwill'
  | 'currentRatio'
  | 'quickRatio'
  | 'contractLiab'
  | 'fixedAssets'
  // 利润表
  | 'parentNp'
  | 'revenue'
  | 'deductNp'
  | 'grossMargin'
  | 'netMargin'
  | 'periodExpenseRatio'
  | 'eps'
  | 'operateProfit'
  | 'rdExpense'
  | 'impairmentLoss'
  // 现金流量表
  | 'ocf'
  | 'ncfRatio'
  | 'fcf'
  | 'capex'
  | 'salesReceived'
  | 'icf'
  | 'financingCf'
  | 'divInterestPaid'
  | 'cceAdd'
  | 'borrowReceived'
  | 'debtRepaid'
  // 关键指标（报表推算部分）
  | 'roa'
  | 'bps'
  | 'ocfPerShare'
  | 'pb'
  | 'pcf'

export interface FinFieldMeta {
  field: FinField
  module: FinModule
  label: string
  unit: string
  /** 界面滑块范围（按界面单位） */
  min: number
  max: number
  step: number
  digits: number
  /** 存储值 = 界面值 × scale */
  scale: number
  formula: string
  /** 需要行情（总市值或收盘价）参与计算 */
  needsQuote?: boolean
}

const YI = 1e8

function amount(field: FinField, module: FinModule, label: string, min: number, max: number, step: number, digits: number, formula: string): FinFieldMeta {
  return { field, module, label, unit: '亿', min, max, step, digits, scale: YI, formula }
}
function ratio(field: FinField, module: FinModule, label: string, unit: string, min: number, max: number, step: number, digits: number, formula: string, extra: Partial<FinFieldMeta> = {}): FinFieldMeta {
  return { field, module, label, unit, min, max, step, digits, scale: 1, formula, ...extra }
}

/** 各模块的指标清单与顺序（按用户给出的顺序；关键指标里与报表重复的项目直接引用同一字段） */
export const FIN_FIELDS: Record<FinField, FinFieldMeta> = {
  // ---- 资产负债表 ----
  interestDebt: amount('interestDebt', 'balance', '有息负债', 0, 10000, 1, 0, '短期借款 + 一年内到期的非流动负债 + 长期借款 + 应付债券 + 租赁负债（期末余额）'),
  netDebt: amount('netDebt', 'balance', '净债务', -5000, 5000, 1, 0, '有息负债 − 货币资金（期末余额）；为负表示货币资金多于有息负债'),
  monetaryFunds: amount('monetaryFunds', 'balance', '货币资金', 0, 5000, 1, 0, '资产负债表「货币资金」期末余额'),
  restrictedFunds: amount('restrictedFunds', 'balance', '受限货币资金', 0, 1000, 1, 1, '货币资金 − 期末现金及现金等价物余额（推算值，与财报附注披露的受限资金可能略有差异）；货币资金少于现金等价物余额时不计算'),
  debtRatio: ratio('debtRatio', 'balance', '资产负债率', '%', 0, 100, 1, 1, '负债合计 ÷ 资产总计 × 100%（期末余额）'),
  notesRece: amount('notesRece', 'balance', '应收票据及应收账款', 0, 5000, 1, 0, '资产负债表「应收票据及应收账款」期末余额'),
  inventory: amount('inventory', 'balance', '存货', 0, 5000, 1, 0, '资产负债表「存货」期末余额'),
  parentEquity: amount('parentEquity', 'balance', '归母所有者权益', -500, 50000, 1, 0, '归属于母公司所有者权益合计（期末余额）'),
  goodwill: amount('goodwill', 'balance', '商誉', 0, 1000, 1, 0, '资产负债表「商誉」期末余额'),
  currentRatio: ratio('currentRatio', 'balance', '流动比率', '倍', 0, 10, 0.05, 2, '流动资产合计 ÷ 流动负债合计（期末余额）'),
  quickRatio: ratio('quickRatio', 'balance', '速动比率', '倍', 0, 10, 0.05, 2, '(流动资产合计 − 存货) ÷ 流动负债合计（期末余额）'),
  contractLiab: amount('contractLiab', 'balance', '合同负债', 0, 3000, 1, 0, '资产负债表「合同负债」期末余额'),
  fixedAssets: amount('fixedAssets', 'balance', '固定资产及在建工程', 0, 5000, 1, 0, '固定资产 + 在建工程（期末余额）'),

  // ---- 利润表（TTM） ----
  parentNp: amount('parentNp', 'income', '归母净利润', -100, 2000, 1, 0, '归属于母公司所有者的净利润，最近四个季度合计（TTM）'),
  revenue: amount('revenue', 'income', '营业收入', 0, 10000, 1, 0, '营业收入，最近四个季度合计（TTM）'),
  deductNp: amount('deductNp', 'income', '扣非归母净利润', -100, 2000, 1, 0, '扣除非经常性损益后归属于母公司所有者的净利润，最近四个季度合计（TTM）'),
  grossMargin: ratio('grossMargin', 'income', '毛利率', '%', -50, 150, 1, 1, '(营业收入 − 营业成本) ÷ 营业收入 × 100%（TTM）'),
  netMargin: ratio('netMargin', 'income', '销售净利率', '%', -100, 100, 1, 1, '净利润 ÷ 营业收入 × 100%（TTM）'),
  periodExpenseRatio: ratio('periodExpenseRatio', 'income', '期间费用率', '%', 0, 200, 1, 1, '(销售费用 + 管理费用 + 研发费用 + 财务费用) ÷ 营业收入 × 100%（TTM）'),
  eps: ratio('eps', 'income', '基本每股收益', '元', -5, 20, 0.05, 2, '基本每股收益，最近四个季度合计（TTM）'),
  operateProfit: amount('operateProfit', 'income', '营业利润', -100, 2000, 1, 0, '营业利润，最近四个季度合计（TTM）'),
  rdExpense: amount('rdExpense', 'income', '研发费用', 0, 1000, 1, 0, '研发费用，最近四个季度合计（TTM）'),
  impairmentLoss: amount('impairmentLoss', 'income', '信用及资产减值损失', 0, 200, 1, 1, '信用减值损失 + 资产减值损失（均按损失金额计，金额越大说明计提的减值越多），最近四个季度合计（TTM）'),

  // ---- 现金流量表（TTM） ----
  ocf: amount('ocf', 'cashflow', '经营活动现金流量净额', -500, 5000, 1, 0, '经营活动产生的现金流量净额，最近四个季度合计（TTM）'),
  ncfRatio: ratio('ncfRatio', 'cashflow', '净现比', '倍', -10, 20, 0.1, 2, '经营活动现金流量净额 ÷ 归母净利润（均为 TTM）'),
  fcf: amount('fcf', 'cashflow', '自由现金流', -500, 5000, 1, 0, '经营活动现金流量净额 − 购建固定资产、无形资产和其他长期资产支付的现金（TTM）'),
  capex: amount('capex', 'cashflow', '购建长期资产支付的现金', 0, 5000, 1, 0, '购建固定资产、无形资产和其他长期资产支付的现金，最近四个季度合计（TTM）'),
  salesReceived: amount('salesReceived', 'cashflow', '销售商品收到的现金', 0, 10000, 1, 0, '销售商品、提供劳务收到的现金，最近四个季度合计（TTM）'),
  icf: amount('icf', 'cashflow', '投资活动现金流量净额', -5000, 5000, 1, 0, '投资活动产生的现金流量净额，最近四个季度合计（TTM）'),
  financingCf: amount('financingCf', 'cashflow', '筹资活动现金流量净额', -3000, 5000, 1, 0, '筹资活动产生的现金流量净额，最近四个季度合计（TTM）'),
  divInterestPaid: amount('divInterestPaid', 'cashflow', '分配股利及偿付利息支付的现金', 0, 3000, 1, 0, '分配股利、利润或偿付利息支付的现金，最近四个季度合计（TTM）'),
  cceAdd: amount('cceAdd', 'cashflow', '现金及现金等价物净增加额', -1000, 1000, 1, 0, '现金及现金等价物净增加额，最近四个季度合计（TTM）'),
  borrowReceived: amount('borrowReceived', 'cashflow', '取得借款收到的现金', 0, 10000, 1, 0, '取得借款收到的现金，最近四个季度合计（TTM）'),
  debtRepaid: amount('debtRepaid', 'cashflow', '偿还债务支付的现金', 0, 10000, 1, 0, '偿还债务支付的现金，最近四个季度合计（TTM）'),

  // ---- 关键指标（报表推算部分） ----
  roa: ratio('roa', 'key', 'ROA(TTM)', '%', -50, 50, 0.5, 1, '净利润 TTM ÷ 平均总资产 × 100%；平均总资产 = (期末总资产 + 去年同期期末总资产) ÷ 2', { needsQuote: false }),
  bps: ratio('bps', 'key', '每股净资产', '元', -20, 200, 0.1, 2, '归母所有者权益 ÷ 总股本；总股本 = 总市值 ÷ 收盘价', { needsQuote: true }),
  ocfPerShare: ratio('ocfPerShare', 'key', '每股经营现金流', '元', -20, 50, 0.1, 2, '经营活动现金流量净额 TTM ÷ 总股本；总股本 = 总市值 ÷ 收盘价', { needsQuote: true }),
  pb: ratio('pb', 'key', '市净率', '倍', 0, 50, 0.1, 2, '总市值 ÷ 归母所有者权益（期末余额）', { needsQuote: true }),
  pcf: ratio('pcf', 'key', '市现率', '倍', 0, 200, 0.5, 2, '总市值 ÷ 经营活动现金流量净额 TTM；经营现金流 ≤ 0 时不计算', { needsQuote: true }),
}

/** 各模块包含的字段（含引用行情/已有指标的字段）。关键指标顺序：ROE、ROA、每股收益、每股净资产、毛利率、负债率、每股现金流、净利润率、总市值、市盈率(TTM)、市净率、市现率 */
export const MODULE_FIELDS: Record<FinModule, Array<FinField | 'roe' | 'totalMv' | 'peTtm'>> = {
  balance: [
    'interestDebt',
    'netDebt',
    'monetaryFunds',
    'restrictedFunds',
    'debtRatio',
    'notesRece',
    'inventory',
    'parentEquity',
    'goodwill',
    'currentRatio',
    'quickRatio',
    'contractLiab',
    'fixedAssets',
  ],
  income: ['parentNp', 'revenue', 'deductNp', 'grossMargin', 'netMargin', 'periodExpenseRatio', 'eps', 'operateProfit', 'rdExpense', 'impairmentLoss'],
  cashflow: ['ocf', 'ncfRatio', 'fcf', 'capex', 'salesReceived', 'icf', 'financingCf', 'divInterestPaid', 'cceAdd', 'borrowReceived', 'debtRepaid'],
  key: ['roe', 'roa', 'eps', 'bps', 'grossMargin', 'debtRatio', 'ocfPerShare', 'netMargin', 'totalMv', 'peTtm', 'pb', 'pcf'],
}

export type FinMetrics = Partial<Record<FinField, number | null>>

const div = (a: number | null, b: number | null): number | null => {
  if (a === null || b === null || b === 0) return null
  const v = a / b
  return Number.isFinite(v) ? v : null
}
const add = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b)
/** 占比 % */
const pct = (a: number | null, b: number | null): number | null => {
  const v = div(a, b)
  return v === null ? null : v * 100
}

/**
 * 由一只股票的三大报表行计算全部财务指标（纯函数）
 * @param rows 该股票各报告期的报表行（同一报告期重复时保留公告日较新的一行）
 * @param totalMv 总市值（元），可为空
 * @param price 收盘价（元），可为空
 */
export function computeFinMetrics(rows: FinStatement[], totalMv: number | null, price: number | null): FinMetrics {
  const byDate = new Map<string, FinStatement>()
  for (const r of rows) {
    if (!r || !r.reportDate) continue
    const prev = byDate.get(r.reportDate)
    if (!prev || (r.noticeDate ?? '') >= (prev.noticeDate ?? '')) byDate.set(r.reportDate, r)
  }
  if (byDate.size === 0) return {}
  const dates = [...byDate.keys()].sort()
  const latest = dates[dates.length - 1]
  const latestRow = byDate.get(latest) ?? null

  const cum = <K extends keyof FinStatement>(k: K) => (d: string) => byDate.get(d)?.[k] ?? null
  /** 累计值（分）→ TTM 金额（元） */
  const ttmYuan = (k: keyof FinStatement) => {
    const v = ttmFromCum(cum(k) as (d: string) => number | null, latest)
    return v === null ? null : v / 100
  }
  /** 期末余额（分）→ 元 */
  const endYuan = (k: keyof FinStatement) => {
    const v = latestRow?.[k]
    return typeof v === 'number' ? v / 100 : null
  }

  const end = endYuan
  const totalAssets = end('totalAssets')
  const yearAgoAssets = endYuanOf(byDate, quarterEnds(latest, 5)[4], 'totalAssets')
  const totalLiab = end('totalLiabilities')
  const currentAssets = end('currentAssets')
  const currentLiab = end('currentLiab')
  const inventory = end('inventory')
  const monetaryFunds = end('monetaryFunds')
  const endCce = end('endCce')
  const interestDebt = end('interestDebt')
  const parentEquity = end('parentEquity')
  const fixedAsset = end('fixedAsset')
  const cip = end('cip')
  const np = ttmYuan('np')
  const parentNp = ttmYuan('parentNp')
  const revenue = ttmYuan('revenue')
  const operateCost = ttmYuan('operateCost')
  const periodExpense = ttmYuan('periodExpense')
  const ocf = ttmYuan('ocf')
  const capex = ttmYuan('capex')
  const creditLoss = ttmYuan('creditImpairmentLoss')
  const assetLoss = ttmYuan('assetImpairmentLoss')

  const totalShares = totalMv !== null && price !== null && price > 0 ? totalMv / price : null
  const avgAssets = totalAssets === null ? null : yearAgoAssets === null ? totalAssets : (totalAssets + yearAgoAssets) / 2
  const debtRatio = div(totalLiab, totalAssets)

  return {
    interestDebt,
    netDebt: interestDebt === null || monetaryFunds === null ? null : interestDebt - monetaryFunds,
    monetaryFunds,
    /** 只有当货币资金不少于期末现金及现金等价物时才能推算；否则（公司把货币资金以外的项目也计入现金等价物）视为无法推算 */
    restrictedFunds: monetaryFunds === null || endCce === null || endCce > monetaryFunds ? null : monetaryFunds - endCce,
    debtRatio: debtRatio === null ? null : debtRatio * 100,
    notesRece: end('notesAndAccountsRece'),
    inventory,
    parentEquity,
    goodwill: end('goodwill'),
    currentRatio: div(currentAssets, currentLiab),
    quickRatio: div(add(currentAssets, inventory === null ? null : -inventory), currentLiab),
    contractLiab: end('contractLiab'),
    fixedAssets: add(fixedAsset, cip),

    parentNp,
    revenue,
    deductNp: ttmYuan('deductParentNp'),
    grossMargin: revenue === null || operateCost === null ? null : pct(revenue - operateCost, revenue),
    netMargin: pct(np, revenue),
    periodExpenseRatio: pct(periodExpense, revenue),
    eps: ttmFromCum(cum('basicEps') as (d: string) => number | null, latest),
    operateProfit: ttmYuan('operateProfit'),
    rdExpense: ttmYuan('rdExpense'),
    impairmentLoss: add(creditLoss, assetLoss),

    ocf,
    ncfRatio: div(ocf, parentNp),
    fcf: ocf === null || capex === null ? null : ocf - capex,
    capex,
    salesReceived: ttmYuan('salesReceived'),
    icf: ttmYuan('icf'),
    financingCf: ttmYuan('fcfFinancing'),
    divInterestPaid: ttmYuan('dividendInterestPaid'),
    cceAdd: ttmYuan('cceAdd'),
    borrowReceived: ttmYuan('borrowReceived'),
    debtRepaid: ttmYuan('debtRepaid'),

    roa: pct(np, avgAssets),
    bps: div(parentEquity, totalShares),
    ocfPerShare: div(ocf, totalShares),
    pb: div(totalMv, parentEquity),
    pcf: ocf !== null && ocf > 0 ? div(totalMv, ocf) : null,
  }
}

function endYuanOf(byDate: Map<string, FinStatement>, date: string, k: keyof FinStatement): number | null {
  const v = byDate.get(date)?.[k]
  return typeof v === 'number' ? v / 100 : null
}

/** 总市值与收盘价来自行情（缺失时依赖行情的指标为空） */
export function marketInputs(quote: Quote | null): { totalMv: number | null; price: number | null } {
  const price = quote?.price != null ? quote.price / 10000 : null
  const totalMv = quote?.totalMv ?? null
  return { totalMv, price }
}

export { YI as AMOUNT_SCALE }
