/**
 * «Покупки»: что купить. Два вида: «На выбранное» (Р-82) — целые порции блюд
 * «На эту неделю» × состав, `pickedShopping`; «Как обычно» (Р-67) — на период
 * из того, что обычно ем, `shoppingList`. Сложение по составу и отделы — общие.
 *
 * «Как обычно» — без ИИ: средняя частота блюд за `SHOPPING_WEEKS` последних полных недель
 * с записями (Р-71) × состав блюда (Р-66), суммы по продукту и единице,
 * группы по отделам магазина. Кафе, фастфуд (`ingredients: []`) и блюда без
 * состава в список не входят — итог называет, сколько их (Р-01).
 *
 * Чистые функции, без React и без базы. «Всегда дома» и «куплено» — ключи
 * настроек устройства, здесь только их смысл.
 */

import { addDays, formatPeriod, isDateStr, plural, weekStart, type DateStr, type Period } from '../../shared/core/dates.ts'
import type { Aisle, Dish, Intake, Unit } from '../../app/model.ts'
import { AISLE_NAMES, AISLES, DEFAULT_AISLE, UNIT_NAMES, UNITS } from './ingredients.ts'
import { dayText, type WeekDish } from './cook.ts'
import { FORMS, formatNumber, portions } from './labels.ts'
import { normName } from './names.ts'
import { WEEK_DAYS } from './norms.ts'
import { recordPortions } from './summary.ts'
import { liveDish } from './weekdays.ts'

/** Окно — до стольких последних полных недель (пн–вс) с записями, текущая не в счёт. */
export const SHOPPING_WEEKS = 4

/** Дней учёта в окне меньше — «мало данных». */
export const SHOPPING_MIN_DAYS = WEEK_DAYS

/** На сколько дней список: чипы периода по порядку. */
export const SHOPPING_PERIODS: readonly number[] = [3, WEEK_DAYS, 2 * WEEK_DAYS]

/** Период по умолчанию — неделя. */
export const DEFAULT_SHOPPING_DAYS = WEEK_DAYS

/** Граммы и миллилитры округляются вверх до стольких. */
export const ROUND_STEP = 10

/** С этого числа граммы — в килограммах, миллилитры — в литрах. */
export const BIG_FROM = 1000

/** Знаков после запятой у килограммов и литров. */
const BIG_DIGITS = 1

/** Крупная единица и её подпись. */
const BIG_UNIT_NAMES: { readonly [U in Unit]?: string } = { g: 'кг', ml: 'л' }

/** Настройка устройства: продукты «всегда дома» — ключи названий без единицы. */
export const HOME_KEY = 'shoppingHome'

/** Настройка устройства: отмеченное «куплено» — ключи строк списка. */
export const BOUGHT_KEY = 'shoppingBought'

/** Настройка устройства: день последней отметки «куплено» (Р-89). */
export const BOUGHT_DAY_KEY = 'shoppingBoughtDay'

/** Погрешность дробей: 600,0000001 г — это 600, а не 610. */
const EPS = 1e-6

// ─── Окно ──────────────────────────────────────────────────────────────────

/** Окно расчёта: `period` — от первой недели в счёте до последней, `days` — дней в самих неделях, без пропущенных. */
export type ShoppingWindow = { period: Period; days: number }

/**
 * Окно расчёта (Р-71): последние `SHOPPING_WEEKS` недель до недели `today`,
 * в которых есть хоть одна живая запись; меньше — сколько есть, ни одной —
 * null. Недели без записей пропускаются, сколько бы их ни было: внутри
 * `period` они пусты, поэтому запись окна — любая живая с днём в нём.
 */
export function shoppingWindow(intake: readonly Intake[], today: DateStr): ShoppingWindow | null {
  const monday = weekStart(today)
  const days = new Set<DateStr>()
  for (const record of intake) if (!record.deleted && isDateStr(record.date) && record.date < monday) days.add(record.date)
  const weeks = [...new Set([...days].map((day) => weekStart(day)))].sort().slice(-SHOPPING_WEEKS)
  const first = weeks[0]
  const last = weeks[weeks.length - 1]
  if (first === undefined || last === undefined) return null
  return { period: { from: first, to: addDays(last, WEEK_DAYS - 1) }, days: weeks.length * WEEK_DAYS }
}

// ─── Расчёт ────────────────────────────────────────────────────────────────

/** Ключ продукта без единицы: регистр, «ё» и пробелы не в счёт. По нему — «всегда дома». */
export function productKey(product: string): string {
  return normName(product)
}

/** Ключ строки списка: продукт и единица; «по вкусу» — без единицы. По нему — «куплено». */
export function lineKey(product: string, unit?: Unit): string {
  return `${productKey(product)}|${unit ?? ''}`
}

export type ShoppingLine = {
  /** Продукт и единица — `lineKey`. */
  key: string
  /** Продукт без единицы — `productKey`. */
  home: string
  /** Самое частое написание среди строк состава. */
  product: string
  /** Нет — «по вкусу»: строка без числа. */
  unit?: Unit
  /** Сколько в среднем на день учёта; нет — «по вкусу». */
  perDay?: number
  aisle: Aisle
}

export type ShoppingGroup = { aisle: Aisle; lines: ShoppingLine[] }

/**
 * Блюдо окна, в котором чего-то не хватает — состава или веса порции: на «Блюда» —
 * по названию. `archived` — блюдо без состава в архиве: ИИ о нём не спрашивает (Р-79, Р-92).
 */
export type MissingDish = { id: string; name: string; archived?: true }

/** Записи в граммах у блюд без веса порции — посчитаны одной порцией (Р-18): сколько их и чьи. */
export type AssumedRecords = { records: number; dishes: MissingDish[] }

export type Shopping = {
  /** От первой недели в счёте до последней; null — полных недель с записями нет. */
  window: Period | null
  /** Дней в неделях счёта: пропущенные недели не входят. */
  windowDays: number
  /** Дней учёта в окне: с хоть одной живой записью еды. */
  logged: number
  /** Отделы в порядке `AISLES`, внутри — по алфавиту; без «всегда дома». */
  groups: ShoppingGroup[]
  /** Продукты списка, убранные «всегда дома», — по одному на название. */
  home: { key: string; product: string }[]
  /** Блюд окна с составом `[]` — не готовятся дома. */
  notAtHome: number
  /** Блюда окна без состава, по названию. */
  missing: MissingDish[]
  /** Записи окна в граммах без веса порции, попавшие в список; блюда — по названию. */
  assumed: AssumedRecords
}

/** Сумма строки списка: продукт и единица. */
type Tally = { name: string; unit?: Unit; total: number }

/** Что известно о продукте по строкам состава — на все его единицы сразу. */
type Product = { spellings: Map<string, number>; aisles: Map<Aisle, number>; measured: boolean }

/** Самое частое; при равенстве — первое по `tie`. */
function mostFrequent<T>(counts: ReadonlyMap<T, number>, tie: (a: T, b: T) => number): T | undefined {
  let best: T | undefined
  let bestCount = 0
  for (const [value, count] of counts) {
    if (best === undefined || count > bestCount || (count === bestCount && tie(value, best) < 0)) {
      best = value
      bestCount = count
    }
  }
  return best
}

const byName = (a: string, b: string) => a.localeCompare(b, 'ru')

/** Блюда по id — списком по названию. */
const dishRows = (dishes: ReadonlyMap<string, MissingDish>): MissingDish[] =>
  [...dishes.values()].sort((a, b) => byName(a.name, b.name))

/** С заглавной ли: в списке «Укроп» читается лучше, чем «укроп». */
const capital = (text: string) => (text !== text.toLocaleLowerCase('ru') && text[0] === text[0]?.toLocaleUpperCase('ru') ? 1 : 0)

/** Написание при равной частоте: с заглавной, затем по алфавиту. */
const bySpelling = (a: string, b: string) => capital(b) - capital(a) || byName(a, b)

/** Что набралось по составам блюд — общее для «Как обычно» и «На выбранное». */
type Basket = {
  tallies: Map<string, Tally>
  products: Map<string, Product>
  /** Блюда, чьи строки состава уже дали написание и отдел. */
  seen: Set<string>
}

const emptyBasket = (): Basket => ({ tallies: new Map(), products: new Map(), seen: new Set() })

/** Порции блюда × каждая строка его состава — в корзину, по продукту и единице. */
function addPortions({ tallies, products, seen }: Basket, dish: Dish, portions: number): void {
  // Написание и отдел считаются по строкам состава, а не по записям: блюдо — один раз.
  const first = !seen.has(dish.id)
  seen.add(dish.id)
  for (const row of dish.ingredients ?? []) {
    const measured = row.amount !== undefined && row.amount > 0 && row.unit !== undefined
    const unit = measured ? row.unit : undefined
    const name = productKey(row.product)
    const key = lineKey(row.product, unit)
    let tally = tallies.get(key)
    if (!tally) {
      tally = { name, total: 0, ...(unit ? { unit } : {}) }
      tallies.set(key, tally)
    }
    if (measured) tally.total += (row.amount ?? 0) * portions
    let product = products.get(name)
    if (!product) {
      product = { spellings: new Map(), aisles: new Map(), measured: false }
      products.set(name, product)
    }
    if (measured) product.measured = true
    if (first) {
      product.spellings.set(row.product, (product.spellings.get(row.product) ?? 0) + 1)
      if (row.aisle) product.aisles.set(row.aisle, (product.aisles.get(row.aisle) ?? 0) + 1)
    }
  }
}

/**
 * Корзина → отделы. Сумма делится на `days`. Продукт «по вкусу» — строкой без
 * числа, если того же продукта нет с количеством. Написание и отдел — самые
 * частые среди строк состава; отдела нет ни у одной — «Прочее». Продукты из
 * `home` уходят из списка в `home`.
 */
function basketGroups({ tallies, products }: Basket, days: number, home: ReadonlySet<string>): Pick<Shopping, 'groups' | 'home'> {
  const byAisle = (a: Aisle, b: Aisle) => AISLES.indexOf(a) - AISLES.indexOf(b)

  const lines: ShoppingLine[] = []
  for (const [key, tally] of tallies) {
    const product = products.get(tally.name)
    // «По вкусу» рядом с тем же продуктом с количеством ничего не добавляет.
    if (tally.unit === undefined && product?.measured) continue
    const line: ShoppingLine = {
      key,
      home: tally.name,
      product: (product && mostFrequent(product.spellings, bySpelling)) ?? tally.name,
      aisle: (product && mostFrequent(product.aisles, byAisle)) ?? DEFAULT_AISLE,
    }
    if (tally.unit !== undefined) {
      line.unit = tally.unit
      line.perDay = tally.total / days
    }
    lines.push(line)
  }
  // Одно название — рядом, по порядку единиц; «по вкусу» — последним.
  const unitOrder = (line: ShoppingLine) => (line.unit === undefined ? UNITS.length : UNITS.indexOf(line.unit))
  lines.sort((a, b) => byName(a.product, b.product) || byName(a.home, b.home) || unitOrder(a) - unitOrder(b))

  const groups: ShoppingGroup[] = AISLES.map((aisle) => ({
    aisle,
    lines: lines.filter((line) => line.aisle === aisle && !home.has(line.home)),
  })).filter((group) => group.lines.length > 0)

  const homeLines = new Map<string, string>()
  for (const line of lines) if (home.has(line.home) && !homeLines.has(line.home)) homeLines.set(line.home, line.product)

  return { groups, home: [...homeLines].map(([key, product]) => ({ key, product })) }
}

/**
 * Список покупок «Как обычно» (Р-67). Каждая живая запись окна даёт порции
 * записи (`recordPortions`, Р-18; блюдо — живое по цепочке слияний, Р-12) ×
 * количество каждой строки состава. Сумма по продукту и единице делится на дни
 * учёта: забытые в учёте дни список не занижают. Граммы без веса порции — одна
 * порция: такие записи блюд с составом названы в `assumed` (Р-01).
 */
export function shoppingList(
  intake: readonly Intake[],
  dishes: ReadonlyMap<string, Dish>,
  today: DateStr,
  home: ReadonlySet<string> = new Set(),
): Shopping {
  const found = shoppingWindow(intake, today)
  const window = found?.period ?? null
  const days = new Set<DateStr>()
  const basket = emptyBasket()
  const notAtHome = new Set<string>()
  const missing = new Map<string, MissingDish>()
  const assumedDishes = new Map<string, MissingDish>()
  let assumedRecords = 0

  for (const record of intake) {
    if (!window || record.deleted || !isDateStr(record.date) || record.date < window.from || record.date > window.to) continue
    days.add(record.date)
    const dish = liveDish(dishes, record.dishId)
    if (!dish) {
      missing.set(record.dishId, { id: record.dishId, name: record.dishId })
      continue
    }
    if (dish.ingredients === undefined) {
      missing.set(dish.id, { id: dish.id, name: dish.name, ...(dish.archived ? { archived: true } : {}) })
      continue
    }
    if (dish.ingredients.length === 0) {
      notAtHome.add(dish.id)
      continue
    }
    const { portions, assumed } = recordPortions(record, dish)
    if (assumed) {
      assumedRecords += 1
      assumedDishes.set(dish.id, { id: dish.id, name: dish.name })
    }
    addPortions(basket, dish, portions)
  }

  const logged = days.size
  return {
    window,
    windowDays: found?.days ?? 0,
    logged,
    ...basketGroups(basket, logged, home),
    notAtHome: notAtHome.size,
    missing: dishRows(missing),
    assumed: { records: assumedRecords, dishes: dishRows(assumedDishes) },
  }
}

// ─── На выбранное ──────────────────────────────────────────────────────────

/**
 * Дней у списка «На выбранное»: период тут ни при чём, и количество строки —
 * всё целиком. Тексты и итоги считают его, как «Как обычно» — на один день.
 */
export const PICKED_DAYS = 1

/** Выбранное блюдо, которого в списке нет, и почему: состава нет или не готовится дома. */
export type LeftOut = MissingDish & { why: 'missing' | 'notAtHome' }

export type PickedShopping = Pick<Shopping, 'groups' | 'home'> & {
  /** Блюда, на которые список, — в порядке выбора. */
  dishes: WeekDish[]
  /** Выбранные, но не в списке, — в порядке выбора. */
  leftOut: LeftOut[]
}

/**
 * Список «На выбранное» (Р-82): порции каждого блюда «На эту неделю»
 * (`weekDishes`, Р-81) × его состав, сложено по продуктам. История не нужна.
 */
export function pickedShopping(week: readonly WeekDish[], home: ReadonlySet<string> = new Set()): PickedShopping {
  const basket = emptyBasket()
  const dishes: WeekDish[] = []
  const leftOut: LeftOut[] = []
  for (const each of week) {
    const { id, name, ingredients } = each.dish
    if (ingredients === undefined || ingredients.length === 0) {
      leftOut.push({ id, name, why: ingredients === undefined ? 'missing' : 'notAtHome' })
      continue
    }
    dishes.push(each)
    addPortions(basket, each.dish, each.portions)
  }
  return { dishes, leftOut, ...basketGroups(basket, PICKED_DAYS, home) }
}

/** Строки отдела: некупленные по алфавиту, купленные — в конце своего отдела. */
export function arrangeLines(lines: readonly ShoppingLine[], bought: ReadonlySet<string>): ShoppingLine[] {
  return [...lines.filter((line) => !bought.has(line.key)), ...lines.filter((line) => bought.has(line.key))]
}

// ─── Тексты ────────────────────────────────────────────────────────────────

/**
 * Количество на период, округлённое вверх: г и мл — до `ROUND_STEP`, от
 * `BIG_FROM` — кг и л с одним знаком; шт — до целого. «600 г», «1,2 кг», «3 шт».
 */
export function quantityText(perDay: number, unit: Unit, days: number): string {
  return amountText(roundAmount(perDay * days, unit), unit)
}

/** Шаг крупной единицы в мелкой: 100 г — одна десятая килограмма. */
const BIG_STEP = BIG_FROM / 10 ** BIG_DIGITS

/**
 * Количество, каким его покажет текст, — числом в своей единице: г и мл —
 * вверх до `ROUND_STEP`, от `BIG_FROM` — вверх до `BIG_STEP`; шт — до целого.
 * 1 150 г → 1 200 («1,2 кг»).
 */
function roundAmount(value: number, unit: Unit): number {
  if (unit === 'pcs') return Math.ceil(value - EPS)
  const rounded = Math.ceil(value / ROUND_STEP - EPS) * ROUND_STEP
  if (BIG_UNIT_NAMES[unit] === undefined || rounded < BIG_FROM) return rounded
  return Math.ceil(rounded / BIG_STEP - EPS) * BIG_STEP
}

/** Текст уже округлённого `roundAmount` количества: «600 г», «1,2 кг», «3 шт». */
function amountText(amount: number, unit: Unit): string {
  const big = BIG_UNIT_NAMES[unit]
  if (big === undefined || amount < BIG_FROM) return `${amount} ${UNIT_NAMES[unit]}`
  return `${formatNumber(Math.round(amount / BIG_STEP) / 10 ** BIG_DIGITS)} ${big}`
}

/** Количество строки на период; «по вкусу» — null. */
export function lineQuantity(line: ShoppingLine, days: number): string | null {
  if (line.perDay === undefined || line.unit === undefined) return null
  return quantityText(line.perDay, line.unit, days)
}

/**
 * Количество строки на период числом в своей единице — как его показывает
 * `lineQuantity`: строка «1,2 кг» — 1 200 г. «По вкусу» — null.
 */
export function lineAmount(line: ShoppingLine, days: number): number | null {
  if (line.perDay === undefined || line.unit === undefined) return null
  return roundAmount(line.perDay * days, line.unit)
}

/**
 * Итог отдела: сколько ещё купить (Р-68). Сумма показанных строками
 * количеств (`lineAmount`) по каждой единице отдельно, в порядке `UNITS`,
 * через « · »; сумма пишется по правилам строки: «1,2 кг · 500 мл · 3 шт».
 * Купленное и «по вкусу» не входят; складывать нечего — null.
 */
export function groupTotal(group: ShoppingGroup, days: number, bought: ReadonlySet<string>): string | null {
  const sums = new Map<Unit, number>()
  for (const line of group.lines) {
    if (bought.has(line.key) || line.unit === undefined) continue
    const amount = lineAmount(line, days)
    if (amount === null) continue
    sums.set(line.unit, (sums.get(line.unit) ?? 0) + amount)
  }
  const parts = UNITS.filter((unit) => sums.has(unit)).map((unit) => amountText(roundAmount(sums.get(unit) ?? 0, unit), unit))
  return parts.length > 0 ? parts.join(' · ') : null
}

/** Заголовок отдела с итогом: «Овощи и фрукты — 470 г»; итога нет — название. */
export function groupTitle(group: ShoppingGroup, days: number, bought: ReadonlySet<string>): string {
  const total = groupTotal(group, days, bought)
  return total === null ? AISLE_NAMES[group.aisle] : `${AISLE_NAMES[group.aisle]} — ${total}`
}

/** Чип периода: «3 дня», «Неделя», «2 недели». */
export function periodChip(days: number): string {
  if (days % WEEK_DAYS !== 0) return `${days} ${plural(days, ['день', 'дня', 'дней'])}`
  const weeks = days / WEEK_DAYS
  return weeks === 1 ? 'Неделя' : `${weeks} ${plural(weeks, ['неделя', 'недели', 'недель'])}`
}

/** «на неделю», «на 3 дня», «на 2 недели». */
export function periodTitle(days: number): string {
  if (days % WEEK_DAYS !== 0) return `на ${days} ${plural(days, ['день', 'дня', 'дней'])}`
  const weeks = days / WEEK_DAYS
  return weeks === 1 ? 'на неделю' : `на ${weeks} ${plural(weeks, ['неделю', 'недели', 'недель'])}`
}

/** «в 25 днях» */
function loggedText(logged: number): string {
  return `в ${logged} ${plural(logged, ['дне', 'днях', 'днях'])}`
}

/**
 * Основание (Р-01): «по 4 неделям с записями, 1–28 июня 2026 — учёт в 26 днях
 * из 28». Дни названы всегда: после перерыва список — по старой еде (Р-71).
 */
export function basisText(window: Period, { windowDays, logged }: Pick<Shopping, 'windowDays' | 'logged'>): string {
  const count = windowDays / WEEK_DAYS
  const weeks = `${count} ${plural(count, ['неделе', 'неделям', 'неделям'])}`
  return `по ${weeks} с записями, ${formatPeriod(window)} — учёт ${loggedText(logged)} из ${windowDays}`
}

/** Пустой экран: ни одной полной недели с записями. */
export const EMPTY_TEXT =
  'Полных недель с записями ещё нет — считать не из чего. Текущая неделя войдёт в счёт, когда закончится'

/** «мало данных: учёт в 5 днях»; хватает — null. */
export function fewText(logged: number): string | null {
  return logged < SHOPPING_MIN_DAYS ? `мало данных: учёт ${loggedText(logged)}` : null
}

/** «4 блюда не готовятся дома — не в списке». */
export function notAtHomeText(count: number): string {
  return `${count} ${plural(count, FORMS.dish)} не ${plural(count, ['готовится', 'готовятся', 'готовятся'])} дома — не в списке`
}

/** «7 блюд без состава — не в списке». */
export function missingText(count: number): string {
  return `${count} ${plural(count, FORMS.dish)} без состава — не в списке`
}

/** Строка списка без состава: «Торт», архивное — «Торт (в архиве)», как у категорий. */
export function missingDishText({ name, archived }: MissingDish): string {
  return archived ? `${name} (в архиве)` : name
}

/** Под «Заполнить все с ИИ», когда в списке есть архивные (Р-92): в архиве формы нет, она — после «Вернуть». */
export const ARCHIVED_MISSING_TEXT =
  'Блюда из архива ИИ не спрашивает — их состав вписывают руками: тап по названию, «Вернуть» и форма блюда.'

/** «3 записи в граммах без веса порции — посчитаны одной порцией» (Р-18). */
export function assumedText(count: number): string {
  const counted = plural(count, ['посчитана', 'посчитаны', 'посчитаны'])
  return `${count} ${plural(count, FORMS.record)} в граммах без веса порции — ${counted} одной порцией`
}

/** Основание «На выбранное» (Р-01) — строкой на блюдо: «Борщ — 4 порции». */
export function pickedDishText({ dish, portions: count }: Pick<WeekDish, 'dish' | 'portions'>): string {
  return `${dish.name} — ${portions(count)}`
}

/** «Котлета — нет состава, не в списке». */
export function leftOutText({ name, why }: LeftOut): string {
  return `${name} — ${why === 'missing' ? 'нет состава' : 'не готовится дома'}, не в списке`
}

/** Заголовок текста «Поделиться» у «Как обычно»: «Покупки на неделю». */
export function usualTitle(days: number): string {
  return `Покупки ${periodTitle(days)}`
}

/** То же у «На выбранное»: «Покупки: Борщ, Сырники» — только блюда, на которые список. */
export function pickedTitle(dishes: readonly Pick<WeekDish, 'dish'>[]): string {
  return `Покупки: ${dishes.map((each) => each.dish.name).join(', ')}`
}

/**
 * Текст «Поделиться»: заголовок, отделы с итогом, как на экране
 * («Бакалея — 600 г», `groupTitle`), строки «— Гречка 600 г». Без купленного;
 * «всегда дома» в `groups` уже нет. Пустой отдел не пишется.
 */
export function shoppingText(
  groups: readonly ShoppingGroup[],
  days: number,
  bought: ReadonlySet<string>,
  title: string = usualTitle(days),
): string {
  const parts = [title]
  for (const group of groups) {
    const lines = group.lines.filter((line) => !bought.has(line.key))
    if (lines.length === 0) continue
    const rows = lines.map((line) => {
      const quantity = lineQuantity(line, days)
      return quantity === null ? `— ${line.product}` : `— ${line.product} ${quantity}`
    })
    parts.push([groupTitle(group, days, bought), ...rows].join('\n'))
  }
  return parts.join('\n\n')
}

/** Ключи из настройки устройства: список строк, остальное — мимо. */
export function readKeys(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : []
}

/** Список ключей с одной правкой: `key` есть или нет, остальные целы. Менять нечего — тот же список. */
export function editKeys(keys: string[], key: string, on: boolean): string[] {
  if (keys.includes(key) === on) return keys
  return on ? [...keys, key] : keys.filter((each) => each !== key)
}

// ─── Поход (Р-89) ──────────────────────────────────────────────────────────

/** День из настройки устройства; нет его или не день — null. */
export function readDay(value: unknown): DateStr | null {
  return typeof value === 'string' && isDateStr(value) ? value : null
}

/**
 * Идёт ли ещё поход, в котором отмечали в последний раз (Р-89): последняя
 * отметка — сегодня или вчера. День позже сегодняшнего — часы перевели, поход
 * тот же. Дня нет — отмечено до того, как его стали помнить: поход прежний.
 */
export function sameTrip(day: DateStr | null, today: DateStr): boolean {
  return day !== null && day >= addDays(today, -1)
}

/** Отметки, как они лежат в настройках устройства. */
export type StoredMarks = { home: string[]; bought: string[]; day: DateStr | null }

/**
 * «Куплено» у одного продукта — поверх того, что лежит сейчас (Р-92). Новая
 * отметка — сегодняшним днём и забывает прежний поход (Р-89); снятая дня не меняет.
 */
export function editBought(marks: StoredMarks, key: string, on: boolean, today: DateStr): StoredMarks {
  if (!on) return { ...marks, bought: editKeys(marks.bought, key, false) }
  return { ...marks, bought: editKeys(sameTrip(marks.day, today) ? marks.bought : [], key, true), day: today }
}

/** «Отмеченное 14 декабря снято — это новый поход»; дня нет — без даты. */
export function pastTripText(day: DateStr | null, today: DateStr): string {
  const what = day === null ? 'Прежние отметки сняты' : `Отмеченное ${dayText(day, today)} снято`
  return `${what} — это новый поход`
}
