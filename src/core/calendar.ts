/**
 * 交易时段判断：周一至周五 09:30–11:30、13:00–15:00，节假日按交易日历剔除。
 * 交易日历未就绪时退化为“只看工作日”。
 */

export function isWeekday(d: Date): boolean {
  const w = d.getDay()
  return w >= 1 && w <= 5
}

export function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function isTradingDay(d: Date, calendar: Set<string> | null): boolean {
  if (!isWeekday(d)) return false
  if (calendar && calendar.size > 0) return calendar.has(dateKey(d))
  return true
}

export function isTradingTime(d: Date, calendar: Set<string> | null): boolean {
  if (!isTradingDay(d, calendar)) return false
  const minutes = d.getHours() * 60 + d.getMinutes()
  const inMorning = minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30
  const inAfternoon = minutes >= 13 * 60 && minutes < 15 * 60
  return inMorning || inAfternoon
}

/** 收盘后（15:00 之后）视为“非交易时段，显示收盘数据” */
export function sessionLabel(d: Date, calendar: Set<string> | null): string {
  if (isTradingTime(d, calendar)) return '交易时段'
  if (isTradingDay(d, calendar) && d.getHours() * 60 + d.getMinutes() < 9 * 60 + 30) return '开盘前'
  return '非交易时段'
}
