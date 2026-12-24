/**
 * Подписи «Недавно удалённого» (Я-54 «FamilyCore») — по хранилищам.
 * null — показывать незачем: такая запись уже есть живой.
 */

import type { DeletedRows } from './shared/core/deleted.ts'
import { formatDateLoose } from './shared/core/dates.ts'
import type { StoreRecord } from './app/model.ts'
import { MISSING_DISH } from './modules/food/feed.ts'
import { MEAL_NAMES } from './modules/food/labels.ts'
import { normName } from './modules/food/names.ts'

type Named = { name: string; deleted?: boolean }

const taken = (list: readonly Named[], name: string) =>
  list.some((each) => !each.deleted && normName(each.name) === normName(name))

export const deletedRows: DeletedRows<StoreRecord> = {
  categories: (each, data) => (taken(data.categories, each.name) ? null : `Категория: ${each.name}`),
  dishes: (each, data) => (taken(data.dishes, each.name) ? null : `Блюдо: ${each.name}`),
  templates: (each) => `Шаблон: ${each.name}`,
  norms: (each) => `Норма: ${each.name}`,
  intake: (each, data) =>
    `${MEAL_NAMES[each.meal]}, ${formatDateLoose(each.date)}: ${data.dishes.find((dish) => dish.id === each.dishId)?.name ?? MISSING_DISH}`,
  // Настройки, блюда на неделю и отметки «Не было»: снимаются и ставятся одним тапом, часто — сами.
  meals: null,
  skips: null,
}
