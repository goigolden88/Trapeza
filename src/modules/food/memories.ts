/**
 * «В этот день» (Р-87): что из еды стоит вспомнить — где ели и что понравилось.
 *
 * Лента для этого не годится: её строка — весь день, а «каша, суп, компот»
 * каждый день — шум. Вспоминается то, что человек отметил сам: место (Р-70)
 * или пять звёзд (Р-65), — и только непривычное. Какие дни показать, решает
 * ядро (`onThisDay`, Я-57 «FamilyCore»); здесь — строки за все дни.
 *
 * Чистые функции, без React и без базы.
 */

import { addDays, isDateStr, type DateStr } from '../../shared/core/dates.ts'
import type { FeedItem } from '../../shared/core/feed.ts'
import type { Dish, Intake, StoreRecord } from '../../app/model.ts'
import { dayLink, MISSING_DISH } from './feed.ts'
import { MEAL_NAMES, MEALS } from './labels.ts'
import { normName } from './names.ts'
import { placeOf, placesOf } from './places.ts'
import { RATING_MAX, ratingOf, ratingText } from './rating.ts'
import { liveDish } from './weekdays.ts'

/** Привычное ли место или блюдо, судят по стольким дням, считая сам день. */
export const HABIT_WINDOW_DAYS = 30

/** Встретилось в стольких днях окна или больше — привычное: не вспоминается. */
export const HABIT_DAYS = 4

/** Из чего собираются воспоминания. */
export type MemoryData = { readonly [S in 'intake' | 'dishes']: readonly StoreRecord[S][] }

/** Дни места или блюда, когда оно не привычное: в окне до дня включительно встретилось реже `HABIT_DAYS`. */
function rareDays(records: readonly Intake[]): DateStr[] {
  const dates = [...new Set(records.map((record) => record.date))].sort()
  return dates.filter((date, index) => {
    // День, с которым набирается `HABIT_DAYS`: нет его или он раньше окна — ещё не привычка.
    const start = dates[index + 1 - HABIT_DAYS]
    return start === undefined || start < addDays(date, 1 - HABIT_WINDOW_DAYS)
  })
}

/** «Плов ★5», «Чай». Блюдо из надгробия — своим последним именем. */
function dishText(record: Intake, dishes: ReadonlyMap<string, Dish>): string {
  return [dishes.get(record.dishId)?.name ?? MISSING_DISH, ratingText(record)].filter(Boolean).join(' ')
}

/**
 * Строки «В этот день» — той же формы, что `feedItems` реестра. Место — одной
 * строкой за день, под ним что там ели, со звёздами; блюдо на `RATING_MAX`
 * без места — строкой, под ним приём.
 */
export function memories(data: MemoryData, today: DateStr): FeedItem[] {
  const dishes = new Map(data.dishes.map((dish) => [dish.id, dish]))
  // По приёмам дня, внутри — в порядке записи: так блюда и встанут в строку.
  const eaten = data.intake
    .filter((record) => !record.deleted && isDateStr(record.date))
    .sort((a, b) => MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal) || a.id.localeCompare(b.id))

  const atPlaces = placesOf(eaten).flatMap((place) => {
    const here = eaten.filter((record) => normName(placeOf(record) ?? '') === place.key)
    return rareDays(here).map((date): FeedItem => {
      const texts = here.filter((record) => record.date === date).map((record) => dishText(record, dishes))
      return {
        kind: 'intake',
        id: `place:${date}:${place.key}`,
        date,
        title: place.name,
        // Одно и то же с той же оценкой — один раз: «Чай», а не «Чай, Чай».
        detail: [...new Set(texts)].join(', '),
        link: dayLink(date, today),
      }
    })
  })

  // Слитое блюдо — под живым (Р-12): привычное считается вместе.
  const byDish = new Map<string, Intake[]>()
  for (const record of eaten) {
    const id = liveDish(dishes, record.dishId)?.id ?? record.dishId
    const list = byDish.get(id)
    if (list) list.push(record)
    else byDish.set(id, [record])
  }
  const loved = [...byDish].flatMap(([id, records]) =>
    rareDays(records).flatMap((date): FeedItem[] => {
      const best = records.filter(
        (record) => record.date === date && placeOf(record) === undefined && ratingOf(record) === RATING_MAX,
      )
      const first = best[0]
      if (!first) return []
      return [
        {
          kind: 'intake',
          id: `dish:${date}:${id}`,
          date,
          title: dishText(first, dishes),
          detail: [...new Set(best.map((record) => MEAL_NAMES[record.meal]))].filter(Boolean).join(', '),
          link: dayLink(date, today),
        },
      ]
    }),
  )

  return [...atPlaces, ...loved]
}
