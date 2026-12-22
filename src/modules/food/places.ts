/**
 * Место у записи еды (Р-70): где ели, подсказка прежних мест в форме
 * и вкладка «Кафе» — место → блюда со средней по записям этого места.
 *
 * Справочника мест нет: список собирается из записей. Чистые функции,
 * без React и без базы.
 */

import { isDateStr, plural } from '../../shared/core/dates.ts'
import type { Dish, Intake, Meal } from '../../app/model.ts'
import { FORMS } from './labels.ts'
import { cleanName, normName } from './names.ts'
import { dishRatings, placeRatingText, type DishRating } from './rating.ts'
import { liveDish } from './weekdays.ts'

/** Сколько мест подсказывать под полем «Где», не больше. */
export const PLACE_HINTS = 6

/** Средняя от стольких звёзд — «брать». */
export const TAKE_FROM = 4

/** Средняя до стольких звёзд включительно — «не брать». */
export const SKIP_TO = 2

/** Ярлыки блюда на «Кафе». */
export const TAKE = 'брать'
export const SKIP = 'не брать'

/** Имя блюда, которого в справочнике больше нет. */
const DELETED_DISH = 'Блюдо удалено'

/**
 * Место записи, если оно законно: непустой текст, без лишних пробелов.
 * Другое — пришло синхронизацией или из файла — как нет места.
 */
export function placeOf(record: Pick<Intake, 'place'>): string | undefined {
  const value: unknown = record.place
  return typeof value === 'string' ? cleanName(value) || undefined : undefined
}

/** Одно место: все живые записи с ним, как бы оно ни было написано. */
export type Place = {
  /** название по правилу `normName`: регистр, пробелы и «ё» не в счёт */
  key: string
  /** написание из самой поздней записи */
  name: string
  /** в скольких днях */
  days: number
  /** последний день; у записей с кривой датой — пусто */
  last: string
  records: Intake[]
}

/** День записи для сравнения; кривая дата — раньше любой настоящей. */
function dayOf(record: Intake): string {
  return isDateStr(record.date) ? record.date : ''
}

/** Позднее ли запись: по дню, при равенстве — по правке, дальше — по id, чтобы на всех устройствах вышло одно. */
function isLater(a: Intake, b: Intake): boolean {
  const order =
    dayOf(a).localeCompare(dayOf(b)) || a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id)
  return order > 0
}

/**
 * Места из живых записей. Порядок один для подсказок и для «Кафе»: по числу
 * дней с этим местом, при равенстве — по последнему дню, затем по названию.
 */
export function placesOf(intake: readonly Intake[]): Place[] {
  const byKey = new Map<string, Intake[]>()
  for (const record of intake) {
    if (record.deleted) continue
    const name = placeOf(record)
    if (name === undefined) continue
    const key = normName(name)
    const list = byKey.get(key)
    if (list) list.push(record)
    else byKey.set(key, [record])
  }
  return [...byKey]
    .map(([key, records]): Place => {
      const latest = records.reduce((found, record) => (isLater(record, found) ? record : found))
      return {
        key,
        name: placeOf(latest) ?? key,
        days: new Set(records.map((record) => record.date)).size,
        last: dayOf(latest),
        records,
      }
    })
    .sort((a, b) => b.days - a.days || b.last.localeCompare(a.last) || a.name.localeCompare(b.name, 'ru'))
}

/** Место записи на экран — написанием самой поздней записи этого места. Нет места — пусто. */
export function placeText(record: Pick<Intake, 'place'>, places: readonly Place[]): string {
  const name = placeOf(record)
  if (name === undefined) return ''
  const key = normName(name)
  return places.find((place) => place.key === key)?.name ?? name
}

/**
 * Подсказки под полем «Где»: первым — место другой записи того же приёма
 * того же дня, дальше — в порядке `placesOf`; не больше `PLACE_HINTS`.
 * `typed` — набранное: остаются места, в которых оно есть.
 */
export function placeHints(
  places: readonly Place[],
  at: { id: string; date: string; meal: Meal },
  typed: string,
): string[] {
  const query = normName(typed)
  const found = places.filter((place) => place.key.includes(query))
  const here = (place: Place) =>
    place.records.some((record) => record.id !== at.id && record.date === at.date && record.meal === at.meal)
  return [...found.filter(here), ...found.filter((place) => !here(place))].slice(0, PLACE_HINTS).map((place) => place.name)
}

/** Блюдо в одном месте. */
export type PlaceDish = {
  dishId: string
  name: string
  /** живых записей блюда в этом месте */
  records: number
  /** средняя по записям этого места; оценок нет — нет */
  rating?: DishRating
}

/**
 * Блюда места: с оценкой — от высокой средней к низкой, при равенстве — где
 * оценок больше, затем по названию; без оценок — внизу. Запись слитого
 * блюда — под оставшимся (Р-12), блюдо в архиве — как есть.
 */
export function placeDishes(place: Place, dishes: readonly Dish[]): PlaceDish[] {
  const byId = new Map(dishes.map((dish) => [dish.id, dish]))
  const ratings = dishRatings(place.records, dishes)
  const found = new Map<string, PlaceDish>()
  for (const record of place.records) {
    const dish = liveDish(byId, record.dishId)
    // Тот же id, что у `dishRatings`: блюда нет вовсе — id записи.
    const dishId = dish?.id ?? record.dishId
    const entry = found.get(dishId)
    if (entry) {
      entry.records += 1
      continue
    }
    const rating = ratings.get(dishId)
    found.set(dishId, {
      dishId,
      name: dish && !dish.deleted ? dish.name : DELETED_DISH,
      records: 1,
      ...(rating ? { rating } : {}),
    })
  }
  return [...found.values()].sort(
    (a, b) =>
      // Без оценок — ниже любой средней: она не меньше единицы.
      (b.rating?.average ?? 0) - (a.rating?.average ?? 0) ||
      (b.rating?.rated ?? 0) - (a.rating?.rated ?? 0) ||
      a.name.localeCompare(b.name, 'ru'),
  )
}

/**
 * Ярлык блюда в этом месте. Сравнивается средняя, округлённая до десятой, —
 * та же, что на экране: «4,0» — всегда «брать». Между порогами и без оценок — пусто.
 */
export function placeVerdict(dish: Pick<PlaceDish, 'rating'>): string {
  if (!dish.rating) return ''
  if (dish.rating.average >= TAKE_FROM) return TAKE
  return dish.rating.average <= SKIP_TO ? SKIP : ''
}

/** «3 записи» — сводка места. */
export function placeSummary(place: Place): string {
  return recordsText(place.records.length)
}

/** Строка под блюдом: «★ 4,5 — по 2 записям из 3» или «без оценки · 2 записи». */
export function placeDishText(dish: PlaceDish): string {
  return dish.rating ? placeRatingText(dish.rating) : `без оценки · ${recordsText(dish.records)}`
}

function recordsText(count: number): string {
  return `${count} ${plural(count, FORMS.record)}`
}
