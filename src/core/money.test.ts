import { describe, expect, it } from 'vitest'
import { formatMoney, formatPrice, parseDecimalToInt, tradeAmountCents } from './money'

describe('金额与价格整数运算', () => {
  it('价格解析：最多 4 位小数，放大到万分之一元', () => {
    expect(parseDecimalToInt('10', 10000)).toEqual({ value: 100000, error: null })
    expect(parseDecimalToInt('1688.005', 10000)).toEqual({ value: 16880050, error: null })
    expect(parseDecimalToInt(' 0.1234 ', 10000)).toEqual({ value: 1234, error: null })
    expect(parseDecimalToInt('1.12345', 10000).value).toBeNull()
    expect(parseDecimalToInt('abc', 10000).error).not.toBeNull()
    expect(parseDecimalToInt('', 10000)).toEqual({ value: null, error: null })
  })

  it('金额解析：最多 2 位小数，放大到分', () => {
    expect(parseDecimalToInt('5', 100)).toEqual({ value: 500, error: null })
    expect(parseDecimalToInt('0.65', 100)).toEqual({ value: 65, error: null })
    expect(parseDecimalToInt('1005.5', 100)).toEqual({ value: 100550, error: null })
    expect(parseDecimalToInt('1.234', 100).error).not.toBeNull()
  })

  it('成交金额按分四舍五入，不经过浮点误差累积', () => {
    expect(tradeAmountCents(100000, 100)).toBe(100000) // 10 元 × 100 股 = 1000.00 元
    expect(tradeAmountCents(123457, 300)).toBe(Math.round((123457 * 300) / 100))
    expect(tradeAmountCents(1000, 100)).toBe(1000) // 0.1 元 × 100 股 = 10 元
  })

  it('显示格式：千分位、固定小数位、缺失值显示 —', () => {
    expect(formatPrice(16880000)).toBe('1,688.00')
    expect(formatPrice(1502)).toBe('0.15')
    expect(formatPrice(99995)).toBe('10.00') // 进位
    expect(formatPrice(null)).toBe('—')
    expect(formatMoney(12845000)).toBe('128,450.00')
    expect(formatMoney(-5)).toBe('-0.05')
    expect(formatMoney(null)).toBe('—')
  })
})
