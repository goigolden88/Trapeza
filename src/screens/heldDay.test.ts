import { describe, expect, it } from 'vitest'
import { heldDay } from './heldDay.ts'

const [EVENING, NEXT, AFTER] = ['2026-12-25', '2026-12-26', '2026-12-27']

/** Экран по шагам: каждый — какое сегодня и набрано ли; показанный день помнится. */
function screen(steps: readonly (readonly [today: string, typed: boolean])[]): string[] {
  let shown = steps[0]![0]
  return steps.map(([today, typed]) => (shown = heldDay(shown, today, typed)))
}

describe('полночь ждёт набранного — Р-94', () => {
  it('ничего не набрано — новый день сразу', () => {
    expect(screen([[EVENING, false], [NEXT, false]])).toEqual([EVENING, NEXT])
  })

  it('набрано — день прежний', () => {
    expect(screen([[EVENING, true], [NEXT, true]])).toEqual([EVENING, EVENING])
  })

  it('набрано и записано: после полуночи — тогда и новый день, до неё — как без набранного', () => {
    expect(screen([[EVENING, true], [NEXT, true], [NEXT, false]])).toEqual([EVENING, EVENING, NEXT])
    expect(screen([[EVENING, true], [EVENING, false], [NEXT, false]])).toEqual([EVENING, EVENING, NEXT])
  })

  it('две полуночи подряд: держится первый день, после записи — сразу нынешний', () => {
    expect(screen([[EVENING, true], [NEXT, true], [AFTER, true], [AFTER, false]])).toEqual([EVENING, EVENING, EVENING, AFTER])
  })

  it('набрали уже на новом дне — держится он', () => {
    expect(screen([[EVENING, false], [NEXT, false], [NEXT, true], [AFTER, true]])).toEqual([EVENING, NEXT, NEXT, NEXT])
  })
})
