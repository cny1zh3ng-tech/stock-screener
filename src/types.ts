/**
 * 领域模型（与东财字段完全解耦）
 *
 * 单位约定（全项目强制）：
 * - 金额：整数「分」
 * - 价格：整数「万分之一元」
 * - 比例：浮点数，单位 %
 * - 时间：毫秒时间戳
 */

export type Market = 0 | 1 // 0 = 深/北，1 = 沪

/** 行情来源：东方财富（主）；腾讯（东方财富限制访问时的备用来源，不提供上市日期、60 日涨幅、行业与板块归属） */
export type QuoteSource = 'eastmoney' | 'tencent'

export type Board = 1 | 2 | 3 | 4 | 5 // 1 沪主板 2 深主板 3 创业板 4 科创板 5 北交所

/** 股票基础信息 */
export interface StockBasic {
  code: string
  market: Market
  name: string
  isSt: boolean
  listDate: string | null // YYYY-MM-DD
  board: Board
}

/** 行情快照 */
export interface Quote {
  code: string
  price: number | null // 万分之一元；停牌为 null
  prevClose: number | null // 万分之一元
  changePct: number | null // 当日涨幅 %
  turnoverRate: number | null // 换手率 %
  volumeRatio: number | null // 量比
  chg60d: number | null // 60 日涨幅 %
  totalMv: number | null // 总市值（元，整数）
  peTtm: number | null // 市盈率 TTM；亏损为负
  suspended: boolean
}

/** 季度财务（报告期累计口径） */
export interface FinQuarter {
  code: string
  reportDate: string // YYYY-MM-DD
  revenueCum: number | null // 分
  npCum: number | null // 归母净利润（分）
  bps: number | null // 每股净资产（元）
  epsCum: number | null // 基本 EPS（累计，元）
  roeWeightCum: number | null // 加权 ROE（累计，%）
  noticeDate: string | null
  reportType: string // 一季报/半年报/三季报/年报
}

/**
 * 三大报表（东方财富 F10 报表接口，按报告期批量取得）。只保留筛选用到的项目。
 * - 金额：整数「分」
 * - 资产负债表项目为报告期末余额；利润表、现金流量表项目为报告期年初至今累计值
 * - 同一 (code, reportDate) 的三张报表合并存为一行
 */
export interface FinStatement {
  code: string
  reportDate: string // YYYY-MM-DD
  noticeDate: string | null
  // ---- 资产负债表（期末余额） ----
  monetaryFunds: number | null // 货币资金
  notesAndAccountsRece: number | null // 应收票据及应收账款
  inventory: number | null // 存货
  contractLiab: number | null // 合同负债
  fixedAsset: number | null // 固定资产
  cip: number | null // 在建工程
  goodwill: number | null // 商誉
  parentEquity: number | null // 归属于母公司所有者权益合计
  totalAssets: number | null // 资产总计
  totalLiabilities: number | null // 负债合计
  currentAssets: number | null // 流动资产合计
  currentLiab: number | null // 流动负债合计
  interestDebt: number | null // 有息负债 = 短期借款 + 一年内到期的非流动负债 + 长期借款 + 应付债券 + 租赁负债
  // ---- 利润表（年初至今累计） ----
  revenue: number | null // 营业收入
  operateCost: number | null // 营业成本
  np: number | null // 净利润（含少数股东损益）
  parentNp: number | null // 归属于母公司所有者的净利润
  deductParentNp: number | null // 扣除非经常性损益后的归母净利润
  operateProfit: number | null // 营业利润
  basicEps: number | null // 基本每股收益（元）
  rdExpense: number | null // 研发费用
  periodExpense: number | null // 期间费用 = 销售费用 + 管理费用 + 研发费用 + 财务费用
  /** 信用减值损失：正数表示损失（东财字段以负数表示损失，这里已取反并取绝对值） */
  creditImpairmentLoss: number | null
  assetImpairmentLoss: number | null // 资产减值损失：正数表示损失
  // ---- 现金流量表（年初至今累计） ----
  salesReceived: number | null // 销售商品、提供劳务收到的现金
  ocf: number | null // 经营活动产生的现金流量净额
  capex: number | null // 购建固定资产、无形资产和其他长期资产支付的现金
  icf: number | null // 投资活动产生的现金流量净额
  borrowReceived: number | null // 取得借款收到的现金
  debtRepaid: number | null // 偿还债务支付的现金
  dividendInterestPaid: number | null // 分配股利、利润或偿付利息支付的现金
  fcfFinancing: number | null // 筹资活动产生的现金流量净额
  cceAdd: number | null // 现金及现金等价物净增加额
  endCce: number | null // 期末现金及现金等价物余额（用于推算受限货币资金 = 货币资金 − 期末现金及现金等价物余额）
}

/** 三张报表：资产负债表 / 利润表 / 现金流量表 */
export type StatementKind = 'balance' | 'income' | 'cashflow'

/** 衍生指标 */
export interface Indicator {
  code: string
  npTtm: number | null // 分
  revenueTtm: number | null // 分
  roeTtm: number | null // %
  /** 报告期累计归母净利润同比 %（与东财“净利润同比”口径一致；上年同期为负或缺失时为 null） */
  npReportYoy: number | null
  revReportYoy: number | null
  dpsTtm: number | null // 近 12 个月每股税前派息（万分之一元/股）
  payoutTtm: number | null // 股息支付率 %
  divYield: number | null // 股息率 %
  latestReport: string | null
  updatedAt: number
}

/** 已实施的分红记录（除权除息日非空） */
export interface DividendRecord {
  reportDate: string
  exDate: string
  dpsPretax: number | null // 每股税前派息（元）
  totalShares: number | null // 除权日总股本
  planText: string | null // 方案描述
}

/** 行业与板块归属 */
export interface BoardInfo {
  code: string
  swL1: string | null
  swL2: string | null
  emIndustry: string | null
  region: string | null
  concepts: string[]
}

export const SW_UNCLASSIFIED = '申万未分类'

export type TradeSide = 1 | 2 // 1 买入 2 卖出

export interface Trade {
  tradeId: string
  code: string
  side: TradeSide
  tradeDate: string
  price: number // 万分之一元
  qty: number
  amount: number // 分
  commission: number // 分
  stampTax: number // 分
  transferFee: number // 分
  note: string
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export type AlertKind = 1 | 2 // 1 价格区间 2 盈亏比例

/**
 * 止盈止损规则：
 * - kind=1：四个值为价格（万分之一元）
 * - kind=2：四个值为盈亏比例 % × 100（整数），例如 +15% 存 1500
 * 任意区间可为 null（表示不设该区间）
 */
export interface AlertRule {
  ruleId: string
  code: string
  kind: AlertKind
  tpLow: number | null
  tpHigh: number | null
  slLow: number | null
  slHigh: number | null
  nearPct: number // 1~10
  enabled: boolean
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export interface WatchItem {
  code: string
  note: string
  sort: number
  createdAt: number
  deletedAt: number | null
}

export interface Settings {
  refreshIntervalMin: number // 行情刷新间隔（分钟）
  nearPct: number // “即将进入”阈值（%）
  excludeSuspended: boolean
  excludeNew: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  refreshIntervalMin: 5,
  nearPct: 3,
  excludeSuspended: true,
  excludeNew: true,
}

export interface MetaRow {
  key: string
  value: string
  updatedAt: number
}

export interface PerfLogRow {
  id?: number
  metric: string
  valueMs: number
  deviceHint: string
  createdAt: number
}

export interface ErrorLogRow {
  id?: number
  source: string
  message: string
  stack: string
  createdAt: number
}

/** PE 历史缓存（为下一步“PE 历史分位”预留） */
export interface PeHistoryRow {
  code: string
  dates: string[]
  peTtm: number[]
  lastDate: string | null
  updatedAt: number
}
