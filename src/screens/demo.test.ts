import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  monthOf,
  monthPeriod,
  periodDays,
  weekPeriod,
  weeksEndingIn,
  type DateStr,
} from '../shared/core/dates.ts'
import { checkDemo } from '../shared/core/demo.ts'
import { onThisDay } from '../shared/core/feed.ts'
import { config } from '../app/config.ts'
import { planSize, reconcilePlan } from '../modules/food/catalog.ts'
import { cookIdeas, weekDishes } from '../modules/food/cook.ts'
import { sumKcal } from '../modules/food/kcal.ts'
import { kcalNormOn, kcalOutcome } from '../modules/food/kcalNorm.ts'
import { memories } from '../modules/food/memories.ts'
import { nameId } from '../modules/food/names.ts'
import { checkWeek, indexDays, NORM_MIN_WEEKS, normHistory } from '../modules/food/norms.ts'
import { placeDishes, placesOf, placeVerdict, SKIP, TAKE } from '../modules/food/places.ts'
import { pickedShopping, SHOPPING_MIN_DAYS, shoppingList } from '../modules/food/shopping.ts'
import { activeSkips, liftedSkips, MAIN_MEALS, skippedKeys } from '../modules/food/skips.ts'
import { missedMeals } from '../modules/food/usual.ts'
import { DEMO_DAYS, demo } from './demo.ts'

/**
 * Демо-данные (Я-44, Я-45 «FamilyCore»): каждое хранилище не пусто,
 * ссылки — на записи того же демо, слиянию и снятию отметок делать нечего,
 * неделя показывает норму, которая не уложилась, а история норм и «Месяц»
 * набраны (Р-62). Дни — вся неделя с понедельника по воскресенье и первое
 * число: неделя и месяц режутся по-разному.
 */

const DAYS: readonly DateStr[] = [
  '2026-10-12',
  '2026-10-13',
  '2026-10-14',
  '2026-10-15',
  '2026-10-16',
  '2026-10-17',
  '2026-10-18',
  '2026-03-01',
]

it('числа в прошлом месяце нет — лишней записи в демо тоже нет — Р-87', () => {
  expect(demo('2026-03-31').intake.filter((each) => each.date < '2026-03-01').every((each) => each.place === undefined)).toBe(true)
})

describe.each(DAYS)('демо от %s', (day) => {
  const data = demo(day)

  it('сторож ядра доволен: все хранилища, поля Base, id без повторов', () => {
    expect(checkDemo(config, day)).toEqual([])
  })

  it('ссылки — на категории и блюда того же демо', () => {
    const categories = new Set(data.categories.map((each) => each.id))
    const dishes = new Set(data.dishes.map((each) => each.id))
    for (const dish of data.dishes) if (dish.categoryId) expect(categories).toContain(dish.categoryId)
    for (const record of data.intake) expect(dishes).toContain(record.dishId)
    for (const template of data.templates) for (const item of template.items) expect(dishes).toContain(item.dishId)
    for (const norm of data.norms) for (const id of norm.categoryIds) expect(categories).toContain(id)
  })

  it('id справочника — из названия (Р-12), одноимённых нет: слиянию делать нечего', () => {
    for (const each of data.categories) expect(each.id).toBe(nameId('cat', each.name))
    for (const each of data.dishes) expect(each.id).toBe(nameId('dish', each.name))
    expect(planSize(reconcilePlan(data))).toBe(0)
  })

  it('еда — пять недель до дня входа, сегодня и вчера с записями', () => {
    const dates = new Set(data.intake.map((each) => each.date))
    expect(dates.size).toBe(DEMO_DAYS)
    expect(dates).toContain(day)
    expect(dates).toContain(addDays(day, -1))
    expect([...dates].every((each) => each >= addDays(day, -(DEMO_DAYS - 1)) && each <= day)).toBe(true)
  })

  it('«Не было» — у основных приёмов без еды: еда их не снимает (Р-59)', () => {
    expect(data.skips.every((each) => MAIN_MEALS.includes(each.meal))).toBe(true)
    expect(liftedSkips(data.skips, data.intake)).toEqual([])
    expect(activeSkips(data.skips, data.intake)).toHaveLength(data.skips.length)
  })

  it('в прошлой неделе «Сладкое» не уложилось', () => {
    const sweet = data.norms.find((each) => each.name === 'Сладкое')
    expect(sweet).toBeDefined()
    if (!sweet) return
    const index = indexDays(data.intake, new Map(data.dishes.map((each) => [each.id, each])))
    const check = checkWeek(sweet, index, addDays(day, -7), day)
    expect(check.week).toEqual(weekPeriod(addDays(day, -7)))
    expect(check.verdict).toBe('failed')
  })

  it('норма калорий есть с первого дня; среди прошлых дней — «✓» и «не ясно» — Р-78', () => {
    const dishes = new Map(data.dishes.map((each) => [each.id, each]))
    const skipped = skippedKeys(data.skips, data.intake)
    const outcomes = Array.from({ length: DEMO_DAYS }, (_, ago) => {
      const date = addDays(day, -ago)
      const rules = kcalNormOn(data.meals, date)
      if (!rules) return 'нет нормы'
      const records = data.intake.filter((each) => each.date === date)
      return kcalOutcome(rules, {
        sum: sumKcal(records, dishes),
        missed: missedMeals(records, date, MAIN_MEALS, skipped),
        past: ago > 0,
      })
    })
    expect(outcomes[0]).toBe('open')
    // Последняя неделя: оба вида видны, не листая далеко.
    expect(outcomes.slice(1, 9)).toEqual(expect.arrayContaining(['met', 'open']))
    expect(outcomes).not.toContain('нет нормы')
  })

  it('у каждой нормы есть история, и в ней недели разные', () => {
    const index = indexDays(data.intake, new Map(data.dishes.map((each) => [each.id, each])))
    const verdicts = new Set<string>()
    for (const norm of data.norms) {
      const history = normHistory(norm, index, day, day)
      expect(history.enough).toBe(true)
      expect(history.weeks.length).toBeGreaterThan(NORM_MIN_WEEKS)
      for (const week of history.weeks) verdicts.add(`${norm.name}:${week.verdict}`)
    }
    expect(verdicts).toContain('Сладкое:met')
    expect(verdicts).toContain('Сладкое:failed')
    expect(verdicts).toContain('Рыба:met')
    expect(verdicts).toContain('Рыба:failed')
  })

  it('«Покупки»: список, «не готовятся дома» и «без состава» — Р-67', () => {
    const list = shoppingList(data.intake, new Map(data.dishes.map((each) => [each.id, each])), day)
    expect(list.logged).toBe(list.windowDays)
    expect(list.logged).toBeGreaterThanOrEqual(SHOPPING_MIN_DAYS)
    expect(list.groups.length).toBeGreaterThan(1)
    expect(list.notAtHome).toBe(1)
    expect(list.missing.length).toBeGreaterThan(0)
  })

  it('«Что приготовить»: давнее блюдо, блюдо с рецептом, которого не ели, и одно на эту неделю — Р-81', () => {
    const cook = cookIdeas(data.intake, data.dishes, day)
    expect(cook.ideas.map((each) => each.dish.name)).toEqual(['Плов'])
    expect(cook.never.map((each) => each.dish.name)).toEqual(['Лазанья'])
    expect(cook.hidden).toBeGreaterThan(0)
    const week = weekDishes(data.meals, data.intake, new Map(data.dishes.map((each) => [each.id, each])), day)
    expect(week.map((each) => [each.dish.name, each.portions])).toEqual([['Куриный суп', 4]])
    // Состав у него есть: «Покупки» в демо открываются на «На выбранное» с продуктами — Р-82.
    const list = pickedShopping(week)
    expect(list.leftOut).toEqual([])
    expect(list.groups.length).toBeGreaterThan(1)
  })

  it('«Кафе»: два места, видны «брать», «не брать» и блюдо без оценки — Р-70', () => {
    const places = placesOf(data.intake)
    expect(places).toHaveLength(2)
    for (const place of places) {
      const dishes = placeDishes(place, data.dishes)
      const verdicts = dishes.map(placeVerdict)
      expect(verdicts).toContain(TAKE)
      expect(verdicts).toContain(SKIP)
      expect(dishes.some((dish) => dish.rating === undefined)).toBe(true)
    }
    expect(data.intake.some((record) => record.note === 'в кафе')).toBe(false)
  })

  it('«В этот день»: месяц назад — кофейня с кофе на пять звёзд — Р-87', () => {
    const found = onThisDay(memories(data, day), day)
    expect(found.map((each) => [each.label, each.shown.map((item) => [item.title, item.detail])])).toEqual([
      ['Месяц назад', [['Кофейня у парка', 'Кофе с молоком ★5']]],
    ])
  })

  it('«Месяц» дня входа или прошлый — с несколькими полными неделями', () => {
    const dates = new Set(data.intake.map((each) => each.date))
    const full = (month: string) =>
      weeksEndingIn(monthPeriod(month)).filter((week) => week.to < day && periodDays(week).every((each) => dates.has(each)))
        .length
    const month = monthOf(day)
    expect(Math.max(full(month), full(addMonths(month, -1)))).toBeGreaterThanOrEqual(2)
  })
})
