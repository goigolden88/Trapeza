import { describe, expect, it } from 'vitest'
import type { Dish, Intake } from '../../app/model.ts'
import { tapDish } from './day.ts'
import {
  PLACE_HINTS,
  placeButtons,
  placeDishes,
  placeDishText,
  placeHints,
  placeOf,
  placesOf,
  placeSummary,
  placeText,
  placeVerdict,
  tapDishAt,
  type Place,
} from './places.ts'
import { dishRatings } from './rating.ts'
import { repeatItems } from './repeat.ts'
import { itemsFromRecords } from './templates.ts'
import { usualDishes } from './usual.ts'

const at = '2026-03-01T10:00:00.000Z'

const coffee: Dish = { id: 'dish:кофе', updatedAt: at, name: 'Кофе' }
const borsch: Dish = { id: 'dish:борщ', updatedAt: at, name: 'Борщ' }
const pie: Dish = { id: 'dish:пирог', updatedAt: at, name: 'Пирог' }
const dishes = [coffee, borsch, pie]

const HOME = 'Кофейня у дома'
const CANTEEN = 'Столовая'

let next = 0
function eaten(dishId: string, fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${String(next).padStart(3, '0')}`, updatedAt: at, date: '2026-03-02', meal: 'breakfast', dishId, ...fields }
}

/** Кривое место — как пришло бы синхронизацией. */
const odd = (value: unknown) => value as string

/** Единственное место из записей. */
function only(intake: readonly Intake[]): Place {
  const places = placesOf(intake)
  expect(places).toHaveLength(1)
  return places[0] as Place
}

/** Средняя кофе в одном месте по таким оценкам. */
const rated = (ratings: readonly number[]) =>
  placeDishes(only(ratings.map((rating) => eaten(coffee.id, { rating, place: HOME }))), dishes)[0]

describe('место записи — Р-70', () => {
  it('законно только непустой текст; пробелы убираются', () => {
    expect(placeOf({ place: '  Кофейня   у дома ' })).toBe(HOME)
    for (const place of [undefined, '', '   ', odd(7), odd(null), odd({}), odd(['Бар'])]) {
      expect(placeOf(place === undefined ? {} : { place })).toBeUndefined()
    }
  })

  it('кривое место и удалённая запись — ни в списке мест, ни в подсказках, ни в строке', () => {
    const intake = [
      eaten(coffee.id, { place: odd(7) }),
      eaten(coffee.id, { place: ' ' }),
      eaten(coffee.id, { place: HOME, deleted: true }),
      eaten(coffee.id),
    ]
    expect(placesOf(intake)).toEqual([])
    expect(placeHints([], { id: 'x', date: '2026-03-02', meal: 'breakfast' }, '')).toEqual([])
    expect(placeText({ place: odd(7) }, [])).toBe('')
  })

  it('одно место — без учёта регистра, пробелов и «ё»; написание — из самой поздней записи', () => {
    const intake = [
      eaten(coffee.id, { date: '2026-03-05', place: 'Ёлка  у дома' }),
      eaten(coffee.id, { date: '2026-03-02', place: 'елка у дома', updatedAt: '2026-04-01T10:00:00.000Z' }),
      eaten(coffee.id, { date: '2026-03-03', place: ' ЕЛКА у дома ' }),
    ]
    const place = only(intake)
    expect(place).toMatchObject({ name: 'Ёлка у дома', days: 3, last: '2026-03-05' })
    expect(placeSummary(place)).toBe('3 записи')
    expect(placeText(intake[1] as Intake, [place])).toBe('Ёлка у дома')
    // Тот же день — решает `updatedAt`.
    const later = eaten(coffee.id, { date: '2026-03-05', place: 'Елка у Дома', updatedAt: '2026-03-06T10:00:00.000Z' })
    expect(only([later, ...intake]).name).toBe('Елка у Дома')
    expect(only([...intake, later]).name).toBe('Елка у Дома')
  })

  it('порядок: по числу дней, а не записей; при равенстве — по последнему дню, затем по названию', () => {
    const intake = [
      // Четыре записи, но день один.
      ...[1, 2, 3, 4].map(() => eaten(coffee.id, { date: '2026-03-20', place: 'Бар' })),
      eaten(coffee.id, { date: '2026-03-01', place: CANTEEN }),
      eaten(coffee.id, { date: '2026-03-02', place: CANTEEN }),
      eaten(coffee.id, { date: '2026-03-21', place: 'Яма' }),
      eaten(coffee.id, { date: '2026-03-20', place: 'Арка' }),
    ]
    expect(placesOf(intake).map((place) => place.name)).toEqual([CANTEEN, 'Яма', 'Арка', 'Бар'])
  })
})

describe('подсказки под полем «Где» — Р-70', () => {
  const own = eaten(borsch.id, { date: '2026-03-10', meal: 'dinner' })
  const intake = [
    eaten(coffee.id, { date: '2026-03-01', place: CANTEEN }),
    eaten(coffee.id, { date: '2026-03-02', place: CANTEEN }),
    eaten(coffee.id, { date: '2026-03-10', meal: 'dinner', place: HOME }),
    own,
  ]

  it('первым — место другой записи того же приёма того же дня', () => {
    const places = placesOf(intake)
    expect(places.map((place) => place.name)).toEqual([CANTEEN, HOME])
    expect(placeHints(places, own, '')).toEqual([HOME, CANTEEN])
    expect(placeHints(places, { ...own, meal: 'lunch' }, '')).toEqual([CANTEEN, HOME])
    expect(placeHints(places, { ...own, date: '2026-03-11' }, '')).toEqual([CANTEEN, HOME])
  })

  it('своё место записи первым не делает: нужна другая запись приёма', () => {
    const alone = eaten(borsch.id, { date: '2026-03-15', meal: 'dinner', place: HOME })
    const places = placesOf([...intake.slice(0, 2), alone])
    expect(placeHints(places, alone, '')).toEqual([CANTEEN, HOME])
  })

  it('набранное отбирает — часть названия, регистр и «ё» не в счёт; не больше предела', () => {
    const places = placesOf([...intake, eaten(coffee.id, { place: 'Чёрный кот' })])
    expect(placeHints(places, own, ' У  ДОМА')).toEqual([HOME])
    expect(placeHints(places, own, 'черн')).toEqual(['Чёрный кот'])
    expect(placeHints(places, own, 'нет такого')).toEqual([])
    const many = placesOf(Array.from({ length: PLACE_HINTS + 3 }, (_, index) => eaten(coffee.id, { place: `Место ${index}` })))
    expect(placeHints(many, own, '')).toHaveLength(PLACE_HINTS)
    expect(PLACE_HINTS).toBe(6)
  })
})

describe('блюда места — Р-70', () => {
  it('средняя — только по записям своего места; общая средняя блюда — по всем', () => {
    const intake = [
      eaten(coffee.id, { rating: 5, place: HOME }),
      eaten(coffee.id, { rating: 4, place: 'кофейня у  дома' }),
      eaten(coffee.id, { place: HOME }),
      eaten(coffee.id, { rating: 1, place: CANTEEN }),
      eaten(coffee.id, { rating: 2 }),
    ]
    const [home, canteen] = placesOf(intake) as [Place, Place]
    const [there] = placeDishes(home, dishes)
    expect(there).toEqual({ dishId: coffee.id, name: 'Кофе', records: 3, rating: { average: 4.5, rated: 2, records: 3 } })
    expect(there && placeDishText(there)).toBe('★ 4,5 — по 2 записям из 3')
    expect(placeDishes(canteen, dishes)[0]?.rating).toEqual({ average: 1, rated: 1, records: 1 })
    expect(dishRatings(intake, dishes).get(coffee.id)).toEqual({ average: 3, rated: 4, records: 5 })
  })

  it('пороги: ровно 4 — «брать», ровно 2 — «не брать», между ними и без оценок — пусто', () => {
    const verdict = (ratings: readonly number[]) => placeVerdict(rated(ratings) ?? {})
    expect(verdict([4])).toBe('брать')
    expect(verdict([5, 5])).toBe('брать')
    expect(verdict([2])).toBe('не брать')
    expect(verdict([1])).toBe('не брать')
    expect(verdict([3])).toBe('')
    // 3,9 и 2,1 — по свою сторону порогов.
    expect(verdict([...Array.from({ length: 9 }, () => 4), 3])).toBe('')
    expect(verdict([...Array.from({ length: 9 }, () => 2), 3])).toBe('')
    expect(placeVerdict({})).toBe('')
  })

  it('сравнивается округлённое, как на экране: 3,95 — это «4,0» и «брать», 2,04 — «2,0» и «не брать»', () => {
    const high = rated([...Array.from({ length: 19 }, () => 4), 3])
    expect(high && placeDishText(high)).toBe('★ 4,0 — по 20 записям из 20')
    expect(high && placeVerdict(high)).toBe('брать')
    const low = rated([...Array.from({ length: 24 }, () => 2), 3])
    expect(low && placeDishText(low)).toBe('★ 2,0 — по 25 записям из 25')
    expect(low && placeVerdict(low)).toBe('не брать')
  })

  it('порядок: средняя, число оценок, название; без оценок — внизу', () => {
    const soup: Dish = { id: 'dish:суп', updatedAt: at, name: 'Суп' }
    const tea: Dish = { id: 'dish:чай', updatedAt: at, name: 'Чай' }
    const place = only([
      eaten(borsch.id, { place: HOME }),
      eaten(borsch.id, { place: HOME }),
      eaten(tea.id, { place: HOME, rating: 1 }),
      eaten(soup.id, { place: HOME, rating: 4 }),
      eaten(coffee.id, { place: HOME, rating: 4 }),
      eaten(pie.id, { place: HOME, rating: 4 }),
      eaten(pie.id, { place: HOME, rating: 4 }),
    ])
    const found = placeDishes(place, [...dishes, soup, tea])
    expect(found.map((dish) => dish.name)).toEqual(['Пирог', 'Кофе', 'Суп', 'Чай', 'Борщ'])
    expect(found.map(placeDishText).at(-1)).toBe('без оценки · 2 записи')
  })

  it('слитое блюдо — под оставшимся; архивное — как есть; удалённое — «Блюдо удалено»', () => {
    const tomb: Dish = { id: 'dish:кофе-2', updatedAt: at, name: 'кофе', deleted: true, movedTo: coffee.id }
    const gone: Dish = { id: 'dish:суши', updatedAt: at, name: 'Суши', deleted: true }
    const place = only([
      eaten(coffee.id, { place: HOME, rating: 5 }),
      eaten(tomb.id, { place: HOME, rating: 4 }),
      eaten(pie.id, { place: HOME, rating: 3 }),
      eaten(gone.id, { place: HOME, rating: 2 }),
      eaten('dish:нет', { place: HOME }),
    ])
    const found = placeDishes(place, [coffee, tomb, gone, { ...pie, archived: true }])
    expect(found.map((dish) => [dish.name, placeDishText(dish)])).toEqual([
      ['Кофе', '★ 4,5 — по 2 записям из 2'],
      ['Пирог', '★ 3,0 — по 1 записи из 1'],
      ['Блюдо удалено', '★ 2,0 — по 1 записи из 1'],
      ['Блюдо удалено', 'без оценки · 1 запись'],
    ])
  })
})

describe('запись с места — Р-84', () => {
  const make = () => ({ id: 'new', updatedAt: at, date: '2026-03-02', meal: 'breakfast' as const })
  const fresh = { record: { ...make(), dishId: coffee.id, place: HOME }, added: true }

  it('блюда в приёме нет — новая запись с местом, лишние пробелы убраны', () => {
    expect(tapDishAt([eaten(pie.id, { place: HOME })], coffee.id, ` ${HOME.replace(' ', '  ')} `, make)).toEqual(fresh)
  })

  it('то же блюдо в том же месте — порция; регистр, «ё» и пробелы не в счёт; оценка на месте', () => {
    const there = eaten(coffee.id, { place: 'Ёлка у дома', rating: 4 })
    expect(tapDishAt([there], coffee.id, 'ЕЛКА  у дома', make)).toEqual({ record: { ...there, portions: 2 }, added: false })
  })

  it('то же блюдо без места — новая запись, прежняя не трогается', () => {
    expect(tapDishAt([eaten(coffee.id), eaten(coffee.id, { place: odd(7) })], coffee.id, HOME, make)).toEqual(fresh)
  })

  it('то же блюдо в другом месте — новая запись; своя среди чужих находится', () => {
    const canteen = eaten(coffee.id, { place: CANTEEN })
    expect(tapDishAt([canteen], coffee.id, HOME, make)).toEqual(fresh)
    const there = eaten(coffee.id, { place: HOME, portions: 2 })
    expect(tapDishAt([canteen, there], coffee.id, HOME, make)).toEqual({ record: { ...there, portions: 3 }, added: false })
  })

  it('запись этого места в граммах порцией не прибавляется; граммы дома — не помеха', () => {
    const weighed = eaten(coffee.id, { place: HOME, grams: 200 })
    expect(tapDishAt([weighed], coffee.id, HOME, make)).toEqual({ blocked: weighed })
    expect(tapDishAt([eaten(coffee.id, { grams: 200 })], coffee.id, HOME, make)).toEqual(fresh)
  })

  it('кнопки: лучшие первыми, архивного и удалённого нет; места ещё нет — пусто', () => {
    const tea: Dish = { id: 'dish:чай', updatedAt: at, name: 'Чай', archived: true }
    const gone: Dish = { id: 'dish:суши', updatedAt: at, name: 'Суши', deleted: true }
    const place = only([
      eaten(borsch.id, { place: HOME }),
      eaten(coffee.id, { place: HOME, rating: 3 }),
      eaten(tea.id, { place: HOME, rating: 5 }),
      eaten(gone.id, { place: HOME, rating: 5 }),
      eaten(pie.id, { place: HOME, rating: 5 }),
    ])
    expect(placeButtons(place, [...dishes, tea, gone]).map((dish) => dish.name)).toEqual(['Пирог', 'Кофе', 'Борщ'])
    expect(placeButtons(undefined, dishes)).toEqual([])
  })

  it('кнопки не прыгают: порядок — с открытия экрана, записанное впервые — в конце, по очереди', () => {
    const before = [eaten(coffee.id, { place: HOME, rating: 3 })]
    const shown = placeButtons(only(before), dishes).map((dish) => dish.id)
    const after = only([...before, eaten(pie.id, { place: HOME }), eaten(borsch.id, { place: HOME, rating: 5 })])
    expect(placeButtons(after, dishes, shown).map((dish) => dish.name)).toEqual(['Кофе', 'Пирог', 'Борщ'])
    expect(placeButtons(after, dishes).map((dish) => dish.name)).toEqual(['Борщ', 'Кофе', 'Пирог'])
  })
})

describe('копии записей место не переносят — Р-70', () => {
  it('«Как вчера», шаблон и «Как обычно?»; прибавка порции тапом место сохраняет', () => {
    const there = eaten(coffee.id, { place: HOME, portions: 2, date: '2026-03-01' })
    expect(repeatItems([there], [])).toEqual([{ dishId: coffee.id, portions: 2 }])
    expect(itemsFromRecords([there], true)).toEqual([{ meal: 'breakfast', dishId: coffee.id, portions: 2 }])
    expect(usualDishes([there], 'breakfast', '2026-03-02')?.items).toEqual([{ dishId: coffee.id, portions: 2 }])
    const make = () => ({ id: 'new', updatedAt: at, date: '2026-03-01', meal: 'breakfast' as const })
    expect(tapDish([there], coffee.id, make)).toEqual({ record: { ...there, portions: 3 }, added: false })
  })
})
