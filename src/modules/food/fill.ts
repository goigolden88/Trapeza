/**
 * «Заполнить с ИИ» (Р-79): чего не хватает блюдам и список для запроса к ИИ.
 *
 * Приложение ИИ не зовёт: текст носит человек. Правила ответа — те же, что
 * у «Импорта записей», их собирает `registry.ts`; здесь — кого спросить,
 * в каком порядке и что сказать о каждом блюде. Блюда в архиве и удалённые
 * не просятся; состав `[]` — «не готовится дома» — заполнен (Р-66). Рецепт
 * просится по составу и только у того, что готовят дома (Р-90).
 *
 * Чистые функции, без React и без базы.
 */

import { plural } from '../../shared/core/dates.ts'
import type { Category, Dish, Intake } from '../../app/model.ts'
import { activeCategories, activeDishes } from './catalog.ts'
import { COOK_MIN_PRODUCTS, hasRecipe } from './cook.ts'
import { dishFacts } from './forms.ts'
import { ingredientText } from './ingredients.ts'
import { portionKcal } from './kcal.ts'
import { FORMS } from './labels.ts'
import { RECIPE_PARTS } from './recipe.ts'

/** Что можно дописать одним заходом. */
export type FillPart = 'kcal' | 'ingredients' | 'category' | 'recipe'

/** Порядок — чипов, заголовка и запроса; `of` — «калорий — у 23 блюд». */
export const FILL_PARTS: readonly { part: FillPart; label: string; of: string }[] = [
  { part: 'kcal', label: 'Калории', of: 'калорий' },
  { part: 'ingredients', label: 'Состав', of: 'состава' },
  { part: 'category', label: 'Категория', of: 'категории' },
  { part: 'recipe', label: 'Рецепт', of: 'рецепта' },
]

/** Сколько блюд в одном запросе: длинный ответ ИИ обрывает или делит на части. */
export const FILL_LIMIT = 40

/** То же, когда просят и рецепты: каждый — десятки строк ответа (Р-90). */
export const FILL_RECIPE_LIMIT = 10

/** Параметр адреса «Блюд»: блок открыт, и в нём выбрана эта часть (Р-90). */
export const FILL_PARAM = 'fill'

/** Сюда ведут «Что приготовить» и «Покупки»: блюдам не хватает состава. */
export const FILL_INGREDIENTS_PATH = `/dishes?${FILL_PARAM}=${'ingredients' satisfies FillPart}`

/** Часть из адреса; нет или чужая — null. */
export function fillPartOf(param: string | null): FillPart | null {
  return FILL_PARTS.find((each) => each.part === param)?.part ?? null
}

export type FillData = {
  categories: readonly Category[]
  dishes: readonly Dish[]
  intake: readonly Intake[]
}

const LACKS: { readonly [P in FillPart]: (dish: Dish) => boolean } = {
  kcal: (dish) => portionKcal(dish) === null,
  ingredients: (dish) => dish.ingredients === undefined,
  category: (dish) => !dish.categoryId,
  // Порог — тот же, по которому «Что приготовить» отличает блюдо от яблока (Р-81).
  recipe: (dish) => !hasRecipe(dish) && (dish.ingredients?.length ?? 0) >= COOK_MIN_PRODUCTS,
}

/** Чего не хватает и у скольких блюд; хватает всем — строки нет. */
export type FillGap = { part: FillPart; count: number }

export function fillGaps({ categories, dishes }: Pick<FillData, 'categories' | 'dishes'>): FillGap[] {
  const active = activeDishes(dishes)
  // Своих категорий нет — выбирать ИИ не из чего, а новых он не заводит.
  const choosable = activeCategories(categories).length > 0
  return FILL_PARTS.map(({ part }) => ({
    part,
    count: part === 'category' && !choosable ? 0 : active.filter(LACKS[part]).length,
  })).filter((gap) => gap.count > 0)
}

/** Заголовок блока: «калорий — у 23 блюд, состава — у 12». */
export function fillGapsText(gaps: readonly FillGap[]): string {
  return gaps
    .map(({ part, count }, index) => {
      const of = FILL_PARTS.find((each) => each.part === part)?.of ?? ''
      return `${of} — у ${count}${index === 0 ? ` ${plural(count, FORMS.dishOf)}` : ''}`
    })
    .join(', ')
}

/**
 * Что дописывать: выбранное человеком из того, чего ещё не хватает. Не
 * выбирал или выбранное уже заполнено — первое из недостающего, то есть
 * калории, пока их не хватает. Снял всё сам — пусто.
 */
export function chosenParts(picked: readonly FillPart[] | null, gaps: readonly FillGap[]): FillPart[] {
  const parts = gaps.map((gap) => gap.part)
  const chosen = parts.filter((part) => picked?.includes(part))
  return chosen.length > 0 || picked?.length === 0 ? chosen : parts.slice(0, 1)
}

/** Блюда одного захода: первыми — те, что ели в большее число дней, дальше по названию. */
export function fillBatch(data: FillData, parts: readonly FillPart[]): { dishes: Dish[]; rest: number } {
  const days = new Map<string, Set<string>>()
  for (const record of data.intake) {
    if (record.deleted) continue
    const own = days.get(record.dishId) ?? new Set()
    own.add(record.date)
    days.set(record.dishId, own)
  }
  const eaten = (dish: Dish) => days.get(dish.id)?.size ?? 0
  // `activeDishes` уже по названию, а сортировка порядок равных не меняет.
  const found = activeDishes(data.dishes)
    .filter((dish) => parts.some((part) => LACKS[part](dish)))
    .sort((a, b) => eaten(b) - eaten(a))
  const limit = parts.includes('recipe') ? FILL_RECIPE_LIMIT : FILL_LIMIT
  return { dishes: found.slice(0, limit), rest: Math.max(0, found.length - limit) }
}

/** Поля файла импорта, которых не хватает блюду, чтобы калории стали известны. */
function kcalFields(dish: Dish): string {
  if (dish.kcal100 !== undefined) return '"portionGrams"'
  return dish.portionGrams !== undefined ? '"kcal100"' : '"portionGrams" и "kcal100"'
}

function dishLine(dish: Dish, parts: readonly FillPart[], categories: readonly Category[]): string {
  const fields = parts
    .filter((part) => LACKS[part](dish))
    .map((part) => (part === 'kcal' ? kcalFields(dish) : `"${part}"`))
  const category = categories.find((each) => each.id === dish.categoryId && !each.deleted)
  // Состав — только тому, у кого просят рецепт: по нему рецепт и пишется.
  const products =
    parts.includes('recipe') && LACKS.recipe(dish) ? (dish.ingredients ?? []).map(ingredientText).join('; ') : ''
  const known = [
    dishFacts(dish),
    category ? `категория «${category.name}»` : '',
    products ? `состав на одну порцию: ${products}` : '',
  ].filter(Boolean)
  // Название — как в JSON: кавычки внутри него ответа не ломают.
  return `- ${JSON.stringify(dish.name)} — ${fields.join(', ')}${known.length > 0 ? `; известно: ${known.join(' · ')}` : ''}`
}

/** Хвост запроса, после «Мои данные:» — что сделать и список блюд. */
export function fillRequest(
  dishes: readonly Dish[],
  parts: readonly FillPart[],
  categories: readonly Category[],
): string {
  const own = activeCategories(categories).map((category) => `«${category.name}»`)
  const rules = [
    'на каждое блюдо списка — одна запись; "name" — слово в слово как в списке, иначе приложение блюдо не узнает;',
    'в записи — "name" и только те поля, что названы у блюда; других блюд и разделов не добавляй;',
    ...(parts.includes('kcal')
      ? [
          'калорийность и порцию оцени: типичные значения для такого блюда. Ноль — тоже ответ: вода, чай без ' +
            'сахара. Граммы не подходят — вместо "portionGrams" и "kcal100" напиши одно "kcalPortion";',
        ]
      : []),
    ...(parts.includes('ingredients') ? ['состав оцени так, как сказано выше у поля "ingredients";'] : []),
    ...(parts.includes('category')
      ? [`"category" — только из моих категорий: ${own.join(', ')}. Новых не придумывай; ни одна не подходит — не пиши;`]
      : []),
    ...(parts.includes('recipe')
      ? [
          `рецепт — по составу, который назван у блюда, и на одну порцию: «${RECIPE_PARTS[0]} 1», продукты и ` +
            'количество — те же, других, кроме воды, не добавляй. Вид — как сказано выше у поля "recipe";',
        ]
      : []),
    'весь ответ — одним блоком JSON, не деля на части.',
  ]
  return [
    'Это блюда, которые уже есть в приложении, и поля, которых у них не хватает. Пришли раздел "dishes":',
    ...rules.map((rule) => `- ${rule}`),
    '',
    `Список — ${dishes.length} ${plural(dishes.length, FORMS.dish)}:`,
    '',
    ...dishes.map((dish) => dishLine(dish, parts, categories)),
  ].join('\n')
}
