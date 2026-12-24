import { describe, expect, it } from 'vitest'
import { addDays } from '../../shared/core/dates.ts'
import { onThisDay } from '../../shared/core/feed.ts'
import type { Dish, Intake } from '../../app/model.ts'
import { MISSING_DISH } from './feed.ts'
import { HABIT_DAYS, HABIT_WINDOW_DAYS, memories } from './memories.ts'

const at = '2026-03-01T10:00:00.000Z'
const TODAY = '2026-12-24'
/** Месяц назад ровно в это число. */
const THEN = '2026-11-24'

const pie: Dish = { id: 'dish:пирожок', updatedAt: at, name: 'Пирожок с капустой' }
const tea: Dish = { id: 'dish:чай', updatedAt: at, name: 'Чай' }
const pilaf: Dish = { id: 'dish:плов', updatedAt: at, name: 'Плов' }
const dishes = [pie, tea, pilaf]

const PLACE = 'Кофейня у парка'

let next = 0
function eaten(dish: Dish, fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${String(next).padStart(3, '0')}`, updatedAt: at, date: THEN, meal: 'snack', dishId: dish.id, ...fields }
}

/** Кривая дата — как пришла бы синхронизацией. */
const odd = (value: string) => value as Intake['date']

/** Что покажет блок: название и строка под ним. */
const seen = (intake: readonly Intake[], list: readonly Dish[] = dishes) =>
  memories({ intake, dishes: list }, TODAY).map((item) => [item.title, item.detail])

/** Записи блюда за `count` дней подряд, последний — THEN. */
const daysInRow = (dish: Dish, count: number, fields: Partial<Intake> = {}) =>
  Array.from({ length: count }, (_, ago) => eaten(dish, { date: addDays(THEN, -ago), ...fields }))

/** Есть ли строка за THEN. */
const recalled = (intake: readonly Intake[]) =>
  memories({ intake, dishes }, TODAY).some((item) => item.date === THEN)

describe('«В этот день»: место — Р-87', () => {
  it('одной строкой за день, под ним — что ели, со звёздами; ведёт в тот день', () => {
    const intake = [eaten(pie, { place: PLACE, rating: 5 }), eaten(tea, { place: PLACE, rating: 4 })]
    expect(memories({ intake, dishes }, TODAY)).toEqual([
      {
        kind: 'intake',
        id: `place:${THEN}:${PLACE.toLowerCase()}`,
        date: THEN,
        title: PLACE,
        detail: 'Пирожок с капустой ★5, Чай ★4',
        link: `/?day=${THEN}`,
      },
    ])
  })

  it('два написания — одно место; блюда — в порядке приёмов', () => {
    const intake = [
      eaten(tea, { place: ' кофейня  у ПАРКА ', meal: 'dinner', id: 'a' }),
      eaten(pie, { place: PLACE, meal: 'breakfast', id: 'b' }),
    ]
    expect(seen(intake)).toEqual([[PLACE, 'Пирожок с капустой, Чай']])
  })

  it('одно блюдо дважды без оценок — один раз', () => {
    expect(seen([eaten(tea, { place: PLACE }), eaten(tea, { place: PLACE, meal: 'dinner' })])).toEqual([[PLACE, 'Чай']])
  })

  it('в трёх днях из окна — вспоминается, в четырёх — привычное', () => {
    expect(recalled(daysInRow(tea, HABIT_DAYS - 1, { place: PLACE }))).toBe(true)
    expect(recalled(daysInRow(tea, HABIT_DAYS, { place: PLACE }))).toBe(false)
  })

  it('окно — со своим днём: первый его день в счёт, день до него — нет; позднее — тоже нет', () => {
    const three = daysInRow(tea, HABIT_DAYS - 1, { place: PLACE })
    const back = (ago: number) => eaten(pie, { place: PLACE, date: addDays(THEN, -ago) })
    expect(recalled([...three, back(HABIT_WINDOW_DAYS - 1)])).toBe(false)
    expect(recalled([...three, back(HABIT_WINDOW_DAYS)])).toBe(true)
    expect(recalled([...three, back(-1)])).toBe(true)
  })
})

describe('«В этот день»: блюдо на пять звёзд — Р-87', () => {
  it('пять звёзд дома — есть, под ним приём; четыре и без оценки — нет', () => {
    expect(seen([eaten(pilaf, { rating: 5, meal: 'lunch' }), eaten(tea, { rating: 4 }), eaten(pie)])).toEqual([
      ['Плов ★5', 'Обед'],
    ])
  })

  it('дважды за день — одна строка с обоими приёмами', () => {
    expect(seen([eaten(pilaf, { rating: 5, meal: 'dinner' }), eaten(pilaf, { rating: 5, meal: 'lunch' })])).toEqual([
      ['Плов ★5', 'Обед, Ужин'],
    ])
  })

  it('пять звёзд в месте — строкой места, второй раз не идёт', () => {
    expect(seen([eaten(pilaf, { rating: 5, place: PLACE })])).toEqual([[PLACE, 'Плов ★5']])
  })

  it('в трёх днях из окна — вспоминается, в четырёх — привычное, с любой оценкой', () => {
    const best = eaten(pilaf, { rating: 5 })
    const before = (count: number) => daysInRow(pilaf, count + 1).slice(1)
    expect(recalled([best, ...before(HABIT_DAYS - 2)])).toBe(true)
    expect(recalled([best, ...before(HABIT_DAYS - 1)])).toBe(false)
  })
})

describe('«В этот день»: чего не вспоминает — Р-87', () => {
  it('удалённая запись и кривая дата не идут — и в привычное не считаются', () => {
    expect(seen([eaten(tea, { place: PLACE, deleted: true }), eaten(pilaf, { rating: 5, date: odd('24.11') })])).toEqual([])
    const three = daysInRow(tea, HABIT_DAYS - 1, { place: PLACE })
    expect(recalled([...three, eaten(tea, { place: PLACE, date: addDays(THEN, -9), deleted: true })])).toBe(true)
  })

  it('оценка 7 — без звёзд, и пятёркой не считается', () => {
    expect(seen([eaten(tea, { place: PLACE, rating: 7 })])).toEqual([[PLACE, 'Чай']])
    expect(seen([eaten(pilaf, { rating: 7 })])).toEqual([])
  })

  it('блюдо из надгробия — своим последним именем; блюда нет вовсе — так и сказано', () => {
    const intake = [eaten(pilaf, { rating: 5, meal: 'lunch' })]
    expect(seen(intake, [{ ...pilaf, deleted: true }])).toEqual([['Плов ★5', 'Обед']])
    expect(seen(intake, [])).toEqual([[`${MISSING_DISH} ★5`, 'Обед']])
  })

  it('пустая база — пусто', () => {
    expect(memories({ intake: [], dishes: [] }, TODAY)).toEqual([])
  })
})

it('ядро берёт из строк нужный день: месяц назад', () => {
  const intake = [eaten(tea, { place: PLACE }), eaten(pie, { place: PLACE, date: addDays(THEN, -1) })]
  const found = onThisDay(memories({ intake, dishes }, TODAY), TODAY)
  expect(found.map((each) => [each.label, each.day, each.shown.map((item) => item.detail)])).toEqual([
    ['Месяц назад', THEN, ['Чай']],
  ])
})
