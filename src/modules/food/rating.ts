/**
 * Оценка еды звёздами (Р-65): у записи — как съелось в этот раз, у блюда —
 * средняя по разам с основанием (Р-01).
 *
 * Чистые функции, без React и без базы. Числа в текстах — из констант
 * (CLAUDE.md, «Правила интерфейса»).
 */

import { plural } from '../../shared/core/dates.ts'
import type { Dish, Intake } from '../../app/model.ts'
import { liveDish } from './weekdays.ts'

/** Звёзд в оценке: целое от одной до стольких. */
export const RATING_MAX = 5

/** Звёзды по порядку: 1, 2, … `RATING_MAX` — кнопки формы. */
export const RATING_STARS: readonly number[] = Array.from({ length: RATING_MAX }, (_, index) => index + 1)

/** Звезда выбранная и пустая. */
export const STAR_ON = '★'
export const STAR_OFF = '☆'

/** «по 1 записи», «по 2 записям», «по 5 записям». */
const RECORDS_BY: [string, string, string] = ['записи', 'записям', 'записям']

/**
 * Оценка записи, если она законна: целое от 1 до `RATING_MAX`. Другое —
 * пришло синхронизацией или из файла — как нет оценки: не показывается
 * и в среднюю не идёт.
 */
export function ratingOf(record: Pick<Intake, 'rating'>): number | undefined {
  const value: unknown = record.rating
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= RATING_MAX ? value : undefined
}

/**
 * Тап по звезде в форме: поставить её; тап по уже выбранной — снять оценку.
 * `current` — что стоит в форме, `undefined` — ничего.
 */
export function tapStar(current: number | undefined, star: number): number | undefined {
  return current === star ? undefined : star
}

/** Запись после тапа по звезде: с новой оценкой или без неё (Р-84). */
export function rateRecord(record: Intake, star: number): Intake {
  const next: Intake = { ...record }
  const rating = tapStar(ratingOf(record), star)
  if (rating === undefined) delete next.rating
  else next.rating = rating
  return next
}

/** Оценка в строке записи: «★4». Нет или кривая — пусто. */
export function ratingText(record: Pick<Intake, 'rating'>): string {
  const rating = ratingOf(record)
  return rating === undefined ? '' : `${STAR_ON}${rating}`
}

/** Средняя оценка блюда с основанием. */
export type DishRating = {
  /** средняя, округлена до одной цифры после запятой */
  average: number
  /** живых записей блюда с оценкой */
  rated: number
  /** живых записей блюда всего */
  records: number
}

/**
 * Средние оценки блюд (Р-65): id живого блюда → средняя по его живым записям
 * с законной оценкой. Запись слитого блюда (Р-12) считается под живым.
 * Блюда без оценок в ответе нет.
 */
export function dishRatings(intake: readonly Intake[], dishes: readonly Dish[]): Map<string, DishRating> {
  const byId = new Map(dishes.map((dish) => [dish.id, dish]))
  const tally = new Map<string, { sum: number; rated: number; records: number }>()
  for (const record of intake) {
    if (record.deleted) continue
    const id = liveDish(byId, record.dishId)?.id ?? record.dishId
    const entry = tally.get(id) ?? { sum: 0, rated: 0, records: 0 }
    entry.records += 1
    const rating = ratingOf(record)
    if (rating !== undefined) {
      entry.sum += rating
      entry.rated += 1
    }
    tally.set(id, entry)
  }
  const found = new Map<string, DishRating>()
  for (const [id, entry] of tally) {
    if (entry.rated === 0) continue
    // От целых: сумма ×10 делится без хвостов двоичной дроби.
    const average = Math.round((entry.sum * 10) / entry.rated) / 10
    found.set(id, { average, rated: entry.rated, records: entry.records })
  }
  return found
}

/** Средняя одной цифрой после запятой: `4.2` → «4,2», `4` → «4,0». */
function averageText(average: number): string {
  return average.toFixed(1).replace('.', ',')
}

/** В строке блюда: «★ 4,2 (5)» — средняя и по скольким оценкам. */
export function dishRatingShort(rating: DishRating): string {
  return `${STAR_ON} ${averageText(rating.average)} (${rating.rated})`
}

/** «по 5 записям из 12» — основание средней (Р-01). */
function basisText(rating: DishRating): string {
  return `по ${rating.rated} ${plural(rating.rated, RECORDS_BY)} из ${rating.records}`
}

/** В карточке блюда: «Оценка 4,2 из 5 — по 5 записям из 12». */
export function dishRatingLong(rating: DishRating): string {
  return `Оценка ${averageText(rating.average)} из ${RATING_MAX} — ${basisText(rating)}`
}

/** На «Кафе» — средняя блюда в одном месте: «★ 4,5 — по 2 записям из 3» (Р-70). */
export function placeRatingText(rating: DishRating): string {
  return `${STAR_ON} ${averageText(rating.average)} — ${basisText(rating)}`
}
