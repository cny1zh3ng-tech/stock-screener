import type { RangeField, SortField } from '../core/screener'
import { FIN_FIELDS, type FinField, type FinFieldMeta } from './finmetrics'

export interface FieldMeta {
  label: string
  unit: string
  min: number
  max: number
  step: number
  digits: number
  /** 存储值 = 界面值 × scale */
  scale: number
  formula: string
  source: string
  frequency: string
  computed?: boolean
  short?: string
}

/** 报表指标的字段说明（与 FIELD_META 结构一致，由界面统一读取） */
export const FIN_FIELD_META: Record<FinField, FieldMeta> = Object.fromEntries(
  (Object.values(FIN_FIELDS) as FinFieldMeta[]).map((m) => [
    m.field,
    {
      label: m.label,
      unit: m.unit,
      min: m.min,
      max: m.max,
      step: m.step,
      digits: m.digits,
      scale: m.scale,
      formula: m.formula,
      source: '东方财富三大报表（按公式计算）',
      frequency: '每日首次打开',
      computed: true,
    },
  ]),
) as Record<FinField, FieldMeta>

export const FIELD_META: Record<RangeField, FieldMeta> = {
  peTtm: {
    label: 'PE(TTM)',
    unit: '倍',
    min: 0,
    max: 200,
    step: 0.1,
    digits: 1,
    scale: 1,
    formula: '总市值 ÷ 归母净利润 TTM；亏损（净利润 ≤ 0）为负值，不满足任何 PE 区间条件',
    source: '东方财富公开行情接口（直接提供）',
    frequency: '交易时段每 5 分钟',
  },
  payout: {
    label: '股息支付率',
    unit: '%',
    min: 0,
    max: 200,
    step: 1,
    digits: 1,
    scale: 1,
    formula: '近 12 个月（按除权除息日）现金分红总额 ÷ 归母净利润 TTM × 100%；亏损股不计算',
    source: '东方财富分红明细（由电脑脚本生成的分红汇总）+ 季度业绩',
    frequency: '每月（在电脑上运行数据脚本后更新）',
    computed: true,
  },
  roe: {
    label: 'ROE(TTM)',
    unit: '%',
    min: 0,
    max: 60,
    step: 0.1,
    digits: 1,
    scale: 1,
    formula: '归母净利润 TTM ÷ 平均归母净资产 × 100%；净资产 = 每股净资产 × 总股本，平均 = (期末 + 去年同期期末) ÷ 2',
    source: '东方财富季度业绩报表（按公式计算）',
    frequency: '每日首次打开',
    computed: true,
  },
  totalMv: {
    label: '总市值',
    unit: '亿',
    min: 0,
    max: 30000,
    step: 1,
    digits: 0,
    scale: 1e8,
    formula: '总股本 × 现价',
    source: '东方财富公开行情接口',
    frequency: '交易时段每 5 分钟',
  },
  changePct: {
    label: '当日涨幅',
    unit: '%',
    min: -20,
    max: 20,
    step: 0.1,
    digits: 2,
    scale: 1,
    formula: '(现价 − 昨收) ÷ 昨收 × 100%',
    source: '东方财富公开行情接口',
    frequency: '交易时段每 5 分钟',
  },
  turnover: {
    label: '换手率',
    unit: '%',
    min: 0,
    max: 30,
    step: 0.1,
    digits: 2,
    scale: 1,
    formula: '成交量 ÷ 流通股本 × 100%',
    source: '东方财富公开行情接口',
    frequency: '交易时段每 5 分钟',
  },
  volumeRatio: {
    label: '量比',
    unit: '',
    min: 0,
    max: 5,
    step: 0.01,
    digits: 2,
    scale: 1,
    formula: '当日每分钟平均成交量 ÷ 过去 5 个交易日每分钟平均成交量',
    source: '东方财富公开行情接口',
    frequency: '交易时段每 5 分钟',
  },
  chg60d: {
    label: '60 日涨幅',
    unit: '%',
    min: -50,
    max: 200,
    step: 0.1,
    digits: 2,
    scale: 1,
    formula: '(现价 − 60 个交易日前收盘价) ÷ 60 个交易日前收盘价 × 100%',
    source: '东方财富公开行情接口',
    frequency: '交易时段每 5 分钟',
  },
  ...FIN_FIELD_META,
}

export interface SortMeta {
  field: SortField
  label: string
  digits?: number
}

export const SORT_OPTIONS: SortMeta[] = [
  { field: 'totalMv', label: '总市值' },
  { field: 'price', label: '现价' },
  { field: 'changePct', label: '当日涨幅' },
  { field: 'peTtm', label: 'PE(TTM)' },
  { field: 'pb', label: '市净率' },
  { field: 'pcf', label: '市现率' },
  { field: 'payout', label: '股息支付率' },
  { field: 'roe', label: 'ROE(TTM)' },
  { field: 'roa', label: 'ROA(TTM)' },
  { field: 'eps', label: '基本每股收益(TTM)' },
  { field: 'bps', label: '每股净资产' },
  { field: 'grossMargin', label: '毛利率(TTM)' },
  { field: 'netMargin', label: '销售净利率(TTM)' },
  { field: 'debtRatio', label: '资产负债率' },
  { field: 'ocfPerShare', label: '每股经营现金流' },
  { field: 'ocf', label: '经营现金流净额(TTM)' },
  { field: 'ncfRatio', label: '净现比' },
  { field: 'fcf', label: '自由现金流(TTM)' },
  { field: 'parentNp', label: '归母净利润(TTM)' },
  { field: 'revenue', label: '营业收入(TTM)' },
  { field: 'deductNp', label: '扣非归母净利润(TTM)' },
  { field: 'turnover', label: '换手率' },
  { field: 'volumeRatio', label: '量比' },
  { field: 'chg60d', label: '60 日涨幅' },
  { field: 'code', label: '代码' },
]

export function sortLabel(field: SortField): string {
  return SORT_OPTIONS.find((s) => s.field === field)?.label ?? String(field)
}

/** 把「结果为空」的原因说明转成一句话（见 screener.ts 的 explainConditions） */
export function describeBreakdown(b: { field: string; missing: number; outOfRange: number }): string {
  const label = FIELD_META[b.field as RangeField]?.label ?? b.field
  if (b.missing === 0 && b.outOfRange === 0) return `${label}：其余条件已经筛不出股票，这个条件不是原因`
  const parts: string[] = []
  if (b.outOfRange > 0) parts.push(`${b.outOfRange} 只有数据但不在设定范围内`)
  if (b.missing > 0) parts.push(`${b.missing} 只没有该指标的数据`)
  const tail = b.missing > 0 && b.outOfRange === 0 ? '（数据尚未就绪或数据源未提供，可在“设置”里同步财务数据后再试）' : ''
  return `${label}：其余条件都满足的股票中，${parts.join('，')}${tail}`
}
