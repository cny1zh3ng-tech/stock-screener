/**
 * 腾讯行情合并成全市场行情行（Repository.mergeTencentMarketRows，纯函数）。
 * 数据库用 mock 替代（本文件不读写本地库）。
 */
import { describe, expect, it, vi } from 'vitest'
import type { BoardInfo, Quote, StockBasic } from '../types'

vi.mock('./db', () => ({
  db: {},
  getMeta: async () => null,
  setMeta: async () => undefined,
}))

import { Repository } from './repository'

const MOUTAI: StockBasic = { code: '600519', market: 1, name: '贵州茅台', isSt: false, listDate: '2001-08-27', board: 1 }
const OLD: Quote = { code: '600519', price: 15000000, prevClose: 14900000, changePct: 0.67, turnoverRate: 0.9, volumeRatio: 1.5, chg60d: 8.4, totalMv: 1.8e12, peTtm: 22, suspended: false }

function local() {
  const stocks = new Map<string, StockBasic>([['600519', MOUTAI]])
  const quotes = new Map<string, Quote>([['600519', OLD]])
  const boards = new Map<string, BoardInfo>([['600519', { code: '600519', swL1: '银行', swL2: null, emIndustry: '白酒', region: '贵州', concepts: ['白酒', '消费'] }]])
  return { stocks, quotes, boards }
}

describe('mergeTencentMarketRows', () => {
  it('腾讯提供的项覆盖；腾讯没有的项保留本地已有值', () => {
    const repo = new Repository()
    const rows = repo.mergeTencentMarketRows(
      [MOUTAI],
      [{ code: '600519', price: 100000, prevClose: 98000, changePct: 2.04, turnoverRate: 0.5, volumeRatio: 1.2, peTtm: 12, totalMv: 50100000000, suspended: false }],
      local(),
    )
    expect(rows).toEqual([
      {
        stock: MOUTAI,
        emIndustry: '白酒',
        region: '贵州',
        concepts: ['白酒', '消费'],
        price: 100000,
        prevClose: 98000,
        changePct: 2.04,
        turnoverRate: 0.5,
        volumeRatio: 1.2,
        chg60d: 8.4,
        totalMv: 50100000000,
        peTtm: 12,
        suspended: false,
      },
    ])
  })

  it('本地没有的股票：腾讯没有的数据项保持为空（不做估算），停牌与否按腾讯的判断', () => {
    const repo = new Repository()
    const rows = repo.mergeTencentMarketRows(
      [{ code: '920002', market: 0, name: '*ST万达' }],
      [{ code: '920002', price: null, prevClose: 443200, changePct: null, turnoverRate: null, volumeRatio: 0, peTtm: null, totalMv: null, suspended: true }],
      local(),
    )
    expect(rows[0]).toEqual({
      stock: { code: '920002', market: 0, name: '*ST万达', isSt: true, listDate: null, board: 5 },
      emIndustry: null,
      region: null,
      concepts: [],
      price: null,
      prevClose: 443200,
      changePct: null,
      turnoverRate: null,
      volumeRatio: 0,
      chg60d: null,
      totalMv: null,
      peTtm: null,
      suspended: true,
    })
  })

  it('腾讯未返回的股票：整行沿用本地旧行情，原有上市日期、行业等保持不变', () => {
    const repo = new Repository()
    const rows = repo.mergeTencentMarketRows([MOUTAI], [], local())
    expect(rows[0]).toMatchObject({ stock: MOUTAI, price: OLD.price, changePct: OLD.changePct, turnoverRate: OLD.turnoverRate, chg60d: 8.4, peTtm: 22, emIndustry: '白酒', suspended: false })
    // 本地也没有行情的股票：价格等全部为空，视为停牌
    const unknown = repo.mergeTencentMarketRows([{ code: '000001', market: 0, name: '平安银行' }], [], local())
    expect(unknown[0]).toMatchObject({ stock: { code: '000001', market: 0, name: '平安银行', listDate: null, board: 2 }, price: null, changePct: null, suspended: true })
  })
})
