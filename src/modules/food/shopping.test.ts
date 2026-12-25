import { describe, expect, it } from 'vitest'
import type { Dish, Ingredient, Intake, Unit } from '../../app/model.ts'
import { createCook, weekDishes, type WeekDish } from './cook.ts'
import {
  arrangeLines,
  assumedText,
  basisText,
  BIG_FROM,
  editBought,
  editKeys,
  EMPTY_TEXT,
  fewText,
  groupTitle,
  groupTotal,
  leftOutText,
  lineAmount,
  lineKey,
  lineQuantity,
  missingDishText,
  missingText,
  notAtHomeText,
  pastTripText,
  periodChip,
  periodTitle,
  PICKED_DAYS,
  pickedDishText,
  pickedShopping,
  pickedTitle,
  productKey,
  quantityText,
  readDay,
  readKeys,
  sameTrip,
  SHOPPING_MIN_DAYS,
  SHOPPING_PERIODS,
  shoppingList,
  shoppingText,
  shoppingWindow,
  usualTitle,
  type PickedShopping,
  type Shopping,
  type ShoppingGroup,
  type ShoppingLine,
} from './shopping.ts'

/** Пятница 18.12.2026: текущая неделя — с 14.12, при записях подряд окно — 16.11…13.12. */
const TODAY = '2026-12-18'

const AT = '2026-11-01T10:00:00.000Z'

function dish(name: string, ingredients?: Ingredient[], extra: Partial<Dish> = {}): Dish {
  return { id: `dish:${name.toLowerCase()}`, updatedAt: AT, name, ...(ingredients ? { ingredients } : {}), ...extra }
}

let seq = 0
function eat(date: string, dishId: string, extra: Partial<Intake> = {}): Intake {
  seq += 1
  return { id: `r${seq}`, updatedAt: AT, date, meal: 'lunch', dishId, ...extra }
}

const mapOf = (list: Dish[]) => new Map(list.map((each) => [each.id, each]))

/** Строки списка «продукт количество» на период — плоско, по порядку отделов. */
function flat(shopping: Shopping, days: number): string[] {
  return shoppingText(shopping.groups, days, new Set()).split('\n').filter((row) => row.startsWith('— '))
}

/** Дни подряд с `from`. */
function daysFrom(from: string, count: number): string[] {
  const list: string[] = []
  const date = new Date(`${from}T12:00:00`)
  for (let i = 0; i < count; i++) {
    list.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`)
    date.setDate(date.getDate() + 1)
  }
  return list
}

const BUCKWHEAT = dish('Гречка', [{ product: 'Гречка', amount: 80, unit: 'g', aisle: 'grocery' }])

/** Гречка каждый день: `count` дней подряд с `from`. */
const buckwheat = (from: string, count: number) => daysFrom(from, count).map((date) => eat(date, BUCKWHEAT.id))

describe('окно — последние полные недели с записями (Р-71)', () => {
  it('записи подряд — четыре недели пн–вс, кончая воскресеньем перед текущей', () => {
    const intake = buckwheat('2026-10-26', 54) // по 18.12 включительно
    expect(shoppingWindow(intake, TODAY)).toEqual({ period: { from: '2026-11-16', to: '2026-12-13' }, days: 28 })
    // Понедельник — уже текущая неделя: она не в счёт.
    expect(shoppingWindow(intake, '2026-12-14')).toEqual({ period: { from: '2026-11-16', to: '2026-12-13' }, days: 28 })
    expect(shoppingWindow(intake, '2026-12-13')).toEqual({ period: { from: '2026-11-09', to: '2026-12-06' }, days: 28 })
  })

  it('после перерыва список тот же, сколько бы он ни длился', () => {
    const soup = dish('Суп', [{ product: 'Картофель', amount: 100, unit: 'g', aisle: 'produce' }])
    const intake = daysFrom('2026-06-01', 28).map((date, at) => eat(date, at % 3 === 0 ? soup.id : BUCKWHEAT.id))
    const dishes = mapOf([BUCKWHEAT, soup])
    const fresh = shoppingList(intake, dishes, '2026-07-01')
    expect(fresh).toMatchObject({ window: { from: '2026-06-01', to: '2026-06-28' }, windowDays: 28, logged: 28 })
    expect(fresh.groups).toHaveLength(2)
    for (const today of ['2026-07-20', '2026-07-27', '2026-09-01']) expect(shoppingList(intake, dishes, today)).toEqual(fresh)
  })

  it('перерыв посередине: три недели, месяц пусто, неделя — в счёте четыре', () => {
    const intake = [...buckwheat('2026-06-01', 21), ...buckwheat('2026-07-20', 7)]
    const list = shoppingList(intake, mapOf([BUCKWHEAT]), '2026-07-29')
    expect(list).toMatchObject({ window: { from: '2026-06-01', to: '2026-07-26' }, windowDays: 28, logged: 28 })
    expect(flat(list, 7)).toEqual(['— Гречка 560 г'])
  })

  it('недель с записями меньше четырёх — по тем, что есть', () => {
    const list = shoppingList(buckwheat('2026-11-30', 14), mapOf([BUCKWHEAT]), TODAY)
    expect(list).toMatchObject({ window: { from: '2026-11-30', to: '2026-12-13' }, windowDays: 14, logged: 14 })
  })

  it('одна запись после перерыва — её неделя в счёте', () => {
    const intake = [...buckwheat('2026-06-01', 28), eat('2026-08-05', BUCKWHEAT.id)]
    const list = shoppingList(intake, mapOf([BUCKWHEAT]), '2026-08-12')
    expect(list).toMatchObject({ window: { from: '2026-06-08', to: '2026-08-09' }, windowDays: 28, logged: 22 })
  })

  it('удалённая запись, кривая дата и текущая неделя недели не дают', () => {
    const extra = [
      eat('2026-11-18', BUCKWHEAT.id, { deleted: true }),
      eat('2026-11-31', BUCKWHEAT.id),
      eat('вчера', BUCKWHEAT.id),
      eat('2026-12-14', BUCKWHEAT.id),
      eat('2026-12-18', BUCKWHEAT.id),
    ]
    expect(shoppingWindow(extra, TODAY)).toBeNull()
    expect(shoppingList(extra, mapOf([BUCKWHEAT]), TODAY)).toMatchObject({ window: null, windowDays: 0, logged: 0, groups: [] })
    const list = shoppingList([...buckwheat('2026-11-02', 7), ...extra], mapOf([BUCKWHEAT]), TODAY)
    expect(list).toMatchObject({ window: { from: '2026-11-02', to: '2026-11-08' }, windowDays: 7, logged: 7 })
  })

  it('стык года', () => {
    const intake = [eat('2026-12-07', BUCKWHEAT.id), eat('2027-01-03', BUCKWHEAT.id), eat('2027-01-04', BUCKWHEAT.id)]
    const list = shoppingList(intake, mapOf([BUCKWHEAT]), '2027-01-06')
    expect(list).toMatchObject({ window: { from: '2026-12-07', to: '2027-01-03' }, windowDays: 14, logged: 2 })
  })

  it('записи раньше четырёх недель с записями не в счёт', () => {
    const intake = [eat('2026-11-15', 'dish:чай'), ...buckwheat('2026-11-16', 28)]
    const list = shoppingList(intake, mapOf([BUCKWHEAT, dish('Чай')]), TODAY)
    expect(list.logged).toBe(28)
    expect(list.missing).toEqual([])
  })
})

describe('расчёт', () => {
  it('сумма делится на дни учёта и умножается на дни периода', () => {
    // 14 дней учёта, гречка в 7 из них: 7 × 80 / 14 = 40 г в день.
    const days = daysFrom('2026-11-16', 14)
    const intake = days.map((date, at) => eat(date, at % 2 === 0 ? BUCKWHEAT.id : 'dish:чай'))
    const list = shoppingList(intake, mapOf([BUCKWHEAT, dish('Чай', [])]), TODAY)
    expect(list.logged).toBe(14)
    expect(flat(list, 7)).toEqual(['— Гречка 280 г'])
    expect(flat(list, 3)).toEqual(['— Гречка 120 г'])
    expect(flat(list, 14)).toEqual(['— Гречка 560 г'])
  })

  it('пропущенные в учёте дни не занижают список', () => {
    // Учёт только в 7 днях из 28, гречка каждый из них — 80 г в день.
    const intake = daysFrom('2026-11-16', 7).map((date) => eat(date, BUCKWHEAT.id))
    const list = shoppingList(intake, mapOf([BUCKWHEAT]), TODAY)
    expect(flat(list, 7)).toEqual(['— Гречка 560 г'])
  })

  it('порции и граммы записи; граммы без веса порции — одна порция', () => {
    const porridge = dish('Овсянка', [{ product: 'Овсяные хлопья', amount: 50, unit: 'g' }], { portionGrams: 250 })
    const soup = dish('Суп', [{ product: 'Картофель', amount: 100, unit: 'g' }])
    const intake = [
      eat('2026-11-16', porridge.id, { portions: 2 }), // 100
      eat('2026-11-17', porridge.id, { grams: 500 }), // 2 порции — 100
      eat('2026-11-18', porridge.id, { portions: 0.5 }), // 25
      eat('2026-11-19', soup.id, { grams: 999 }), // веса порции нет — одна: 100
    ]
    const list = shoppingList(intake, mapOf([porridge, soup]), TODAY)
    // Хлопья: 225 / 4 дня × 4 = 225 → 230; картофель: 100 / 4 × 4 = 100.
    expect(flat(list, 4)).toEqual(['— Картофель 100 г', '— Овсяные хлопья 230 г'])
  })

  it('слитое блюдо — под живым, его составом', () => {
    const live = dish('Борщ', [{ product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' }])
    const merged = dish('борщ ', [{ product: 'Капуста', amount: 1, unit: 'pcs' }], { id: 'dish:борщ-2', deleted: true, movedTo: live.id })
    const intake = [eat('2026-11-16', merged.id), eat('2026-11-16', live.id)]
    const list = shoppingList(intake, mapOf([live, merged]), TODAY)
    expect(flat(list, 1)).toEqual(['— Свёкла 200 г'])
  })

  it('удалённая запись не в счёт и дня учёта не даёт', () => {
    const intake = [eat('2026-11-16', BUCKWHEAT.id), eat('2026-11-17', BUCKWHEAT.id, { deleted: true })]
    const list = shoppingList(intake, mapOf([BUCKWHEAT]), TODAY)
    expect(list.logged).toBe(1)
    expect(flat(list, 1)).toEqual(['— Гречка 80 г'])
  })

  it('«[]» и без состава — в счётчиках, не в списке; день учёта дают', () => {
    const cafe = dish('Пицца', [])
    const burger = dish('Бургер', [])
    const tea = dish('Чай')
    const cake = dish('Торт')
    const intake = [
      eat('2026-11-16', cafe.id),
      eat('2026-11-17', cafe.id),
      eat('2026-11-18', burger.id),
      eat('2026-11-19', tea.id),
      eat('2026-11-20', cake.id),
      eat('2026-11-20', tea.id),
    ]
    const list = shoppingList(intake, mapOf([cafe, burger, tea, cake]), TODAY)
    expect(list.logged).toBe(5)
    expect(list.groups).toEqual([])
    expect(list.notAtHome).toBe(2)
    expect(list.missing).toEqual([
      { id: cake.id, name: 'Торт' },
      { id: tea.id, name: 'Чай' },
    ])
    expect(notAtHomeText(1)).toBe('1 блюдо не готовится дома — не в списке')
    expect(notAtHomeText(4)).toBe('4 блюда не готовятся дома — не в списке')
    expect(missingText(7)).toBe('7 блюд без состава — не в списке')
  })

  it('без состава и в архиве — в списке с признаком; слитое в архивное — тоже (Р-92)', () => {
    const tea = dish('Чай')
    const cake = dish('Торт', undefined, { archived: true })
    const pie = dish('Пирог', undefined, { deleted: true, movedTo: cake.id })
    const back = dish('Кефир', undefined, { archived: false })
    const intake = [eat('2026-11-16', tea.id), eat('2026-11-17', pie.id), eat('2026-11-18', back.id)]
    const { missing } = shoppingList(intake, mapOf([tea, cake, pie, back]), TODAY)
    expect(missing).toEqual([
      { id: back.id, name: 'Кефир' },
      { id: cake.id, name: 'Торт', archived: true },
      { id: tea.id, name: 'Чай' },
    ])
    expect(missing.map(missingDishText)).toEqual(['Кефир', 'Торт (в архиве)', 'Чай'])
  })

  it('граммы без веса порции — в счёте и с названием; с весом, без состава, «[]», вне окна и удалённые — нет', () => {
    const soup = dish('Суп', [{ product: 'Картофель', amount: 100, unit: 'g' }])
    const porridge = dish('Овсянка', [{ product: 'Овсяные хлопья', amount: 50, unit: 'g' }], { portionGrams: 250 })
    const cafe = dish('Пицца', [])
    const tea = dish('Чай')
    const intake = [
      eat('2026-11-16', soup.id, { grams: 400 }),
      eat('2026-11-17', soup.id, { grams: 300 }),
      eat('2026-11-18', BUCKWHEAT.id, { grams: 400 }),
      eat('2026-11-18', BUCKWHEAT.id, { portions: 2 }),
      eat('2026-11-19', porridge.id, { grams: 500 }),
      eat('2026-11-19', cafe.id, { grams: 300 }),
      eat('2026-11-19', tea.id, { grams: 200 }),
      eat('2026-11-20', soup.id, { grams: 400, deleted: true }),
      eat(TODAY, soup.id, { grams: 400 }),
    ]
    const list = shoppingList(intake, mapOf([soup, BUCKWHEAT, porridge, cafe, tea]), TODAY)
    expect(list.assumed).toEqual({
      records: 3,
      dishes: [
        { id: BUCKWHEAT.id, name: 'Гречка' },
        { id: soup.id, name: 'Суп' },
      ],
    })
    expect(assumedText(1)).toBe('1 запись в граммах без веса порции — посчитана одной порцией')
    expect(assumedText(3)).toBe('3 записи в граммах без веса порции — посчитаны одной порцией')
    expect(assumedText(5)).toBe('5 записей в граммах без веса порции — посчитаны одной порцией')
  })

  it('граммы без веса порции у слитого блюда — под живым; вес есть у живого — не названы', () => {
    const live = dish('Борщ', [{ product: 'Свёкла', amount: 100, unit: 'g' }])
    const merged = dish('борщ ', undefined, { id: 'dish:борщ-2', deleted: true, movedTo: live.id })
    const intake = [eat('2026-11-16', merged.id, { grams: 400 })]
    expect(shoppingList(intake, mapOf([live, merged]), TODAY).assumed).toEqual({ records: 1, dishes: [{ id: live.id, name: 'Борщ' }] })
    const weighed = { ...live, portionGrams: 300 }
    expect(shoppingList(intake, mapOf([weighed, merged]), TODAY).assumed).toEqual({ records: 0, dishes: [] })
  })

  it('одинаковый продукт разным написанием — одна строка, написание самое частое', () => {
    const a = dish('Сырники', [{ product: 'Творог', amount: 100, unit: 'g', aisle: 'dairy' }])
    const b = dish('Запеканка', [{ product: 'творог', amount: 100, unit: 'g', aisle: 'dairy' }])
    const c = dish('Блины', [{ product: 'Творог', amount: 50, unit: 'g' }, { product: 'Мёд', amount: 10, unit: 'g' }])
    const d = dish('Каша', [{ product: 'Пшено', amount: 60, unit: 'g' }, { product: 'Мёд', amount: 10, unit: 'g' }])
    const e = dish('Чай с мёдом', [{ product: 'мед', amount: 10, unit: 'g' }])
    const intake = [a, b, c, d, e].map((each) => eat('2026-11-16', each.id))
    const list = shoppingList(intake, mapOf([a, b, c, d, e]), TODAY)
    expect(flat(list, 1)).toEqual(['— Творог 250 г', '— Мёд 30 г', '— Пшено 60 г'])
    expect(productKey('  Мёд ')).toBe(productKey('мед'))
  })

  it('разные единицы — разные строки', () => {
    const latte = dish('Латте', [{ product: 'Молоко', amount: 200, unit: 'ml', aisle: 'dairy' }])
    const pudding = dish('Пудинг', [{ product: 'Молоко', amount: 30, unit: 'g' }])
    const list = shoppingList([eat('2026-11-16', latte.id), eat('2026-11-16', pudding.id)], mapOf([latte, pudding]), TODAY)
    expect(flat(list, 1)).toEqual(['— Молоко 30 г', '— Молоко 200 мл'])
    expect(new Set(list.groups[0]?.lines.map((line) => line.key))).toEqual(new Set([lineKey('Молоко', 'g'), lineKey('Молоко', 'ml')]))
  })

  it('«по вкусу» — строкой без числа; рядом с тем же продуктом с количеством не пишется', () => {
    const soup = dish('Суп', [
      { product: 'Соль', aisle: 'grocery' },
      { product: 'Перец' },
      { product: 'Укроп', amount: 5, unit: 'g', aisle: 'produce' },
    ])
    const salad = dish('Салат', [{ product: 'укроп', aisle: 'produce' }])
    const list = shoppingList([eat('2026-11-16', soup.id), eat('2026-11-16', salad.id)], mapOf([soup, salad]), TODAY)
    expect(flat(list, 1)).toEqual(['— Укроп 10 г', '— Соль', '— Перец'])
    const pepper = list.groups.find((group) => group.aisle === 'other')?.lines[0]
    expect(pepper?.perDay).toBeUndefined()
  })

  it('отдел — самый частый среди строк состава, нет — «Прочее»; группы по порядку отделов', () => {
    const a = dish('А', [{ product: 'Яйца', amount: 1, unit: 'pcs', aisle: 'dairy' }])
    const b = dish('Б', [{ product: 'яйца', amount: 1, unit: 'pcs', aisle: 'dairy' }])
    const c = dish('В', [{ product: 'Яйца', amount: 1, unit: 'pcs', aisle: 'grocery' }, { product: 'Хлеб', amount: 50, unit: 'g' }])
    const d = dish('Г', [{ product: 'Яблоко', amount: 1, unit: 'pcs', aisle: 'produce' }])
    const list = shoppingList([a, b, c, d].map((each) => eat('2026-11-16', each.id)), mapOf([a, b, c, d]), TODAY)
    expect(list.groups.map((group) => group.aisle)).toEqual(['produce', 'dairy', 'other'])
    expect(shoppingText(list.groups, 1, new Set())).toBe(
      [
        'Покупки на 1 день',
        '',
        'Овощи и фрукты — 1 шт',
        '— Яблоко 1 шт',
        '',
        'Молочное и яйца — 3 шт',
        '— Яйца 3 шт',
        '',
        'Прочее — 50 г',
        '— Хлеб 50 г',
      ].join('\n'),
    )
  })

  it('«всегда дома» — из списка в свой блок, по одному на название', () => {
    const a = dish('Каша', [
      { product: 'Соль' },
      { product: 'Масло', amount: 10, unit: 'g' },
      { product: 'Масло', amount: 5, unit: 'ml' },
      { product: 'Пшено', amount: 60, unit: 'g' },
    ])
    const list = shoppingList([eat('2026-11-16', a.id)], mapOf([a]), TODAY, new Set([productKey('соль'), productKey('Масло')]))
    expect(flat(list, 1)).toEqual(['— Пшено 60 г'])
    expect(list.home).toEqual([
      { key: 'масло', product: 'Масло' },
      { key: 'соль', product: 'Соль' },
    ])
  })

  it('записей нет — окна нет', () => {
    const list = shoppingList([], new Map(), TODAY)
    expect(list).toEqual({ window: null, logged: 0, groups: [], home: [], notAtHome: 0, missing: [], assumed: { records: 0, dishes: [] }, windowDays: 0 })
    expect(EMPTY_TEXT).toBe('Полных недель с записями ещё нет — считать не из чего. Текущая неделя войдёт в счёт, когда закончится')
  })
})

describe('округление вверх', () => {
  it('г и мл — до десяти, от тысячи — кг и л с одним знаком; шт — до целого', () => {
    expect(quantityText(600 / 7, 'g', 7)).toBe('600 г')
    expect(quantityText(601, 'g', 1)).toBe('610 г')
    expect(quantityText(3, 'g', 1)).toBe('10 г')
    expect(quantityText(995, 'ml', 1)).toBe('1 л')
    expect(quantityText(BIG_FROM, 'g', 1)).toBe('1 кг')
    expect(quantityText(1200, 'g', 1)).toBe('1,2 кг')
    expect(quantityText(1201, 'g', 1)).toBe('1,3 кг')
    expect(quantityText(1500, 'ml', 1)).toBe('1,5 л')
    expect(quantityText(2.1, 'pcs', 1)).toBe('3 шт')
    expect(quantityText(2 / 3, 'pcs', 3)).toBe('2 шт')
  })
})

/** Строка списка: `perDay` на один день — на периоде в 1 день количество то же. */
function item(product: string, unit?: Unit, perDay?: number): ShoppingLine {
  return { key: lineKey(product, unit), home: productKey(product), product, aisle: 'produce', ...(unit ? { unit } : {}), ...(perDay !== undefined ? { perDay } : {}) }
}

const group = (...lines: ShoppingLine[]): ShoppingGroup => ({ aisle: 'produce', lines })

describe('итог отдела', () => {
  const none = new Set<string>()

  it('сумма показанных строками чисел', () => {
    // 135 показано как 140, 5 — как 10: итог сходится с экраном, а не с 460.
    const produce = group(item('Капуста', 'g', 135), item('Картофель', 'g', 320), item('Лимон', 'g', 5))
    expect(produce.lines.map((line) => lineAmount(line, 1))).toEqual([140, 320, 10])
    expect(groupTotal(produce, 1, none)).toBe('470 г')
    expect(groupTitle(produce, 1, none)).toBe('Овощи и фрукты — 470 г')
  })

  it('строка в кг внутри отдела — её показанное число', () => {
    // 1 150 показано «1,2 кг» — в сумму 1 200, не 1 150.
    const produce = group(item('Картофель', 'g', 1150), item('Лук', 'g', 300))
    expect(lineQuantity(produce.lines[0] as ShoppingLine, 1)).toBe('1,2 кг')
    expect(lineAmount(produce.lines[0] as ShoppingLine, 1)).toBe(1200)
    expect(groupTotal(produce, 1, none)).toBe('1,5 кг')
  })

  it('переход через тысячу — кг и л с одним знаком, вверх', () => {
    expect(groupTotal(group(item('А', 'g', 600), item('Б', 'g', 520)), 1, none)).toBe('1,2 кг')
    expect(groupTotal(group(item('А', 'g', 500), item('Б', 'g', 500)), 1, none)).toBe('1 кг')
    expect(groupTotal(group(item('Сок', 'ml', 600), item('Молоко', 'ml', 450)), 1, none)).toBe('1,1 л')
    expect(groupTotal(group(item('Сок', 'ml', 600), item('Молоко', 'ml', 390)), 1, none)).toBe('990 мл')
  })

  it('разные единицы — каждая отдельно, через « · », по порядку г, мл, шт', () => {
    const mixed = group(item('Яйца', 'pcs', 2.1), item('Сок', 'ml', 500), item('А', 'g', 600), item('Б', 'g', 520))
    expect(groupTotal(mixed, 1, none)).toBe('1,2 кг · 500 мл · 3 шт')
    expect(groupTotal(group(item('Яйца', 'pcs', 2), item('Сок', 'ml', 500)), 1, none)).toBe('500 мл · 2 шт')
  })

  it('купленное вычитается; всё куплено — итога нет', () => {
    const produce = group(item('Капуста', 'g', 140), item('Картофель', 'g', 320))
    expect(groupTotal(produce, 1, new Set([lineKey('Капуста', 'g')]))).toBe('320 г')
    const all = new Set(produce.lines.map((line) => line.key))
    expect(groupTotal(produce, 1, all)).toBeNull()
    expect(groupTitle(produce, 1, all)).toBe('Овощи и фрукты')
  })

  it('«по вкусу» не считается; только «по вкусу» — итога нет', () => {
    expect(lineAmount(item('Укроп'), 1)).toBeNull()
    expect(groupTotal(group(item('Укроп'), item('Лук', 'g', 50)), 1, none)).toBe('50 г')
    expect(groupTotal(group(item('Укроп'), item('Соль')), 1, none)).toBeNull()
    expect(groupTotal(group(), 1, none)).toBeNull()
  })

  it('итог следует за периодом', () => {
    const porridge = dish('Каша', [
      { product: 'Гречка', amount: 80, unit: 'g', aisle: 'grocery' },
      { product: 'Пшено', amount: 60, unit: 'g', aisle: 'grocery' },
    ])
    const list = shoppingList(daysFrom('2026-11-16', 7).map((date) => eat(date, porridge.id)), mapOf([porridge]), TODAY)
    const grocery = list.groups[0] as ShoppingGroup
    expect(groupTotal(grocery, 3, none)).toBe('420 г')
    // 14 дней: гречка 1 120 — «1,2 кг», пшено 840; 1 200 + 840 = 2 040 → 2,1 кг.
    expect(flat(list, 14)).toEqual(['— Гречка 1,2 кг', '— Пшено 840 г'])
    expect(groupTotal(grocery, 14, none)).toBe('2,1 кг')
  })
})

describe('«На выбранное» — порции блюд недели × состав (Р-82)', () => {
  const SINCE = '2026-12-17T10:00:00.000Z'
  const none = new Set<string>()

  /** Список недели из выбора «блюдо — порции», через `weekDishes`, как на экране. */
  function picked(picks: [Dish, number][], extra: Dish[] = [], intake: Intake[] = []): WeekDish[] {
    const records = picks.map(([each, count], at) => createCook(each.id, count, SINCE.replace('10:00', `10:0${at}`)))
    return weekDishes(records, intake, mapOf([...picks.map(([each]) => each), ...extra]), TODAY)
  }

  const rows = (list: PickedShopping) =>
    shoppingText(list.groups, PICKED_DAYS, none).split('\n').filter((row) => row.startsWith('— '))

  const borsch = dish('Борщ', [
    { product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' },
    { product: 'Сметана', amount: 20, unit: 'g', aisle: 'dairy' },
  ])
  const syrniki = dish('Сырники', [
    { product: 'Творог', amount: 180, unit: 'g', aisle: 'dairy' },
    { product: 'сметана', amount: 30, unit: 'g', aisle: 'dairy' },
    { product: 'Яйца', amount: 0.5, unit: 'pcs', aisle: 'dairy' },
  ])

  it('две порции одного и две другого с общим продуктом — сумма, без записей еды', () => {
    const list = pickedShopping(picked([[borsch, 2], [syrniki, 2]]))
    expect(list.dishes.map(pickedDishText)).toEqual(['Борщ — 2 порции', 'Сырники — 2 порции'])
    expect(rows(list)).toEqual(['— Свёкла 200 г', '— Сметана 100 г', '— Творог 360 г', '— Яйца 1 шт'])
    expect(groupTotal(list.groups[1] as ShoppingGroup, PICKED_DAYS, none)).toBe('460 г · 1 шт')
    expect(list.leftOut).toEqual([])
  })

  it('больше порций — больше продуктов; доля порции — доля продуктов, вверх', () => {
    expect(rows(pickedShopping(picked([[borsch, 4]])))).toEqual(['— Свёкла 400 г', '— Сметана 80 г'])
    const half = pickedShopping(picked([[syrniki, 1.5]]))
    expect(half.dishes.map(pickedDishText)).toEqual(['Сырники — 1,5 порции'])
    expect(rows(half)).toEqual(['— сметана 50 г', '— Творог 270 г', '— Яйца 1 шт'])
  })

  it('граммы и миллилитры — врозь', () => {
    const latte = dish('Латте', [{ product: 'Молоко', amount: 200, unit: 'ml', aisle: 'dairy' }])
    const pudding = dish('Пудинг', [{ product: 'Молоко', amount: 30, unit: 'g', aisle: 'dairy' }])
    expect(rows(pickedShopping(picked([[latte, 6], [pudding, 2]])))).toEqual(['— Молоко 60 г', '— Молоко 1,2 л'])
  })

  it('«по вкусу» — без числа; рядом с тем же продуктом с количеством не пишется', () => {
    const soup = dish('Суп', [{ product: 'Соль' }, { product: 'Укроп', amount: 5, unit: 'g' }])
    const salad = dish('Салат', [{ product: 'укроп' }])
    expect(rows(pickedShopping(picked([[soup, 2], [salad, 3]])))).toEqual(['— Соль', '— Укроп 10 г'])
  })

  it('блюдо без состава и «[]» — названы, не в списке; продуктов нет ни у одного — список пуст', () => {
    const cutlet = dish('Котлета')
    const pizza = dish('Пицца', [])
    const list = pickedShopping(picked([[cutlet, 2], [borsch, 1], [pizza, 1]]))
    expect(list.dishes.map((each) => each.dish.name)).toEqual(['Борщ'])
    expect(list.leftOut).toEqual([
      { id: cutlet.id, name: 'Котлета', why: 'missing' },
      { id: pizza.id, name: 'Пицца', why: 'notAtHome' },
    ])
    expect(list.leftOut.map(leftOutText)).toEqual([
      'Котлета — нет состава, не в списке',
      'Пицца — не готовится дома, не в списке',
    ])
    expect(rows(list)).toEqual(['— Свёкла 100 г', '— Сметана 20 г'])
    expect(pickedShopping(picked([[cutlet, 2], [pizza, 1]]))).toMatchObject({ dishes: [], groups: [], home: [] })
  })

  it('слитое блюдо — под живым, его составом', () => {
    const merged = dish('борщ ', [{ product: 'Капуста', amount: 1, unit: 'pcs' }], { id: 'dish:борщ-2', deleted: true, movedTo: borsch.id })
    const list = pickedShopping(picked([[merged, 3]], [borsch]))
    expect(list.dishes.map(pickedDishText)).toEqual(['Борщ — 3 порции'])
    expect(rows(list)).toEqual(['— Свёкла 300 г', '— Сметана 60 г'])
  })

  it('блюдо съедено — ушло и отсюда', () => {
    const week = picked([[borsch, 2], [syrniki, 2]], [], [eat(TODAY, borsch.id)])
    expect(pickedShopping(week).dishes.map((each) => each.dish.name)).toEqual(['Сырники'])
  })

  it('«всегда дома» — из списка в свой блок', () => {
    const list = pickedShopping(picked([[borsch, 2], [syrniki, 2]]), new Set([productKey('Сметана')]))
    expect(rows(list)).toEqual(['— Свёкла 200 г', '— Творог 360 г', '— Яйца 1 шт'])
    expect(list.home).toEqual([{ key: 'сметана', product: 'Сметана' }])
  })

  it('«куплено» — общее с «Как обычно»: ключ строки один', () => {
    const usual = shoppingList([eat('2026-11-16', borsch.id)], mapOf([borsch]), TODAY)
    const list = pickedShopping(picked([[borsch, 2]]))
    const keys = (groups: ShoppingGroup[]) => groups.flatMap((each) => each.lines.map((line) => line.key))
    expect(keys(list.groups)).toEqual(keys(usual.groups))
  })

  it('«Поделиться» — «Покупки: Борщ, Сырники» без купленного; блюдо без состава в заголовок не идёт', () => {
    const list = pickedShopping(picked([[borsch, 2], [dish('Котлета'), 1], [syrniki, 2]]))
    const bought = new Set([lineKey('Свёкла', 'g'), lineKey('Яйца', 'pcs')])
    expect(shoppingText(list.groups, PICKED_DAYS, bought, pickedTitle(list.dishes))).toBe(
      ['Покупки: Борщ, Сырники', '', 'Молочное и яйца — 460 г', '— Сметана 100 г', '— Творог 360 г'].join('\n'),
    )
    expect(usualTitle(7)).toBe('Покупки на неделю')
  })
})

describe('тексты', () => {
  it('основание, мало данных, периоды', () => {
    expect(basisText({ from: '2026-06-01', to: '2026-06-28' }, { windowDays: 28, logged: 26 })).toBe(
      'по 4 неделям с записями, 1–28 июня 2026 — учёт в 26 днях из 28',
    )
    expect(basisText({ from: '2026-12-07', to: '2027-01-03' }, { windowDays: 14, logged: 2 })).toBe(
      'по 2 неделям с записями, 7 декабря 2026 – 3 января 2027 — учёт в 2 днях из 14',
    )
    expect(basisText({ from: '2026-11-30', to: '2026-12-06' }, { windowDays: 7, logged: 1 })).toBe(
      'по 1 неделе с записями, 30 ноября – 6 декабря 2026 — учёт в 1 дне из 7',
    )
    expect(fewText(SHOPPING_MIN_DAYS - 1)).toBe('мало данных: учёт в 6 днях')
    expect(fewText(SHOPPING_MIN_DAYS)).toBeNull()
    expect(SHOPPING_PERIODS.map(periodChip)).toEqual(['3 дня', 'Неделя', '2 недели'])
    expect(SHOPPING_PERIODS.map(periodTitle)).toEqual(['на 3 дня', 'на неделю', 'на 2 недели'])
  })

  it('«Поделиться» — без купленного; купленное в конце отдела', () => {
    const a = dish('Каша', [
      { product: 'Пшено', amount: 60, unit: 'g', aisle: 'grocery' },
      { product: 'Гречка', amount: 80, unit: 'g', aisle: 'grocery' },
      { product: 'Молоко', amount: 100, unit: 'ml', aisle: 'dairy' },
    ])
    const list = shoppingList([eat('2026-11-16', a.id)], mapOf([a]), TODAY)
    const bought = new Set([lineKey('Гречка', 'g'), lineKey('молоко', 'ml')])
    expect(shoppingText(list.groups, 7, bought)).toBe(['Покупки на неделю', '', 'Бакалея — 420 г', '— Пшено 420 г'].join('\n'))
    const grocery = list.groups.find((group) => group.aisle === 'grocery')?.lines ?? []
    expect(arrangeLines(grocery, bought).map((line) => line.product)).toEqual(['Пшено', 'Гречка'])
  })

  it('«Поделиться» — итог отдела как на экране; без итога — название', () => {
    const a = dish('Суп', [
      { product: 'Картофель', amount: 135, unit: 'g', aisle: 'produce' },
      { product: 'Морковь', amount: 50, unit: 'g', aisle: 'produce' },
      { product: 'Соль', aisle: 'grocery' },
    ])
    const list = shoppingList([eat('2026-11-16', a.id)], mapOf([a]), TODAY)
    expect(shoppingText(list.groups, 1, new Set([lineKey('морковь', 'g')]))).toBe(
      ['Покупки на 1 день', '', 'Овощи и фрукты — 140 г', '— Картофель 140 г', '', 'Бакалея', '— Соль'].join('\n'),
    )
  })

  it('ключи настройки — только строки', () => {
    expect(readKeys(['соль', 1, null, 'масло'])).toEqual(['соль', 'масло'])
    expect(readKeys(undefined)).toEqual([])
    expect(readKeys('соль')).toEqual([])
  })
})

describe('правка отметок поверх свежих — Р-92', () => {
  it('добавить, снять — чужое цело; пусто; менять нечего — список тот же', () => {
    const keys = ['соль', 'масло']
    expect(editKeys(keys, 'рис', true)).toEqual(['соль', 'масло', 'рис'])
    expect(editKeys(keys, 'соль', false)).toEqual(['масло'])
    expect(editKeys([], 'рис', true)).toEqual(['рис'])
    expect(editKeys([], 'рис', false)).toEqual([])
    expect(editKeys(keys, 'соль', true)).toBe(keys)
    expect(editKeys(keys, 'рис', false)).toBe(keys)
    expect(keys).toEqual(['соль', 'масло'])
  })

  it('«куплено»: отметка другого окна остаётся, «всегда дома» не трогается', () => {
    const now = { home: ['соль'], bought: ['молоко|ml'], day: TODAY }
    expect(editBought(now, 'хлеб|g', true, TODAY)).toEqual({ ...now, bought: ['молоко|ml', 'хлеб|g'] })
    expect(editBought({ ...now, bought: ['молоко|ml', 'хлеб|g'] }, 'хлеб|g', false, TODAY)).toEqual(now)
  })

  it('новая отметка забывает прежний поход и ставит день; снятая дня не меняет', () => {
    const past = { home: [], bought: ['молоко|ml'], day: '2026-12-10' }
    expect(editBought(past, 'хлеб|g', true, TODAY)).toEqual({ home: [], bought: ['хлеб|g'], day: TODAY })
    const yesterday = { home: [], bought: ['молоко|ml', 'хлеб|g'], day: '2026-12-17' }
    expect(editBought(yesterday, 'хлеб|g', false, TODAY)).toEqual({ ...yesterday, bought: ['молоко|ml'] })
  })
})

describe('поход: отметки живут сегодня и завтра — Р-89', () => {
  it('сегодня и вчера — тот же поход, раньше — новый', () => {
    expect(sameTrip(TODAY, TODAY)).toBe(true)
    expect(sameTrip('2026-12-17', TODAY)).toBe(true)
    expect(sameTrip('2026-12-16', TODAY)).toBe(false)
    expect(sameTrip('2026-10-18', TODAY)).toBe(false)
    expect(sameTrip('2026-12-31', '2027-01-01')).toBe(true)
  })

  it('день позже сегодняшнего (часы перевели) — отметки живы', () => {
    expect(sameTrip('2026-12-25', TODAY)).toBe(true)
  })

  it('дня нет или он кривой — прежний поход', () => {
    for (const stored of [undefined, null, 20261218, '', 'вчера', '2026-12', '2026-13-40']) {
      expect(readDay(stored)).toBeNull()
      expect(sameTrip(readDay(stored), TODAY)).toBe(false)
    }
    expect(readDay('2026-12-14')).toBe('2026-12-14')
  })

  it('строка о снятом: с днём, с другим годом, без дня', () => {
    expect(pastTripText('2026-12-14', TODAY)).toBe('Отмеченное 14 декабря снято — это новый поход')
    expect(pastTripText('2025-12-14', TODAY)).toBe('Отмеченное 14 декабря 2025 снято — это новый поход')
    expect(pastTripText(null, TODAY)).toBe('Прежние отметки сняты — это новый поход')
  })
})
