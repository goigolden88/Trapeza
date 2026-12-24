/**
 * «Как обычно?» (Р-29): о каких приёмах спросить при открытии и что
 * предложить. О пропуске судит и напоминание (Р-30, Р-85), и срез (Р-55): приём
 * без записи, без отметки «Не было» и из основных (Р-59). О каком дне
 * спрашивать вообще и когда «Сегодня» молчит — тоже здесь (Р-80).
 *
 * Чистые функции, без React и без базы.
 */

import { addDays, isDateStr, plural, type DateStr } from '../../shared/core/dates.ts'
import { SILENT_AFTER } from '../../shared/notify.ts'
import type { Dish, Intake, Meal, Template } from '../../app/model.ts'
import { amountText } from './forms.ts'
import type { RepeatItem } from './repeat.ts'
import { MAIN_MEALS, skipKey } from './skips.ts'
import { itemsForMeal, templatesOf } from './templates.ts'

/** По скольким последним записанным таким приёмам судится «обычное». */
export const USUAL_MEALS = 20

/** В какой доле этих приёмов блюдо должно быть, чтобы считаться обычным. */
export const USUAL_SHARE = 0.5

/**
 * Ключ сворачивания блока (Р-32): с датой — свёрнутый блок остаётся свёрнутым
 * до конца дня, а назавтра вопросы новые, и блок снова развёрнут.
 */
export function usualFoldId(today: DateStr): string {
  return `today:usual:${today}`
}

/** «3 приёма» — у заголовка, в том числе у свёрнутого (Р-31). */
export function waitingText(count: number): string {
  return `${count} ${plural(count, ['приём', 'приёма', 'приёмов'])}`
}

// ─── О чём спросить ────────────────────────────────────────────────────────

export type Unanswered = { date: DateStr; meal: Meal }

/**
 * Приёмы дня без живых записей и без отметки «Не было» — в порядке `meals`.
 * `skipped` — ключи `skipKey` действующих отметок (`skippedKeys`). Его же
 * зовёт срез (Р-55); напоминание — через `missedYesterday`.
 */
export function missedMeals(
  intake: readonly Intake[],
  date: DateStr,
  meals: readonly Meal[],
  skipped: readonly string[],
): Meal[] {
  return meals.filter(
    (meal) =>
      !skipped.includes(skipKey(date, meal)) &&
      !intake.some((record) => !record.deleted && record.date === date && record.meal === meal),
  )
}

/** Записано ли в дне хоть что-то: еда или действующая отметка «Не было». */
function hasEntry(intake: readonly Intake[], skipped: readonly string[], date: DateStr): boolean {
  return (
    intake.some((record) => !record.deleted && record.date === date) ||
    MAIN_MEALS.some((meal) => skipped.includes(skipKey(date, meal)))
  )
}

/**
 * Спрашивать ли о дне (Р-80): только если перед ним учёт шёл — за
 * `SILENT_AFTER` дней до него есть хоть одна запись, еда или «Не было». Иначе
 * это перерыв, а не забытый приём. Правило одно для «Как обычно?», напоминания
 * и среза; порог — общий с молчанием напоминания (Р-77).
 */
export function asksAbout(intake: readonly Intake[], skipped: readonly string[], date: DateStr): boolean {
  for (let ago = 1; ago <= SILENT_AFTER; ago++) {
    if (hasEntry(intake, skipped, addDays(date, -ago))) return true
  }
  return false
}

/**
 * Тихий режим «Сегодня» (Р-80): история есть, но перед сегодня — перерыв,
 * и сегодня пока тоже пусто. Первая запись дня его кончает. Истории нет
 * вовсе — это первый запуск, а не перерыв.
 */
export function isQuiet(intake: readonly Intake[], skipped: readonly string[], today: DateStr): boolean {
  if (hasEntry(intake, skipped, today) || asksAbout(intake, skipped, today)) return false
  return (
    intake.some((record) => !record.deleted && isDateStr(record.date) && record.date < today) ||
    // Ключ начинается с даты (`skipKey`): меньше сегодняшней — прошлый день.
    skipped.some((key) => key < today)
  )
}

/**
 * О каких вчерашних приёмах спрашивать — одно правило на «Как обычно?»
 * и напоминание (Р-85). Учёт шёл и перед вчера, и перед сегодня: если перед
 * сегодня был перерыв, вчера — его часть, и карточка уже сказала, что прошлые
 * дни заполнять не нужно; первая запись после возвращения этого не отменяет.
 *
 * Судит по записям за `SILENT_AFTER` дней до вчера: столько их и нужно прочитать.
 */
export function missedYesterday(
  intake: readonly Intake[],
  skipped: readonly string[],
  today: DateStr,
  mains: readonly Meal[],
): Meal[] {
  const yesterday = addDays(today, -1)
  if (!asksAbout(intake, skipped, today) || !asksAbout(intake, skipped, yesterday)) return []
  return missedMeals(intake, yesterday, MAIN_MEALS.filter((meal) => mains.includes(meal)), skipped)
}

/**
 * О каких приёмах спросить (Р-29): вчера — основные приёмы без записей
 * (`missedYesterday`); сегодня — те же до текущего приёма. О дне после
 * перерыва — ни о каких (`asksAbout`, Р-80). Отмеченные «Не было» и снятые
 * в «Основных приёмах» — нет (Р-59). Вчерашние первыми: по порядку дня.
 */
export function unansweredMeals(
  intake: readonly Intake[],
  today: DateStr,
  current: Meal,
  skipped: readonly string[],
  mains: readonly Meal[],
): Unanswered[] {
  const before = MAIN_MEALS.slice(0, Math.max(0, MAIN_MEALS.indexOf(current))).filter((meal) => mains.includes(meal))
  const missedToday = asksAbout(intake, skipped, today) ? missedMeals(intake, today, before, skipped) : []
  const on = (date: DateStr, meals: readonly Meal[]) => meals.map((meal): Unanswered => ({ date, meal }))
  return [...on(addDays(today, -1), missedYesterday(intake, skipped, today, mains)), ...on(today, missedToday)]
}

// ─── Что предложить ────────────────────────────────────────────────────────

export type Usual = {
  items: RepeatItem[]
  /** По скольким приёмам судилось: «по 20 завтракам». */
  meals: number
}

/**
 * Обычные блюда приёма (Р-29): бывшие хотя бы в доле `share` из последних
 * `size` записанных таких приёмов до дня. Порядок — чаще первым, при
 * равенстве — по id. Порция — та, что записывалась чаще; при равенстве —
 * поздняя. Нет ни одного — null.
 */
export function usualDishes(
  intake: readonly Intake[],
  meal: Meal,
  day: DateStr,
  size: number = USUAL_MEALS,
  share: number = USUAL_SHARE,
): Usual | null {
  const byDate = new Map<string, Intake[]>()
  for (const record of intake) {
    if (record.deleted || record.meal !== meal || !isDateStr(record.date) || record.date >= day) continue
    byDate.set(record.date, [...(byDate.get(record.date) ?? []), record])
  }
  const dates = [...byDate.keys()].sort().slice(-size)
  if (dates.length === 0) return null

  // Блюдо → дни и порции по дням, от ранних к поздним.
  const seen = new Map<string, { days: number; amounts: string[] }>()
  for (const date of dates) {
    const records = (byDate.get(date) ?? []).sort((a, b) => a.id.localeCompare(b.id))
    const once = new Set<string>()
    for (const record of records) {
      // Одно блюдо дважды в приёме — записи двух устройств (Р-20): день один.
      if (once.has(record.dishId)) continue
      once.add(record.dishId)
      const entry = seen.get(record.dishId) ?? { days: 0, amounts: [] }
      entry.days += 1
      entry.amounts.push(JSON.stringify([record.portions ?? null, record.grams ?? null]))
      seen.set(record.dishId, entry)
    }
  }

  const items = [...seen]
    .filter(([, entry]) => entry.days >= dates.length * share)
    .sort(([a, x], [b, y]) => y.days - x.days || a.localeCompare(b))
    .map(([dishId, entry]): RepeatItem => {
      const [portions, grams] = JSON.parse(commonest(entry.amounts)) as [number | null, number | null]
      return { dishId, ...(portions !== null ? { portions } : {}), ...(grams !== null ? { grams } : {}) }
    })
  return items.length === 0 ? null : { items, meals: dates.length }
}

/** Самое частое значение; при равенстве — позднее. Список не пуст. */
function commonest(values: readonly string[]): string {
  const counts = new Map<string, number>()
  let best = values[0] ?? ''
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1
    counts.set(value, count)
    if (count >= (counts.get(best) ?? 0)) best = value
  }
  return best
}

export type Offer = {
  items: RepeatItem[]
  /** Откуда: шаблон приёма, приём из шаблона дня или обычные блюда. */
  source: { kind: 'template' | 'day'; name: string } | { kind: 'usual'; meals: number }
}

function liveItems(items: readonly RepeatItem[], dishes: ReadonlyMap<string, Dish>): RepeatItem[] {
  return items.filter((item) => {
    const dish = dishes.get(item.dishId)
    return dish !== undefined && !dish.deleted
  })
}

function strip(items: ReturnType<typeof itemsForMeal>): RepeatItem[] {
  return items.map(({ meal: _meal, ...item }) => item)
}

/**
 * Что предложить приёму (Р-29) — первое, что есть: первый шаблон приёма,
 * этот приём из первого шаблона дня, обычные блюда. Блюда, которых
 * в справочнике нет, не предлагаются; архивные — только из своего шаблона
 * (Р-42): обычные блюда — подсказка приложения, и архива в ней нет (Р-76).
 * Нечего — null.
 */
export function usualOffer(
  meal: Meal,
  day: DateStr,
  templates: readonly Template[],
  intake: readonly Intake[],
  dishes: ReadonlyMap<string, Dish>,
): Offer | null {
  const own = templatesOf(templates, meal)[0]
  if (own) {
    const items = liveItems(strip(itemsForMeal(own, meal)), dishes)
    if (items.length > 0) return { items, source: { kind: 'template', name: own.name } }
  }
  const whole = templatesOf(templates, 'day')[0]
  if (whole) {
    const items = liveItems(strip(itemsForMeal(whole, meal)), dishes)
    if (items.length > 0) return { items, source: { kind: 'day', name: whole.name } }
  }
  const usual = usualDishes(intake, meal, day)
  if (usual) {
    const items = liveItems(usual.items, dishes).filter((item) => !dishes.get(item.dishId)?.archived)
    if (items.length > 0) return { items, source: { kind: 'usual', meals: usual.meals } }
  }
  return null
}

// После «по»: «по 1 завтраку», «по 20 завтракам».
const MEALS_BY: { readonly [M in Meal]: [string, string, string] } = {
  breakfast: ['завтраку', 'завтракам', 'завтракам'],
  lunch: ['обеду', 'обедам', 'обедам'],
  dinner: ['ужину', 'ужинам', 'ужинам'],
  snack: ['перекусу', 'перекусам', 'перекусам'],
}

/**
 * Кнопка предложения (Р-29) — что запишется и откуда: «Как обычно: Каша,
 * Компот — по 20 завтракам» или ««Обычный завтрак»: Каша 2 порции».
 */
export function offerText(offer: Offer, meal: Meal, dishes: ReadonlyMap<string, Dish>): string {
  const names = offer.items
    .map((item) => {
      const amount = amountText(item)
      return `${dishes.get(item.dishId)?.name ?? 'блюдо'}${amount ? ` ${amount}` : ''}`
    })
    .join(', ')
  if (offer.source.kind !== 'usual') return `«${offer.source.name}»: ${names}`
  const { meals } = offer.source
  return `Как обычно: ${names} — по ${meals} ${plural(meals, MEALS_BY[meal])}`
}
