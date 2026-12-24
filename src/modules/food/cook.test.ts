import { describe, expect, it } from 'vitest'
import type { CookPick, Dish, Ingredient, Intake, SharedRecord } from '../../app/model.ts'
import { addDays, type DateStr } from '../../shared/core/dates.ts'
import { ulid } from '../../shared/core/id.ts'
import {
  COOK_GAP_DAYS,
  COOK_KEEP_DAYS,
  COOK_MIN_DAYS,
  cookDishText,
  cookIdeas,
  createCook,
  dropCook,
  hiddenText,
  pickCook,
  stepCook,
  weekDishes,
  type CookDish,
} from './cook.ts'
import { createKcalNorm, kcalNormOn } from './kcalNorm.ts'
import { MAIN_MEALS, readMainMeals } from './skips.ts'

const TODAY: DateStr = '2026-12-01'
const ago = (days: number) => addDays(TODAY, -days)

/** Время по часам устройства — как у записи, сделанной тогда. */
const at = (day: DateStr, time = '12:00') => new Date(`${day}T${time}:00`).toISOString()

const TWO: Ingredient[] = [{ product: 'Рис' }, { product: 'Курица' }]

const dish = (name: string, fields: Partial<Dish> = {}): Dish => ({
  id: `dish:${name}`,
  updatedAt: at(ago(300)),
  name,
  ingredients: TWO,
  ...fields,
})

const eaten = (name: string, day: DateStr, fields: Partial<Intake> = {}, time = '12:00'): Intake => ({
  id: ulid(Date.parse(at(day, time))),
  updatedAt: at(day, time),
  date: day,
  meal: 'lunch',
  dishId: `dish:${name}`,
  ...fields,
})

const CHAI = dish('чай', { ingredients: [] })

/** Чай каждый день от `from` дней назад до `to`: дни учёта, на которых ничего другого нет. */
const everyDay = (from: number, to = 0) =>
  Array.from({ length: from - to + 1 }, (_, index) => eaten('чай', ago(from - index)))

const on = (name: string, days: readonly number[], fields: Partial<Intake> = {}) =>
  days.map((each) => eaten(name, ago(each), fields))

const mapOf = (dishes: readonly Dish[]) => new Map(dishes.map((each) => [each.id, each]))

const names = (intake: readonly Intake[], dishes: readonly Dish[], today = TODAY) =>
  cookIdeas(intake, [CHAI, ...dishes], today).ideas.map((each) => each.dish.name)

describe('кого предлагать', () => {
  it('с последнего раза — ровно порог дней учёта: предлагается; на день меньше — нет', () => {
    const last = COOK_GAP_DAYS
    expect(names([...everyDay(60), ...on('плов', [last, 20, 30])], [dish('плов')])).toEqual(['плов'])
    expect(names([...everyDay(60), ...on('плов', [last - 1, 20, 30])], [dish('плов')])).toEqual([])
  })

  it('ели меньше чем в трёх разных днях — нет: два раза в один день — один день', () => {
    const days = [20, 30, 40].slice(0, COOK_MIN_DAYS - 1)
    const twice = [...on('плов', days), eaten('плов', ago(20), { meal: 'dinner' })]
    expect(names([...everyDay(60), ...twice], [dish('плов')])).toEqual([])
    expect(names([...everyDay(60), ...twice, ...on('плов', [50])], [dish('плов')])).toEqual(['плов'])
  })

  it('перерыв в месяц не делает давним всё подряд: список тот же, что до него', () => {
    const dishes = [CHAI, dish('плов'), dish('борщ')]
    const intake = [...everyDay(90, 30), ...on('плов', [45, 55, 65]), ...on('борщ', [32, 39, 46])]
    const before = cookIdeas(intake, dishes, ago(30))
    const after = cookIdeas(intake, dishes, TODAY)
    expect(before.ideas.map((each) => each.dish.name)).toEqual(['плов'])
    expect(after).toEqual(before)
  })

  it('дни только с отметками «Не было» и удалённые записи — не дни учёта', () => {
    const removed = everyDay(9).map((record) => ({ ...record, deleted: true }))
    expect(names([...everyDay(60, 10), ...removed, ...on('плов', [12, 20, 30])], [dish('плов')])).toEqual([])
  })

  it('слитое блюдо — одной строкой, под живым: дни складываются — Р-12', () => {
    const dishes = [CHAI, dish('плов'), dish('плов с курицей', { deleted: true, movedTo: 'dish:плов' })]
    const { ideas } = cookIdeas(
      [...everyDay(60), ...on('плов', [30, 40]), ...on('плов с курицей', [20])],
      dishes,
      TODAY,
    )
    expect(ideas.map((each) => [each.dish.name, each.days, each.last])).toEqual([['плов', 3, ago(20)]])
  })

  it('архив, «не готовится дома», один продукт — не идеи; один продукт с рецептом — идея', () => {
    const days = [20, 30, 40]
    const dishes = [
      dish('архивное', { archived: true }),
      dish('пицца', { ingredients: [] }),
      // Сказано «не готовится дома» — рецепт этого не отменяет.
      dish('роллы', { ingredients: [], recipe: 'Свернуть' }),
      dish('яблоко', { ingredients: [{ product: 'Яблоки' }] }),
      dish('омлет', { ingredients: [{ product: 'Яйца' }], recipe: 'Взбить и пожарить' }),
    ]
    const intake = dishes.flatMap((each) => on(each.name, days))
    expect(names([...everyDay(60), ...intake], dishes)).toEqual(['омлет'])
  })

  it('без состава и рецепта — не видны, но сосчитаны; с одним рецептом — видны', () => {
    const { ingredients: _, ...bare } = dish('котлета')
    const { ingredients: __, ...soup } = dish('щи', { recipe: 'Сварить' })
    const cook = cookIdeas(
      [...everyDay(60), ...on('котлета', [20, 30, 40]), ...on('щи', [20, 30, 40])],
      [CHAI, bare, soup, { ...bare, id: 'dish:старое', name: 'старое', archived: true }],
      TODAY,
    )
    expect(cook.ideas.map((each) => each.dish.name)).toEqual(['щи'])
    expect(cook.hidden).toBe(1)
  })

  it('средняя до «не брать» — не предлагается, чуть выше — предлагается', () => {
    const rated = (rating: number) => on('плов', [20, 30], { rating })
    const more = on('плов', [40], { rating: 3 })
    expect(names([...everyDay(60), ...rated(2), ...on('плов', [40])], [dish('плов')])).toEqual([])
    expect(names([...everyDay(60), ...rated(2), ...more], [dish('плов')])).toEqual(['плов'])
  })

  it('рецепт есть, а не ели ни разу — отдельно; истории нет — только они', () => {
    const lasagna = dish('лазанья', { recipe: 'Слоями' })
    const dishes = [CHAI, dish('плов'), lasagna]
    const cook = cookIdeas([...everyDay(60), ...on('плов', [20, 30, 40])], dishes, TODAY)
    expect(cook.never.map((each) => each.dish.name)).toEqual(['лазанья'])
    expect(cook.ideas.map((each) => each.dish.name)).toEqual(['плов'])
    expect(cookIdeas([], dishes, TODAY)).toMatchObject({ history: false, ideas: [], never: [{ dish: lasagna, portions: 1 }] })
  })
})

describe('порядок', () => {
  it('сначала со средней от «брать», дальше — кто сильнее выбился из своей частоты', () => {
    const intake = [
      ...everyDay(100),
      // Раз в 20 дней, нет 20 — ровно в своём ритме.
      ...on('редкое', [20, 40, 60]),
      // Раз в 4 дня, нет 12 — втрое дольше обычного.
      ...on('частое', [12, 16, 20]),
      // Тоже в ритме, но любимое.
      ...on('любимое', [30, 60, 90], { rating: 4 }),
    ]
    expect(names(intake, [dish('редкое'), dish('частое'), dish('любимое')])).toEqual(['любимое', 'частое', 'редкое'])
  })

  it('частота — в днях учёта, а не по календарю', () => {
    // Полтора месяца перерыва: по календарю «плов» пропал давно, а «борщ» и был редким.
    // По дням учёта борщ — раз в 2 дня и нет 15, плов — раз в 4,5 и нет 16.
    const intake = [...everyDay(15), ...everyDay(75, 66), ...on('борщ', [15, 67, 69, 71]), ...on('плов', [66, 70, 75])]
    const { ideas } = cookIdeas(intake, [CHAI, dish('борщ'), dish('плов')], TODAY)
    expect(ideas.map((each) => each.dish.name)).toEqual(['борщ', 'плов'])
  })

  it('поровну — по названию', () => {
    const intake = [...everyDay(60), ...on('щи', [20, 30, 40]), ...on('борщ', [20, 30, 40])]
    expect(names(intake, [dish('щи'), dish('борщ')])).toEqual(['борщ', 'щи'])
  })
})

describe('порции по умолчанию', () => {
  const portionsOf = (intake: Intake[], fields: Partial<Dish> = {}) =>
    cookIdeas(intake, [dish('плов', fields)], TODAY).all[0]?.portions

  it('в среднем за неделю, в которой ели, — вверх до целого, не меньше одной', () => {
    // 2026-11-16 и 2026-11-23 — понедельники двух недель: 3 порции и 2 — в среднем 2,5.
    const intake = [
      eaten('плов', '2026-11-16', { portions: 2 }),
      eaten('плов', '2026-11-18'),
      eaten('плов', '2026-11-23', { portions: 2 }),
    ]
    expect(portionsOf(intake)).toBe(3)
    expect(portionsOf([eaten('плов', '2026-11-16', { portions: 0.5 })])).toBe(1)
    expect(portionsOf([])).toBe(1)
  })

  it('граммы — долей порции блюда', () => {
    expect(portionsOf([eaten('плов', '2026-11-16', { grams: 600 })], { portionGrams: 300 })).toBe(2)
  })
})

describe('«На эту неделю»', () => {
  const PLOV = dish('плов')
  const dishes = mapOf([PLOV, dish('борщ')])
  const picked = createCook(PLOV.id, 2, at(TODAY))
  const week = (records: SharedRecord[], intake: Intake[] = [], today = TODAY) =>
    weekDishes(records, intake, dishes, today).map((each) => [each.dish.name, each.portions])

  it('записали в еду после выбора — ушло; съеденное до выбора и вписанное задним числом — нет', () => {
    expect(week([picked])).toEqual([['плов', 2]])
    expect(week([picked], [eaten('плов', TODAY, {}, '09:00')])).toEqual([['плов', 2]])
    expect(week([picked], [eaten('плов', ago(1), {}, '09:00')])).toEqual([['плов', 2]])
    // Вписали после выбора, но за вчера: ели до выбора.
    expect(week([picked], [{ ...eaten('плов', TODAY, {}, '15:00'), date: ago(1) }])).toEqual([['плов', 2]])
    expect(week([picked], [eaten('плов', TODAY, {}, '15:00')])).toEqual([])
    expect(week([picked], [eaten('плов', addDays(TODAY, 2))], addDays(TODAY, 2))).toEqual([])
    // Запись удалили — блюдо снова в списке; другое блюдо ни при чём.
    expect(week([picked], [eaten('плов', TODAY, { deleted: true }, '15:00')])).toEqual([['плов', 2]])
    expect(week([picked], [eaten('борщ', TODAY, {}, '15:00')])).toEqual([['плов', 2]])
  })

  it('правка утренней записи блюдо не убирает: важно, когда она заведена', () => {
    const morning = { ...eaten('плов', TODAY, {}, '09:00'), updatedAt: at(TODAY, '18:00') }
    expect(week([picked], [morning])).toEqual([['плов', 2]])
  })

  it('само уходит по сроку: накануне ещё есть, в срок — нет', () => {
    expect(week([picked], [], addDays(TODAY, COOK_KEEP_DAYS - 1))).toEqual([['плов', 2]])
    expect(week([picked], [], addDays(TODAY, COOK_KEEP_DAYS))).toEqual([])
  })

  it('два устройства выбрали одно блюдо — одна запись; разные блюда — разные', () => {
    const phone = pickCook([], dishes, PLOV.id, 2, at(TODAY, '10:00'))
    const laptop = pickCook([], dishes, PLOV.id, 3, at(TODAY, '11:00'))
    expect(phone.map((each) => each.id)).toEqual(['cook:dish:плов'])
    expect(laptop.map((each) => each.id)).toEqual(phone.map((each) => each.id))
    expect(pickCook([], dishes, 'dish:борщ', 1, at(TODAY))[0]?.id).toBe('cook:dish:борщ')
  })

  it('«Убрать» — надгробие; выбрали снова — та же запись живая, срок заново', () => {
    const [gone] = dropCook([picked], dishes, PLOV.id)
    expect(gone).toEqual({ ...picked, deleted: true })
    expect(week([gone as CookPick])).toEqual([])
    const [again] = pickCook([gone as CookPick], dishes, PLOV.id, 1, at(TODAY, '18:00'))
    expect(again).toEqual({ id: picked.id, updatedAt: at(TODAY, '18:00'), dishId: PLOV.id, since: at(TODAY, '18:00'), portions: 1 })
  })

  it('порции шагом в половину, не меньше половины; день выбора прежний', () => {
    expect(stepCook([picked], dishes, PLOV.id, 1)).toEqual([{ ...picked, portions: 2.5 }])
    expect(stepCook([{ ...picked, portions: 0.5 }], dishes, PLOV.id, -1)).toEqual([{ ...picked, portions: 0.5 }])
    expect(stepCook([], dishes, PLOV.id, 1)).toEqual([])
  })

  it('выбранные блюда слили в одно — одна строка; правка оставляет одну запись, «Убрать» — ни одной', () => {
    const merged = mapOf([PLOV, dish('рис с курицей', { deleted: true, movedTo: PLOV.id })])
    const late = createCook('dish:рис с курицей', 4, at(TODAY, '18:00'))
    const both = [picked, late]
    expect(weekDishes(both, [], merged, TODAY).map((each) => [each.dish.name, each.portions])).toEqual([['плов', 4]])
    expect(stepCook(both, merged, PLOV.id, 1)).toEqual([
      { ...late, id: picked.id, dishId: PLOV.id, portions: 4.5 },
      { ...late, deleted: true },
    ])
    expect(dropCook(both, merged, PLOV.id).every((each) => each.deleted)).toBe(true)
    expect(dropCook(both, merged, PLOV.id)).toHaveLength(2)
    // Записали под прежним названием — тоже ушло.
    expect(weekDishes(both, [eaten('рис с курицей', TODAY, {}, '19:00')], merged, TODAY)).toEqual([])
  })

  it('кривая запись и запись об удалённом блюде — как будто их нет', () => {
    const broken = (fields: object) => ({ ...picked, ...fields }) as CookPick
    const records = [
      broken({ portions: 0 }),
      broken({ portions: '2' }),
      broken({ since: 'вчера' }),
      broken({ since: undefined }),
      broken({ id: 'cook:другое' }),
      createCook('dish:нет такого', 1, at(TODAY)),
    ]
    for (const record of records) expect(week([record])).toEqual([])
  })

  it('основные приёмы и норма калорий рядом друг друга не путают', () => {
    const norm = createKcalNorm({ min: 1800 }, ago(3), at(ago(3)))
    const records = [picked, norm]
    expect(kcalNormOn(records, TODAY)).toEqual({ min: 1800 })
    expect(readMainMeals(records)).toEqual(MAIN_MEALS)
    expect(week(records)).toEqual([['плов', 2]])
  })
})

describe('тексты', () => {
  const plov = { dish: dish('плов'), days: 18, last: '2026-11-14', portions: 1 }

  it('строка блюда: последний раз, в скольких днях, оценка; год — только другой', () => {
    const rating = { average: 4.5, rated: 6, records: 18 }
    // Пробелы внутри даты и оценки неразрывные: на узком экране «★» не остаётся без числа.
    const text = (each: CookDish) => cookDishText(each, TODAY).replace(/ /g, ' ')
    expect(text({ ...plov, rating })).toBe('последний раз 14 ноября · в 18 днях · ★ 4,5 (6)')
    expect(cookDishText({ ...plov, rating }, TODAY)).toContain('★ 4,5 (6)')
    expect(text({ ...plov, days: 21, last: '2025-11-14' })).toBe('последний раз 14 ноября 2025 · в 21 дне')
    expect(text({ dish: plov.dish, days: 0, portions: 1 })).toBe('ещё не ели')
  })

  it('спрятанные блюда названы числом', () => {
    expect(hiddenText(12)).toBe('12 блюд без состава и рецепта здесь не видны')
    expect(hiddenText(1)).toBe('1 блюдо без состава и рецепта здесь не видно')
  })
})
