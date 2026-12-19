/**
 * Состав блюда — продукты с количеством на одну порцию (Р-66).
 *
 * Единицы и отделы магазина — константы с подписями здесь: из них собираются
 * и промпт импорта, и разбор, и подписи на экране. Буквами в разметке они
 * не пишутся — поменяется список, поменяется в одном месте.
 *
 * Чистые функции, без React и без базы. Калорийность из состава не считается
 * (Р-39 в силе).
 */

import { absent, numberOf, shown, textOf } from '../../shared/core/importing.ts'
import type { Aisle, Ingredient, Unit } from '../../app/model.ts'
import { formatNumber } from './labels.ts'
import { cleanName, normName } from './names.ts'

/** Единицы состава по порядку. */
export const UNITS: readonly Unit[] = ['g', 'ml', 'pcs']

export const UNIT_NAMES: { readonly [U in Unit]: string } = {
  g: 'г',
  ml: 'мл',
  pcs: 'шт',
}

/** Отделы магазина в порядке обхода (Р-66). «Прочее» — последним: туда всё, что без отдела. */
export const AISLES: readonly Aisle[] = [
  'produce',
  'meat',
  'dairy',
  'grocery',
  'bakery',
  'frozen',
  'drinks',
  'sweets',
  'other',
]

export const AISLE_NAMES: { readonly [A in Aisle]: string } = {
  produce: 'Овощи и фрукты',
  meat: 'Мясо и рыба',
  dairy: 'Молочное и яйца',
  grocery: 'Бакалея',
  bakery: 'Хлеб и выпечка',
  frozen: 'Заморозка',
  drinks: 'Напитки',
  sweets: 'Сладкое',
  other: 'Прочее',
}

/** Отдел, когда он не указан (Р-66). */
export const DEFAULT_AISLE: Aisle = 'other'

/** Подпись строки состава без количества. */
export const TO_TASTE = 'по вкусу'

/** Состав `[]` словами (Р-66). */
export const NOT_AT_HOME = 'Не готовится дома — в покупки не входит'

/** Склонения — «3 продукта». */
export const PRODUCT_FORMS: [string, string, string] = ['продукт', 'продукта', 'продуктов']

/** Единицы словами для промпта и отказов: «г, мл, шт». */
export const UNIT_LIST = UNITS.map((unit) => UNIT_NAMES[unit]).join(', ')

/** Отделы словами для промпта: «Овощи и фрукты», «Мясо и рыба», … */
export const AISLE_LIST = AISLES.map((aisle) => `«${AISLE_NAMES[aisle]}»`).join(', ')

/** Единица: подпись по-русски или код, регистр не в счёт. Чужая — null. */
export function unitOf(value: unknown): Unit | null {
  const text = textOf(value)?.toLocaleLowerCase('ru')
  if (!text) return null
  return UNITS.find((unit) => unit === text || UNIT_NAMES[unit] === text) ?? null
}

/** Отдел: подпись по-русски или код, регистр и «ё» не в счёт. Чужой — null. */
export function aisleOf(value: unknown): Aisle | null {
  const text = textOf(value)
  if (!text) return null
  const key = normName(text)
  return AISLES.find((aisle) => aisle === key || normName(AISLE_NAMES[aisle]) === key) ?? null
}

/** Разобранный состав: строки и заметки о том, что поправлено. */
export type ReadIngredients = { ingredients: Ingredient[]; notes: string[] } | { problem: string }

/**
 * Состав из файла импорта. Первая кривая строка — отказ блюду целиком
 * с причиной: «состав, строка 3 — единица «кг» — не из г, мл, шт».
 * Отдел не из списка — не отказ, а «Прочее» с заметкой (Р-66).
 * Пустой список законен: блюдо не готовят дома.
 */
export function readIngredients(value: unknown): ReadIngredients {
  if (!Array.isArray(value)) return { problem: `состав «${shown(value)}» — не список` }

  const ingredients: Ingredient[] = []
  const notes: string[] = []
  for (const [index, raw] of value.entries()) {
    const where = `состав, строка ${index + 1}`
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { problem: `${where} — не объект с полями` }
    }
    const row = raw as Record<string, unknown>

    const product = textOf(row.product)
    if (!product) {
      return {
        problem: absent(row.product)
          ? `${where} — нет продукта ("product")`
          : `${where} — продукт «${shown(row.product)}» — не текст`,
      }
    }

    let amount: number | undefined
    if (!absent(row.amount)) {
      const number = numberOf(row.amount)
      if (number === null || number <= 0) {
        return { problem: `${where} — количество «${shown(row.amount)}» — не число больше нуля` }
      }
      amount = number
    }

    let unit: Unit | undefined
    if (!absent(row.unit)) {
      const read = unitOf(row.unit)
      if (!read) return { problem: `${where} — единица «${shown(row.unit)}» — не из ${UNIT_LIST}` }
      unit = read
    }
    if (amount !== undefined && unit === undefined) {
      return { problem: `${where} — количество без единицы (${UNIT_LIST})` }
    }

    let aisle: Aisle | undefined
    if (!absent(row.aisle)) {
      if (!textOf(row.aisle)) return { problem: `${where} — отдел «${shown(row.aisle)}» — не текст` }
      const read = aisleOf(row.aisle)
      if (read) aisle = read
      else {
        aisle = DEFAULT_AISLE
        notes.push(`${where} — отдел «${shown(row.aisle)}» не из списка, записан в «${AISLE_NAMES[DEFAULT_AISLE]}»`)
      }
    }

    const ingredient: Ingredient = { product: cleanName(product) }
    // Без количества единица ничего не меряет: «по вкусу» остаётся без неё.
    if (amount !== undefined && unit !== undefined) {
      ingredient.amount = amount
      ingredient.unit = unit
    }
    if (aisle !== undefined) ingredient.aisle = aisle
    ingredients.push(ingredient)
  }
  return { ingredients, notes }
}

/** Количество строки: «80 г», «1,5 шт», «по вкусу». */
export function amountText(ingredient: Ingredient): string {
  if (ingredient.amount === undefined || ingredient.unit === undefined) return TO_TASTE
  return `${formatNumber(ingredient.amount)} ${UNIT_NAMES[ingredient.unit]}`
}

/** Строка состава: «Гречка — 80 г», «Соль — по вкусу». */
export function ingredientText(ingredient: Ingredient): string {
  return `${ingredient.product} — ${amountText(ingredient)}`
}

/** Отдел строки словами; не указан — «Прочее». */
export function aisleName(ingredient: Ingredient): string {
  return AISLE_NAMES[ingredient.aisle ?? DEFAULT_AISLE]
}
