import { describe, expect, it } from 'vitest'
import { weekPeriod } from '../../shared/core/dates.ts'
import type { Dish, Intake, Meal, SharedRecord, Skip } from '../../app/model.ts'
import { kcalDayText, kcalJudge, kcalSpan, kcalSpanBasis, kcalSpanRule, kcalSpanText, kcalSpanUnknown } from './kcalDays.ts'
import { createKcalNorm } from './kcalNorm.ts'

/** Неделя 14–20 декабря 2026, понедельник — воскресенье. */
const at = '2026-12-14T10:00:00.000Z'
const AFTER = '2026-12-21'
const WEEK = weekPeriod('2026-12-14')

const flat = (text: string) => text.replace(/\s/g, ' ')

const dishes = new Map<string, Dish>(
  [
    { id: 'обед', updatedAt: at, name: 'обед', kcalPortion: 1000 },
    { id: 'чай', updatedAt: at, name: 'чай' },
  ].map((dish) => [dish.id, dish]),
)

let seq = 0
const eaten = (date: string, dishId: string, portions = 1, meal: Meal = 'lunch', fields: Partial<Intake> = {}): Intake => ({
  id: `i${++seq}`,
  updatedAt: at,
  date,
  meal,
  dishId,
  portions,
  ...fields,
})

// Основной приём один — обед: пропуски ужина и завтрака не мешают.
const lunchOnly: SharedRecord = { id: 'meals:main', updatedAt: at, meals: ['lunch'] }

const intake = [
  eaten('2026-12-14', 'обед', 2),
  eaten('2026-12-15', 'обед', 3),
  eaten('2026-12-16', 'обед', 1),
  // Сумма — нижняя граница: чай мог её поднять.
  eaten('2026-12-17', 'обед', 1),
  eaten('2026-12-17', 'чай', 1),
  // Обед не записан.
  eaten('2026-12-18', 'обед', 1, 'dinner'),
  eaten('2026-12-19', 'обед', 9, 'lunch', { deleted: true }),
]

const judgeOf = (meals: SharedRecord[], today = AFTER, skips: Skip[] = []) =>
  kcalJudge({ intake, meals: [lunchOnly, ...meals], skips }, dishes, today)
const spanOf = (meals: SharedRecord[], today = AFTER, skips: Skip[] = []) => kcalSpan(judgeOf(meals, today, skips), WEEK, today)

const BOTH = createKcalNorm({ min: 1500, max: 2500 }, '2026-12-01', at)

describe('дни отрезка в норме калорий (Р-83)', () => {
  it('ясные — в норме, больше, не набралось; без записей и с удалёнными — не в счёт', () => {
    const span = spanOf([BOTH])
    expect(span).toEqual({ met: 1, clear: 3, open: 2, rules: { min: 1500, max: 2500 } })
    expect(span && kcalSpanText(span)).toBe('в норме 1 день из 3 · 2 не ясны')
    expect(span && flat(kcalSpanRule(span))).toBe('1 500–2 500 ккал в день')
    expect(span && flat(kcalSpanBasis(span))).toBe('1 500–2 500 ккал в день: из 3 дней с ясным исходом, 2 не ясны')
  })

  it('«Не было» у пропущенного приёма делает день ясным', () => {
    const skip: Skip = { id: 's', updatedAt: at, date: '2026-12-18', meal: 'lunch' }
    expect(spanOf([BOTH], AFTER, [skip])).toMatchObject({ met: 1, clear: 4, open: 1 })
  })

  it('сегодня — как на «Сегодня»: не кончилось, но «больше» и «набрано» видны сразу; будущих дней нет', () => {
    expect(spanOf([BOTH], '2026-12-14')).toMatchObject({ met: 0, clear: 0, open: 1 })
    expect(spanOf([BOTH], '2026-12-15')).toMatchObject({ met: 1, clear: 2, open: 0 })
    expect(spanOf([createKcalNorm({ min: 1500 }, '2026-12-01', at)], '2026-12-14')).toMatchObject({ met: 1, clear: 1 })
  })

  it('норма сменилась посреди недели — дни судятся каждый по своей, вместо правила — «норма менялась»', () => {
    const span = spanOf([createKcalNorm({ min: 1000 }, '2026-12-14', at), createKcalNorm({ min: 1500 }, '2026-12-16', at)])
    expect(span).toEqual({ met: 2, clear: 3, open: 2, rules: null })
    expect(span && kcalSpanRule(span)).toBe('норма менялась')
    // Та же норма, записанная ещё раз, — не смена.
    expect(spanOf([BOTH, createKcalNorm({ min: 1500, max: 2500 }, '2026-12-16', at)])?.rules).toEqual({ min: 1500, max: 2500 })
  })

  it('дни до нормы и после снятия — не в счёт; не было ни в одном дне — null', () => {
    expect(spanOf([createKcalNorm({ min: 1500 }, '2026-12-15', at), createKcalNorm({}, '2026-12-16', at)])).toEqual({
      met: 1,
      clear: 1,
      open: 0,
      rules: { min: 1500 },
    })
    expect(spanOf([])).toBeNull()
    expect(spanOf([createKcalNorm({ min: 1500 }, '2026-12-21', at)])).toBeNull()
    expect(spanOf([createKcalNorm({ min: 1500 }, '2026-12-16', at)], '2026-12-15')).toBeNull()
  })

  it('ясных нет — словами, без «0 из 0»', () => {
    const none = { met: 0, clear: 0, open: 1, rules: null }
    expect(kcalSpanText(none)).toBe('ясных дней нет · 1 не ясен')
    expect(kcalSpanUnknown(none)).toBe('Ни одного дня с ясным исходом: 1 не ясен')
    expect(kcalSpanText({ ...none, open: 0 })).toBe('записей нет')
    expect(kcalSpanUnknown({ ...none, open: 0 })).toBe('Ни одного дня с ясным исходом: в дни с нормой записей нет')
  })
})

describe('день строкой', () => {
  const lines = (meals: SharedRecord[], today = AFTER) =>
    ['14', '15', '16', '17', '18', '19'].map((day) => flat(kcalDayText(judgeOf(meals, today)(`2026-12-${day}`))))

  it('число и исход теми же словами, что на «Сегодня»; пустой — «записей нет»', () => {
    expect(lines([BOTH])).toEqual([
      '2 000 ккал ✓',
      '3 000 ккал — больше на 500',
      '1 000 ккал — не набралось 500',
      '1 000 ккал — не ясно: у 1 записи калории не известны',
      '1 000 ккал — не ясно: обед не записан',
      'записей нет',
    ])
    expect(lines([BOTH], '2026-12-16')[2]).toBe('1 000 ккал — ещё 500, до предела 1 500')
  })

  it('нормы в тот день не было — только число', () => {
    expect(lines([createKcalNorm({ min: 1500 }, '2026-12-15', at)]).slice(0, 2)).toEqual(['2 000 ккал', '3 000 ккал ✓'])
  })

  it('калории не известны ни у одной — так и сказано', () => {
    const tea = kcalJudge({ intake: [eaten('2026-12-14', 'чай')], meals: [BOTH], skips: [] }, dishes, AFTER)
    expect(kcalDayText(tea('2026-12-14'))).toBe('ккал не известны ни у одной из 1 записи — не ясно')
  })
})
