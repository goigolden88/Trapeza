import { describe, expect, it } from 'vitest'
import type { Dish, Intake } from '../../app/model.ts'
import { tapDish } from './day.ts'
import {
  dishRatingLong,
  dishRatings,
  dishRatingShort,
  RATING_MAX,
  RATING_STARS,
  rateRecord,
  ratingOf,
  ratingText,
  tapStar,
} from './rating.ts'
import { repeatItems } from './repeat.ts'
import { itemsFromRecords } from './templates.ts'
import { usualDishes } from './usual.ts'

const at = '2026-03-01T10:00:00.000Z'

const coffee: Dish = { id: 'dish:кофе', updatedAt: at, name: 'Кофе' }
const borsch: Dish = { id: 'dish:борщ', updatedAt: at, name: 'Борщ' }

let next = 0
function eaten(dishId: string, fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${String(next).padStart(3, '0')}`, updatedAt: at, date: '2026-03-02', meal: 'breakfast', dishId, ...fields }
}

describe('оценка записи — Р-65', () => {
  it('звёзды — от одной до предела', () => {
    expect(RATING_STARS).toEqual([1, 2, 3, 4, 5])
    expect(RATING_STARS.length).toBe(RATING_MAX)
  })

  it('законна только целая от 1 до предела', () => {
    expect(ratingOf({ rating: 1 })).toBe(1)
    expect(ratingOf({ rating: 5 })).toBe(5)
    expect(ratingOf({})).toBeUndefined()
    for (const odd of [0, 6, -1, 4.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(ratingOf({ rating: odd })).toBeUndefined()
    expect(ratingOf({ rating: '4' as unknown as number })).toBeUndefined()
    expect(ratingOf({ rating: null as unknown as number })).toBeUndefined()
  })

  it('тап по звезде ставит её, по выбранной — снимает', () => {
    expect(tapStar(undefined, 3)).toBe(3)
    expect(tapStar(3, 4)).toBe(4)
    expect(tapStar(4, 2)).toBe(2)
    expect(tapStar(3, 3)).toBeUndefined()
  })

  it('тап по звезде у записи — Р-84: ставит, меняет, снимает; прочие поля на месте', () => {
    const record = eaten(coffee.id, { place: 'Бар', portions: 2 })
    const rated = rateRecord(record, 4)
    expect(rated).toEqual({ ...record, rating: 4 })
    expect(rateRecord(rated, 5)).toEqual({ ...record, rating: 5 })
    expect('rating' in rateRecord(rated, 4)).toBe(false)
    expect(rateRecord({ ...record, rating: 9 }, 1)).toEqual({ ...record, rating: 1 })
  })

  it('в строке записи: «★4»; нет или кривая — пусто', () => {
    expect(ratingText({ rating: 4 })).toBe('★4')
    expect(ratingText({})).toBe('')
    expect(ratingText({ rating: 8 })).toBe('')
  })
})

describe('средняя оценка блюда — Р-65', () => {
  it('оценок нет — блюда в ответе нет', () => {
    expect(dishRatings([], [coffee])).toEqual(new Map())
    expect(dishRatings([eaten(coffee.id), eaten(coffee.id)], [coffee]).has(coffee.id)).toBe(false)
  })

  it('одна оценка: средняя — она; основание — все живые записи блюда', () => {
    const ratings = dishRatings([eaten(coffee.id, { rating: 3 }), eaten(coffee.id), eaten(borsch.id)], [coffee, borsch])
    expect(ratings.get(coffee.id)).toEqual({ average: 3, rated: 1, records: 2 })
    expect(ratings.has(borsch.id)).toBe(false)
  })

  it('одна цифра после запятой; округление от целых', () => {
    const fives = [5, 4, 4, 4, 4].map((rating) => eaten(coffee.id, { rating }))
    const many = [...fives, ...Array.from({ length: 7 }, () => eaten(coffee.id))]
    const rating = dishRatings(many, [coffee]).get(coffee.id)
    expect(rating).toEqual({ average: 4.2, rated: 5, records: 12 })
    // 87 / 20 = 4,35 — вверх, без хвоста двоичной дроби.
    const twenty = [...Array.from({ length: 13 }, () => 4), ...Array.from({ length: 7 }, () => 5)]
    expect(dishRatings(twenty.map((each) => eaten(coffee.id, { rating: each })), [coffee]).get(coffee.id)?.average).toBe(4.4)
  })

  it('запись слитого блюда — под живым (Р-12)', () => {
    const tomb: Dish = { id: 'dish:кофе-2', updatedAt: at, name: 'кофе', deleted: true, movedTo: coffee.id }
    const ratings = dishRatings([eaten(coffee.id, { rating: 5 }), eaten(tomb.id, { rating: 2 })], [coffee, tomb])
    expect(ratings.get(coffee.id)).toEqual({ average: 3.5, rated: 2, records: 2 })
    expect(ratings.has(tomb.id)).toBe(false)
  })

  it('удалённая запись не в счёт — ни в оценки, ни в основание', () => {
    const ratings = dishRatings(
      [eaten(coffee.id, { rating: 4 }), eaten(coffee.id, { rating: 1, deleted: true }), eaten(coffee.id, { deleted: true })],
      [coffee],
    )
    expect(ratings.get(coffee.id)).toEqual({ average: 4, rated: 1, records: 1 })
  })

  it('кривое значение в среднюю не идёт, запись — в основание идёт', () => {
    const ratings = dishRatings(
      [eaten(coffee.id, { rating: 2 }), eaten(coffee.id, { rating: 9 }), eaten(coffee.id, { rating: 3.5 })],
      [coffee],
    )
    expect(ratings.get(coffee.id)).toEqual({ average: 2, rated: 1, records: 3 })
    expect(dishRatings([eaten(coffee.id, { rating: 0 })], [coffee]).has(coffee.id)).toBe(false)
  })

  it('тексты: в строке блюда и в карточке — с основанием (Р-01)', () => {
    expect(dishRatingShort({ average: 4.2, rated: 5, records: 12 })).toBe('★ 4,2 (5)')
    expect(dishRatingShort({ average: 3, rated: 1, records: 1 })).toBe('★ 3,0 (1)')
    expect(dishRatingLong({ average: 4.2, rated: 5, records: 12 })).toBe('Оценка 4,2 из 5 — по 5 записям из 12')
    expect(dishRatingLong({ average: 3, rated: 1, records: 4 })).toBe('Оценка 3,0 из 5 — по 1 записи из 4')
    expect(dishRatingLong({ average: 4.5, rated: 2, records: 2 })).toBe('Оценка 4,5 из 5 — по 2 записям из 2')
  })
})

describe('копии записей оценку не переносят — Р-65', () => {
  const rated = eaten(coffee.id, { rating: 5, portions: 2, date: '2026-03-01' })

  it('«Как вчера»', () => {
    expect(repeatItems([rated], [])).toEqual([{ dishId: coffee.id, portions: 2 }])
  })

  it('шаблон из записанного', () => {
    expect(itemsFromRecords([rated], true)).toEqual([{ meal: 'breakfast', dishId: coffee.id, portions: 2 }])
  })

  it('«Как обычно?»', () => {
    const usual = usualDishes([rated], 'breakfast', '2026-03-02')
    expect(usual?.items).toEqual([{ dishId: coffee.id, portions: 2 }])
  })

  it('повторный тап по блюду прибавляет порцию и оценку сохраняет', () => {
    const make = () => ({ id: 'new', updatedAt: at, date: '2026-03-02', meal: 'breakfast' as const })
    expect(tapDish([rated], coffee.id, make)).toEqual({ record: { ...rated, portions: 3 }, added: false })
    const fresh = tapDish([], coffee.id, make)
    expect('record' in fresh && 'rating' in fresh.record).toBe(false)
  })
})
