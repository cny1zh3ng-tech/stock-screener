import { describe, it, expect } from 'vitest'
import { strikeState } from './model'
import { breaths, breathScale, loadCell, loadFrames } from './timing'

describe('Hitting film', () => {
  it('uses only market share for the six poses, including the smallest selections', () => {
    for (const [stage, n] of [10000, 6400, 3600, 1600, 400, 20].entries()) {
      expect(strikeState(n, 10000).stage).toBe(stage)
      expect(strikeState(n * 2, 20000).stage).toBe(stage)
    }
    expect(strikeState(0, 5000).stage).toBe(0)
    expect(strikeState(0, 0).stage).toBe(0)
    expect(strikeState(1, 5000).stage).toBe(5)
  })
  for (const [stage, marks] of breaths.entries()) {
    it('contracts on inhalation and expands on exhalation in clip ' + (stage + 1), () => {
      const scaleAt = (f: number) => breathScale(stage, (f - marks[0]) / 24)
      expect(scaleAt(marks[0])).toBeCloseTo(1.03)
      expect(scaleAt(marks[4])).toBeCloseTo(0.97)
      expect(scaleAt(marks[8])).toBeCloseTo(scaleAt(marks[0]))
      for (let f = marks[0] + 1; f <= marks[8]; f++) {
        if (f <= marks[4]) expect(scaleAt(f)).toBeLessThan(scaleAt(f - 1))
        else expect(scaleAt(f)).toBeGreaterThan(scaleAt(f - 1))
      }
    })
  }
  it('traverses the same transition frames in either direction and clamps endpoints', () => {
    for (let sheet = 0; sheet < 5; sheet++) {
      for (let cell = 0; cell < loadFrames; cell++) {
        expect(loadCell(sheet + (cell + 0.5) / loadFrames)).toEqual({ sheet, cell })
      }
    }
    expect(loadCell(5)).toEqual({ sheet: 4, cell: loadFrames - 1 })
    expect(loadCell(-0.02)).toEqual({ sheet: 0, cell: 0 })
  })
})
