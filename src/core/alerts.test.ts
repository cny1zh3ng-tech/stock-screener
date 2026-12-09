import { describe, expect, it } from 'vitest'
import type { AlertRule } from '../types'
import { alertTitle, evaluateStock, judgePnl, judgePrice, sortAlerts, validateRule } from './alerts'

const Y = (yuan: number) => Math.round(yuan * 10000)

function rule(partial: Partial<AlertRule>): AlertRule {
  return {
    ruleId: 'r1',
    code: '600519',
    kind: 1,
    tpLow: null,
    tpHigh: null,
    slLow: null,
    slHigh: null,
    nearPct: 3,
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    ...partial,
  }
}

describe('止盈止损判定', () => {
  it('价格区间：价格落在止盈区间内 → 进入止盈', () => {
    const ev = judgePrice(Y(1688), rule({ tpLow: Y(1650), tpHigh: Y(1700) }))
    expect(ev?.status).toBe('inside')
    expect(ev?.zone).toBe('take_profit')
    expect(ev && alertTitle(ev)).toBe('进入止盈区间')
  })

  it('价格越过止盈上限仍算进入，并标记已越过', () => {
    const ev = judgePrice(Y(1750), rule({ tpLow: Y(1650), tpHigh: Y(1700) }))
    expect(ev?.status).toBe('inside')
    expect(ev?.beyond).toBe(true)
    expect(ev && alertTitle(ev)).toBe('已越过止盈区间')
  })

  it('价格区间：距止损区间 2% → 即将进入止损；距 4% → 不提示', () => {
    const near = judgePrice(Y(48.96), rule({ slLow: Y(46), slHigh: Y(48) }))
    expect(near?.status).toBe('near')
    expect(near?.zone).toBe('stop_loss')
    expect(near?.distancePct).toBeCloseTo(2, 6)
    expect(judgePrice(Y(49.92), rule({ slLow: Y(46), slHigh: Y(48) }))).toBeNull()
    expect(judgePrice(Y(47.5), rule({ slLow: Y(46), slHigh: Y(48) }))?.status).toBe('inside')
    expect(judgePrice(Y(45), rule({ slLow: Y(46), slHigh: Y(48) }))?.beyond).toBe(true)
  })

  it('盈亏比例：≤ 止损线进入；距止损线 3 个百分点以内即将进入', () => {
    const r = rule({ kind: 2, tpLow: 2000, slHigh: -800 })
    expect(judgePnl(-8.5, r)?.status).toBe('inside')
    expect(judgePnl(-8.5, r)?.zone).toBe('stop_loss')
    expect(judgePnl(-5, r)?.status).toBe('near')
    expect(judgePnl(-5, r)?.distancePct).toBeCloseTo(3, 6)
    expect(judgePnl(-4.9, r)).toBeNull()
    expect(judgePnl(21, r)?.zone).toBe('take_profit')
    expect(judgePnl(19, r)?.status).toBe('near')
  })

  it('TC-05 提示排序：A 进入止盈区间、B 即将进入止损区间 → A 排在 B 前', () => {
    const a = evaluateStock('600519', [rule({ tpLow: Y(1650), tpHigh: Y(1700) })], Y(1688), 10)
    const b = evaluateStock('601318', [rule({ ruleId: 'r2', code: '601318', slLow: Y(46), slHigh: Y(48) })], Y(48.96), -6)
    expect(a?.status).toBe('inside')
    expect(b?.status).toBe('near')
    const sorted = sortAlerts([b!, a!])
    expect(sorted[0].code).toBe('600519')
    expect(sorted[0].status).toBe('inside')
    expect(sorted[1].code).toBe('601318')
  })

  it('同一股票多条规则取最严重状态；停用的规则不参与；盈亏比例模式无持仓时跳过', () => {
    const rules = [
      rule({ ruleId: 'near', tpLow: Y(1800) }),
      rule({ ruleId: 'inside', slHigh: Y(1700) }),
      rule({ ruleId: 'off', tpLow: Y(1600), enabled: false }),
    ]
    expect(evaluateStock('600519', rules, Y(1650), null)?.ruleId).toBe('inside')
    const pct = [rule({ ruleId: 'p', kind: 2, slHigh: -800 })]
    expect(evaluateStock('600519', pct, Y(1650), null)).toBeNull()
    expect(evaluateStock('600519', pct, Y(1650), -9)?.status).toBe('inside')
  })

  it('规则校验：止损需低于止盈；至少设置一个区间', () => {
    expect(validateRule({ kind: 1, tpLow: null, tpHigh: null, slLow: null, slHigh: null, nearPct: 3 })?.message).toMatch(/至少/)
    expect(validateRule({ kind: 1, tpLow: Y(28), tpHigh: Y(30), slLow: Y(20), slHigh: Y(29), nearPct: 3 })?.field).toBe('slHigh')
    expect(validateRule({ kind: 1, tpLow: Y(28), tpHigh: Y(26), slLow: null, slHigh: null, nearPct: 3 })?.field).toBe('tpHigh')
    expect(validateRule({ kind: 1, tpLow: Y(28), tpHigh: Y(30), slLow: Y(20), slHigh: Y(21), nearPct: 3 })).toBeNull()
    expect(validateRule({ kind: 2, tpLow: 2000, tpHigh: null, slLow: null, slHigh: -800, nearPct: 0.5 })?.field).toBe('nearPct')
  })

  it('规则校验：价格区间模式只填上限（止盈）或只填下限（止损）时不会触发，必须提示补齐', () => {
    expect(validateRule({ kind: 1, tpLow: null, tpHigh: Y(30), slLow: null, slHigh: null, nearPct: 3 })?.field).toBe('tpLow')
    expect(validateRule({ kind: 1, tpLow: null, tpHigh: null, slLow: Y(20), slHigh: null, nearPct: 3 })?.field).toBe('slHigh')
    // 止盈只填下限、止损只填上限都是合法的
    expect(validateRule({ kind: 1, tpLow: Y(30), tpHigh: null, slLow: null, slHigh: Y(20), nearPct: 3 })).toBeNull()
  })
})
