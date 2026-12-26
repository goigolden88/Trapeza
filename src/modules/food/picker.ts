/**
 * Выбор блюда в приёме (Р-26): «Частые» сверху, дальше все блюда по
 * категориям; поиск — найденное под названиями категорий.
 *
 * Чистые функции. Порядок внутри — частота Р-17 от просматриваемого дня.
 */

import type { DateStr } from '../../shared/core/dates.ts'
import type { Category, Dish, Intake, Meal } from '../../app/model.ts'
import { sortCategories } from './catalog.ts'
import { cleanName, findByName, normName } from './names.ts'
import { byFrequency, mealFrequency } from './repeat.ts'

/** Сколько блюд в «Частых» — два ряда кнопок на телефоне. */
export const FREQUENT_MAX = 8

/** Блюда одной категории в выборе. `id` null — «Без категории». */
export type PickSection = { id: string | null; name: string; dishes: Dish[] }

export const LOOSE_NAME = 'Без категории'

/**
 * «Частые» (Р-26, Р-88): блюда, бывшие в этом приёме до дня, не больше
 * `FREQUENT_MAX`. Сначала — бывшие за окно Р-17, свободное место — бывшим
 * раньше: этот порядок уже даёт `byFrequency`.
 */
export function frequentDishes(
  live: readonly Dish[],
  intake: readonly Intake[],
  meal: Meal,
  day: DateStr,
  max: number = FREQUENT_MAX,
): Dish[] {
  const { all } = mealFrequency(intake, meal, day)
  return byFrequency(live, intake, meal, day)
    .filter((dish) => all.has(dish.id))
    .slice(0, max)
}

/**
 * Блюда по категориям (Р-26): категории — в ручном порядке, архивные на
 * своём месте, без блюд — не показываются; внутри — по частоте. Блюда без
 * категории или с пропавшей — «Без категории», последними.
 */
export function pickSections(
  live: readonly Dish[],
  categories: readonly Category[],
  intake: readonly Intake[],
  meal: Meal,
  day: DateStr,
): PickSection[] {
  const ordered = byFrequency(live, intake, meal, day)
  const sections: PickSection[] = sortCategories(categories).map((category) => ({
    id: category.id,
    name: category.name,
    dishes: ordered.filter((dish) => dish.categoryId === category.id),
  }))
  const known = new Set(sections.map((section) => section.id))
  sections.push({
    id: null,
    name: LOOSE_NAME,
    dishes: ordered.filter((dish) => dish.categoryId === undefined || !known.has(dish.categoryId)),
  })
  return sections.filter((section) => section.dishes.length > 0)
}

/** Поиск (Р-26): найденное — теми же разделами; регистр, «ё» и пробелы не в счёт. */
export function searchSections(sections: readonly PickSection[], query: string): PickSection[] {
  const key = normName(query)
  if (!key) return [...sections]
  return sections
    .map((section) => ({ ...section, dishes: section.dishes.filter((dish) => normName(dish.name).includes(key)) }))
    .filter((section) => section.dishes.length > 0)
}

/**
 * Новое блюдо из поиска (Р-36, Р-84): блюда с точно таким названием нет —
 * завести его и записать, даже если нашлись похожие: «Рис» и «Рис с овощами» —
 * разные блюда. Блюдо с таким названием лежит в архиве — вернуть его, а не
 * заводить второе (Р-12). Точное есть или запрос пуст — ничего.
 */
export type NewDishOffer = { kind: 'create'; name: string } | { kind: 'restore'; dish: Dish } | null

export function newDishOffer(query: string, dishes: readonly Dish[]): NewDishOffer {
  const name = cleanName(query)
  if (!name) return null
  // Сначала неархивные: двойник в архиве не должен заслонить живое блюдо.
  if (findByName(dishes.filter((dish) => !dish.archived), name)) return null
  const archived = findByName(dishes, name)
  return archived ? { kind: 'restore', dish: archived } : { kind: 'create', name }
}

/**
 * Набрано название нового блюда, а не поиск (Р-95): ни одно блюдо из разделов
 * не подошло. Такое держит день после полуночи (Р-94); нашлось хоть одно —
 * искали, терять нечего.
 */
export function namesNewDish(query: string, sections: readonly PickSection[]): boolean {
  return normName(query) !== '' && searchSections(sections, query).length === 0
}

/** Сколько блюд в разделах. */
export function sectionsSize(sections: readonly PickSection[]): number {
  return sections.reduce((sum, section) => sum + section.dishes.length, 0)
}
