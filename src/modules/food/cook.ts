/**
 * «Что приготовить» (Р-81): свои блюда, которые ели не раз, но давно, —
 * и список «На эту неделю».
 *
 * «Давно» меряется днями учёта — днями хоть с одной записью еды, — а не
 * календарём: месяц без записей не делает давним всё подряд. Список недели —
 * записи `meals` с id `cook:<id блюда>`; что блюдо записали в еду или вышел
 * срок, считается здесь, в базу ничего само не пишется.
 *
 * Чистые функции, без React и без базы.
 */

import {
  daysBetween,
  formatDateLong,
  isDateStr,
  plural,
  toDateStr,
  weekStart,
  type DateStr,
} from '../../shared/core/dates.ts'
import { ulidTime } from '../../shared/core/id.ts'
import { numberOf } from '../../shared/core/importing.ts'
import type { CookPick, Dish, Intake, SharedRecord } from '../../app/model.ts'
import { activeDishes } from './catalog.ts'
import { stepPortions } from './forms.ts'
import { FORMS, formatNumber } from './labels.ts'
import { SKIP_TO, TAKE_FROM } from './places.ts'
import { dishRatings, dishRatingShort, type DishRating } from './rating.ts'
import { recordPortions } from './summary.ts'
import { liveDish } from './weekdays.ts'

/** Ели хотя бы в стольких разных днях — иначе своим блюдо не назвать. */
export const COOK_MIN_DAYS = 3

/** Столько дней учёта прошло с последнего раза — «давно». */
export const COOK_GAP_DAYS = 10

/** Продуктов в составе хотя бы столько — это блюдо, а не яблоко или сырок. */
export const COOK_MIN_PRODUCTS = 2

/** Сколько блюд видно сразу; по столько же прибавляет «Показать ещё». */
export const COOK_FIRST = 7

/** Через столько дней блюдо уходит из списка недели само. */
export const COOK_KEEP_DAYS = 14

/** Погрешность дробей: 2,0000001 порции — это 2, а не 3. */
const EPS = 1e-6

// ─── Что приготовить ───────────────────────────────────────────────────────

/** Блюдо со своей историей. */
export type CookDish = {
  dish: Dish
  /** в скольких днях ели; ноль — ни разу */
  days: number
  /** последний день с ним; не ели — нет */
  last?: DateStr
  rating?: DishRating
  /** порций по умолчанию для «На эту неделю» */
  portions: number
}

export type CookIdeas = {
  /** Есть ли хоть одна запись еды. */
  history: boolean
  /** Давние блюда по порядку. */
  ideas: CookDish[]
  /** Рецепт есть, а в записях не было ни разу; по названию. */
  never: CookDish[]
  /** Блюд без состава и рецепта: предложить их не из чего. */
  hidden: number
  /** Все живые блюда не из архива по названию — для поиска. */
  all: CookDish[]
}

/** Рецепт из одних пробелов — не рецепт. */
export const hasRecipe = (dish: Dish) => (dish.recipe ?? '').trim() !== ''

/** Состав `[]` — «не готовится дома» (Р-66): сказано человеком и главнее рецепта. */
const notAtHome = (dish: Dish) => dish.ingredients?.length === 0

/** Готовится ли дома: состав из нескольких продуктов или рецепт. */
function homemade(dish: Dish): boolean {
  return !notAtHome(dish) && ((dish.ingredients?.length ?? 0) >= COOK_MIN_PRODUCTS || hasRecipe(dish))
}

/** Дни, недели и порции одного живого блюда. */
type Eaten = { dates: Set<DateStr>; weeks: Set<DateStr>; portions: number }

/**
 * Блюда для «Что приготовить» (Р-81). Предлагается живое блюдо не из архива,
 * которое готовят дома (`homemade`), ели хотя бы в `COOK_MIN_DAYS` днях,
 * с последнего раза прошло не меньше `COOK_GAP_DAYS` дней учёта, а средняя
 * оценка не «не брать». Запись слитого блюда — под живым (Р-12).
 *
 * Порядок: сначала средняя от «брать», дальше — кто сильнее выбился из своей
 * частоты: дни учёта с последнего раза, делённые на обычный промежуток между
 * днями с ним, тоже в днях учёта. При равенстве — по названию.
 */
export function cookIdeas(intake: readonly Intake[], dishes: readonly Dish[], today: DateStr): CookIdeas {
  const byId = new Map(dishes.map((dish) => [dish.id, dish]))
  const logged = new Set<DateStr>()
  const eaten = new Map<string, Eaten>()
  for (const record of intake) {
    if (record.deleted || !isDateStr(record.date) || record.date > today) continue
    logged.add(record.date)
    const dish = liveDish(byId, record.dishId)
    if (!dish) continue
    const entry = eaten.get(dish.id) ?? { dates: new Set(), weeks: new Set(), portions: 0 }
    entry.dates.add(record.date)
    entry.weeks.add(weekStart(record.date))
    entry.portions += recordPortions(record, dish).portions
    eaten.set(dish.id, entry)
  }
  /** День учёта → его номер по порядку: разность номеров — дни учёта между ними. */
  const place = new Map([...logged].sort().map((date, at) => [date, at]))
  const at = (date: DateStr) => place.get(date) ?? 0

  const ratings = dishRatings(intake, dishes)
  const all = activeDishes(dishes).map((dish): CookDish => {
    const own = eaten.get(dish.id)
    const rating = ratings.get(dish.id)
    const last = own && [...own.dates].sort().pop()
    return {
      dish,
      days: own?.dates.size ?? 0,
      ...(last !== undefined ? { last } : {}),
      ...(rating ? { rating } : {}),
      portions: own ? usualPortions(own) : 1,
    }
  })

  const ideas = all
    .flatMap((each) => {
      if (each.last === undefined || each.days < COOK_MIN_DAYS || !homemade(each.dish)) return []
      if (each.rating && each.rating.average <= SKIP_TO) return []
      const gap = logged.size - 1 - at(each.last)
      if (gap < COOK_GAP_DAYS) return []
      const first = [...(eaten.get(each.dish.id)?.dates ?? [])].sort()[0] ?? each.last
      // gap / (промежуток между первым и последним / (дней − 1)) — одним делением: равные остаются равными.
      const late = (gap * (each.days - 1)) / (at(each.last) - at(first))
      return [{ each, take: each.rating !== undefined && each.rating.average >= TAKE_FROM, late }]
    })
    .sort(
      (a, b) =>
        Number(b.take) - Number(a.take) || b.late - a.late || a.each.dish.name.localeCompare(b.each.dish.name, 'ru'),
    )
    .map(({ each }) => each)

  return {
    history: logged.size > 0,
    ideas,
    never: all.filter(({ dish, days }) => days === 0 && hasRecipe(dish) && !notAtHome(dish)),
    hidden: all.filter(({ dish }) => dish.ingredients === undefined && !hasRecipe(dish)).length,
    all,
  }
}

/** Сколько порций обычно за неделю, в которой блюдо ели: в среднем, вверх до целого, не меньше одной. */
function usualPortions({ portions, weeks }: Eaten): number {
  return Math.max(1, Math.ceil(portions / weeks.size - EPS))
}

// ─── На эту неделю ─────────────────────────────────────────────────────────

/** id записи — по блюду: два устройства, выбравшие одно, пишут одну запись. */
export function cookId(dishId: string): string {
  return `cook:${dishId}`
}

/** Запись списка недели. На месте надгробия оживает: id тот же. */
export function createCook(dishId: string, portions: number, at: string): CookPick {
  return { id: cookId(dishId), updatedAt: at, dishId, since: at, portions }
}

/** Живая и целая запись списка. Кривая — из файла или с сервера — как будто её нет. */
function isCookPick(record: SharedRecord): record is CookPick {
  if (record.deleted || !('dishId' in record)) return false
  const { id, dishId, since, portions } = record
  return (
    typeof dishId === 'string' &&
    id === cookId(dishId) &&
    typeof since === 'string' &&
    !Number.isNaN(Date.parse(since)) &&
    typeof portions === 'number' &&
    Number.isFinite(portions) &&
    portions > 0
  )
}

/**
 * Записи списка об одном живом блюде: поздний выбор первым. Их бывает
 * несколько, когда выбрали два блюда, а потом слили их в одно (Р-12).
 */
function picksOf(records: readonly SharedRecord[], dishes: ReadonlyMap<string, Dish>): Map<string, CookPick[]> {
  const found = new Map<string, CookPick[]>()
  for (const record of records) {
    if (!isCookPick(record)) continue
    const dish = liveDish(dishes, record.dishId)
    if (!dish || dish.deleted) continue
    found.set(dish.id, [...(found.get(dish.id) ?? []), record])
  }
  for (const list of found.values()) {
    list.sort((a, b) => Date.parse(b.since) - Date.parse(a.since) || a.id.localeCompare(b.id))
  }
  return found
}

/** Блюдо списка «На эту неделю». */
export type WeekDish = { dish: Dish; portions: number; since: string }

/**
 * Список «На эту неделю» на сегодня (Р-81), в порядке выбора. Ушли сами:
 * блюдо записали в еду после выбора — или с выбора прошло `COOK_KEEP_DAYS` дней.
 */
export function weekDishes(
  records: readonly SharedRecord[],
  intake: readonly Intake[],
  dishes: ReadonlyMap<string, Dish>,
  today: DateStr,
): WeekDish[] {
  const found: WeekDish[] = []
  for (const [id, [pick]] of picksOf(records, dishes)) {
    const dish = dishes.get(id)
    if (!pick || !dish) continue
    if (daysBetween(sinceDay(pick), today) >= COOK_KEEP_DAYS) continue
    if (intake.some((record) => eatenAfter(record, pick) && liveDish(dishes, record.dishId)?.id === id)) continue
    found.push({ dish, portions: pick.portions, since: pick.since })
  }
  return found.sort(
    (a, b) => Date.parse(a.since) - Date.parse(b.since) || a.dish.name.localeCompare(b.dish.name, 'ru'),
  )
}

/** День выбора по часам устройства. */
function sinceDay(pick: CookPick): DateStr {
  return toDateStr(new Date(pick.since))
}

/**
 * Еда после выбора: день еды позже дня выбора; в тот же день — если запись
 * заведена после него. Когда заведена, знает её id: `updatedAt` сдвинула бы
 * и правка съеденного до выбора. Прошлые дни, вписанные задним числом, не в счёт.
 */
function eatenAfter(record: Intake, pick: CookPick): boolean {
  if (record.deleted || !isDateStr(record.date)) return false
  const day = sinceDay(pick)
  if (record.date !== day) return record.date > day
  return (ulidTime(record.id) ?? Date.parse(record.updatedAt)) > Date.parse(pick.since)
}

/** Запись остаётся одна — под живым блюдом, прочие о нём же уходят надгробиями. */
function keepOne(picks: readonly CookPick[], next: CookPick): CookPick[] {
  return [next, ...picks.filter((pick) => pick.id !== next.id).map((pick) => ({ ...pick, deleted: true }))]
}

/** «На эту неделю» — что записать. */
export function pickCook(
  records: readonly SharedRecord[],
  dishes: ReadonlyMap<string, Dish>,
  dishId: string,
  portions: number,
  at: string,
): CookPick[] {
  return keepOne(picksOf(records, dishes).get(dishId) ?? [], createCook(dishId, portions, at))
}

/** Порции кнопкой: шаг — тот же, что у записи еды (`stepPortions`). День выбора прежний. */
export function stepCook(
  records: readonly SharedRecord[],
  dishes: ReadonlyMap<string, Dish>,
  dishId: string,
  direction: 1 | -1,
): CookPick[] {
  const picks = picksOf(records, dishes).get(dishId) ?? []
  const pick = picks[0]
  if (!pick) return []
  const portions = numberOf(stepPortions(formatNumber(pick.portions), direction)) ?? pick.portions
  return keepOne(picks, { ...pick, id: cookId(dishId), dishId, portions })
}

/** «Убрать» — надгробия всех записей об этом блюде. */
export function dropCook(
  records: readonly SharedRecord[],
  dishes: ReadonlyMap<string, Dish>,
  dishId: string,
): CookPick[] {
  return (picksOf(records, dishes).get(dishId) ?? []).map((pick) => ({ ...pick, deleted: true }))
}

// ─── Тексты ────────────────────────────────────────────────────────────────

/** Подходящих блюд нет. */
export const NO_IDEAS_TEXT = 'Пока нечего предложить: давних блюд нет'

/** Подходящие есть, но все уже выбраны. */
export const ALL_PICKED_TEXT = 'Все давние блюда уже в списке на эту неделю'

/** У блюда есть рецепт, а состава нет. */
export const NO_INGREDIENTS_TEXT = 'в покупки не попадёт: нет состава'

/** «14 ноября»; другой год — «14 ноября 2025». */
export function dayText(day: DateStr, today: DateStr): string {
  const text = formatDateLong(day)
  const year = ` ${day.slice(0, 4)}`
  return day.slice(0, 4) === today.slice(0, 4) ? text.slice(0, -year.length) : text
}

/** Перенос строки не разрывает дату и не отрывает звезду от числа. */
const unbroken = (text: string) => text.replace(/ /g, ' ')

/** «последний раз 14 ноября · в 18 днях · ★ 4,5 (6)»; не ели — «ещё не ели». */
export function cookDishText({ last, days, rating }: CookDish, today: DateStr): string {
  if (last === undefined) return 'ещё не ели'
  const parts = [`последний раз ${unbroken(dayText(last, today))}`, unbroken(daysIn(days))]
  if (rating) parts.push(unbroken(dishRatingShort(rating)))
  return parts.join(' · ')
}

/** «в 18 днях», «в 21 дне». */
export function daysIn(count: number): string {
  return `в ${count} ${plural(count, ['дне', 'днях', 'днях'])}`
}

/** «12 блюд без состава и рецепта здесь не видны». */
export function hiddenText(count: number): string {
  return `${count} ${plural(count, FORMS.dish)} без состава и рецепта здесь не ${plural(count, ['видно', 'видны', 'видны'])}`
}
