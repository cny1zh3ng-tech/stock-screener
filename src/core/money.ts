/**
 * 金额与价格的整数运算。金额一律整数「分」，价格一律整数「万分之一元」。
 * 所有用户输入用字符串解析为整数，禁止经过浮点运算写入存储。
 */

export const PRICE_UNIT = 10000 // 1 元 = 10000
export const CENT_PER_YUAN = 100

/** 把用户输入的十进制字符串解析为整数，scale 为放大倍数（价格 10000，金额 100）。
 *  超过 scale 允许的小数位数时，多余位数直接截断并在返回值中标记 invalid。 */
export function parseDecimalToInt(input: string, scale: 10000 | 100 | 1): { value: number | null; error: string | null } {
  const s = input.trim()
  if (s === '') return { value: null, error: null }
  if (!/^\d+(\.\d+)?$/.test(s)) return { value: null, error: '请输入非负数字' }
  const [intPart, fracPart = ''] = s.split('.')
  const maxFrac = scale === 10000 ? 4 : scale === 100 ? 2 : 0
  if (fracPart.length > maxFrac) return { value: null, error: `最多保留 ${maxFrac} 位小数` }
  const padded = (fracPart + '0'.repeat(maxFrac)).slice(0, maxFrac)
  const value = Number(intPart) * scale + Number(padded === '' ? '0' : padded)
  if (!Number.isSafeInteger(value)) return { value: null, error: '数值过大' }
  return { value, error: null }
}

/** 价格（万分之一元）→ 显示字符串，保留 2 位小数 */
export function formatPrice(price: number | null | undefined, digits = 2): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return '—'
  const negative = price < 0
  const abs = Math.abs(price)
  const int = Math.floor(abs / PRICE_UNIT)
  const frac = abs % PRICE_UNIT
  const divisor = Math.pow(10, 4 - digits)
  const roundedFrac = Math.round(frac / divisor)
  let intPart = int
  let fracPart = roundedFrac
  if (roundedFrac >= Math.pow(10, digits)) {
    intPart += 1
    fracPart = 0
  }
  const text = `${intPart.toLocaleString('en-US')}.${String(fracPart).padStart(digits, '0')}`
  return negative ? `-${text}` : text
}

/** 金额（分）→ 显示字符串，千分位，2 位小数 */
export function formatMoney(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—'
  const negative = cents < 0
  const abs = Math.abs(Math.round(cents))
  const int = Math.floor(abs / 100)
  const frac = abs % 100
  const text = `${int.toLocaleString('en-US')}.${String(frac).padStart(2, '0')}`
  return negative ? `-${text}` : text
}

/** 带正负号的金额（分） */
export function formatSignedMoney(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—'
  const text = formatMoney(cents)
  return cents > 0 ? `+${text}` : text
}

/** 百分比（浮点 %）→ 显示字符串，默认 2 位小数 */
export function formatPct(pct: number | null | undefined, digits = 2): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '—'
  return `${pct.toFixed(digits)}%`
}

export function formatSignedPct(pct: number | null | undefined, digits = 2): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '—'
  return `${pct > 0 ? '+' : ''}${pct.toFixed(digits)}%`
}

/** 总市值（元）→ 中文单位显示 */
export function formatMarketCap(yuan: number | null | undefined): string {
  if (yuan === null || yuan === undefined || !Number.isFinite(yuan)) return '—'
  const abs = Math.abs(yuan)
  if (abs >= 1e12) return `${(yuan / 1e12).toFixed(2)} 万亿`
  if (abs >= 1e8) return `${(yuan / 1e8).toFixed(abs >= 1e10 ? 0 : 1)} 亿`
  if (abs >= 1e4) return `${(yuan / 1e4).toFixed(0)} 万`
  return Math.round(yuan).toString()
}

/** 成交金额（分）= 价格（万分之一元）× 股数 ÷ 10000 × 100，四舍五入 */
export function tradeAmountCents(price: number, qty: number): number {
  return Math.round((price * qty) / 100)
}

/** 涨跌方向：1 涨 / -1 跌 / 0 平 */
export function signOf(v: number | null | undefined): 1 | -1 | 0 {
  if (v === null || v === undefined || !Number.isFinite(v) || v === 0) return 0
  return v > 0 ? 1 : -1
}

export function formatTime(ts: number | null | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export function formatDate(ts: number | null | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function todayString(now = new Date()): string {
  return formatDate(now.getTime())
}

export function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return formatDate(d.getTime())
}

export function daysBetween(fromStr: string, toStr: string): number {
  const a = new Date(fromStr + 'T00:00:00').getTime()
  const b = new Date(toStr + 'T00:00:00').getTime()
  return Math.round((b - a) / 86400000)
}
