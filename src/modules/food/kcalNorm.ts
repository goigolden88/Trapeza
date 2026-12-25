/**
 * Норма калорий на день (Р-78): своё число — «не меньше», «не больше» или оба.
 *
 * Норма — запись хранилища `meals` с id `kcal:<ГГГГ-ММ-ДД>`: действует с дня
 * `since` до следующей такой записи; запись без чисел — «с этого дня нормы
 * нет». Прошлый день судится по норме, которая действовала тогда.
 *
 * Калорийность известна не у всех блюд, поэтому известная сумма — нижняя
 * граница: незнакомое может её только поднять. Отсюда исход: «набрано»
 * и «больше» верны сразу, а «не набралось» и «не превышено» — только
 * у закончившегося дня, где известно всё. Иначе — «не ясно» и почему.
 *
 * Чистые функции, без React и без базы.
 */

import { isDateStr, plural, type DateStr } from '../../shared/core/dates.ts'
import type { Dish, Intake, KcalNorm, Meal, SharedRecord } from '../../app/model.ts'
import { formatKcal, intakeKcal, ofRecords, type KcalSum } from './kcal.ts'
import { MEAL_NAMES } from './labels.ts'

/** Числа нормы: хотя бы одно, «не меньше» не больше «не больше». */
export type KcalRules = { min?: number; max?: number }

// ─── Запись нормы ──────────────────────────────────────────────────────────

/** id записи нормы — по дню начала: вторая правка за день ложится поверх первой. */
export function kcalNormId(since: DateStr): string {
  return `kcal:${since}`
}

function lawful(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
}

/** Живая и целая запись нормы. Кривая — из файла или с сервера — как будто её нет. */
function isKcalNorm(record: SharedRecord): record is KcalNorm {
  // `since` есть и у блюда на неделю (Р-81), `dishId` — только у него.
  if (record.deleted || !('since' in record) || 'dishId' in record) return false
  const { id, since, min, max } = record
  return (
    typeof since === 'string' &&
    isDateStr(since) &&
    id === kcalNormId(since) &&
    lawful(min) &&
    lawful(max) &&
    (min === undefined || max === undefined || min <= max)
  )
}

/** Норма, действующая в этот день. До первой, после снятия — null. */
export function kcalNormOn(records: readonly SharedRecord[], day: DateStr): KcalRules | null {
  let last: KcalNorm | null = null
  for (const record of records) {
    if (!isKcalNorm(record) || record.since > day) continue
    if (last === null || record.since > last.since) last = record
  }
  if (last === null || (last.min === undefined && last.max === undefined)) return null
  return rulesOf(last)
}

function rulesOf({ min, max }: KcalRules): KcalRules {
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
}

/** Запись нормы с этого дня. Без чисел — «с этого дня нормы нет». */
export function createKcalNorm(rules: KcalRules, since: DateStr, at: string): KcalNorm {
  return { id: kcalNormId(since), updatedAt: at, since, ...rulesOf(rules) }
}

// ─── Форма ─────────────────────────────────────────────────────────────────

/** Поля формы — строками, как их видит человек. */
export type KcalInput = { min: string; max: string }

export function kcalInput(rules: KcalRules | null): KcalInput {
  return { min: String(rules?.min ?? ''), max: String(rules?.max ?? '') }
}

/** Целое больше нуля; пробелы между разрядами — не помеха. Пусто — числа нет; кривое — `false`. */
function readCount(text: string): number | undefined | false {
  const digits = text.replace(/\s/g, '')
  if (!digits) return undefined
  const value = /^\d+$/.test(digits) ? Number(digits) : 0
  return Number.isSafeInteger(value) && value > 0 ? value : false
}

/** Форма → числа нормы или причина отказа. */
export function readKcalNorm(input: KcalInput): { rules: KcalRules } | { problem: string } {
  const min = readCount(input.min)
  if (min === false) return { problem: '«Не меньше» — целое число больше нуля' }
  const max = readCount(input.max)
  if (max === false) return { problem: '«Не больше» — целое число больше нуля' }
  if (min === undefined && max === undefined) return { problem: 'Впишите хотя бы одно число' }
  if (min !== undefined && max !== undefined && min > max) {
    return { problem: '«Не меньше» получилось больше, чем «не больше»' }
  }
  return { rules: rulesOf({ min, max }) }
}

/**
 * Чем кончилось «Сохранить» (Р-93): числа новой нормы; `null` — форму не
 * трогали, писать нечего; отказ — и форма, в которой нетронутое поле показывает
 * действующее сейчас число: спорят именно с ним.
 */
export type KcalEdit = { rules: KcalRules | null } | { problem: string; start: KcalInput; input: KcalInput }

/**
 * Правка нормы поверх действующей (Р-93). `start` — с чем форму открыли,
 * `current` — норма из базы в миг записи: из формы берётся только изменённая
 * граница, другая — какая действует сейчас. Норму тем временем сняли — остаётся
 * одна изменённая.
 */
export function editKcalNorm(start: KcalInput, input: KcalInput, current: KcalRules | null): KcalEdit {
  const own = {
    min: readCount(start.min) !== readCount(input.min),
    max: readCount(start.max) !== readCount(input.max),
  }
  if (!own.min && !own.max && (start.min || start.max || current)) return { rules: null }

  const now = kcalInput(current)
  const merged = { min: own.min ? input.min : now.min, max: own.max ? input.max : now.max }
  const read = readKcalNorm(merged)
  if ('rules' in read) return read

  // Оба числа верны, а вместе не годятся: какие они сейчас, из одной формы не видно.
  const min = readCount(merged.min)
  const max = readCount(merged.max)
  const numbers = min && max ? `: не меньше ${formatKcal(min)}, не больше ${formatKcal(max)} ккал` : ''
  const elsewhere = (!own.min && now.min !== start.min) || (!own.max && now.max !== start.max)
  const why = elsewhere ? 'Норму тем временем поменяли в другом окне или на другом устройстве. ' : ''
  return { problem: `${why}${read.problem}${numbers}`, start: now, input: merged }
}

// ─── Исход дня ─────────────────────────────────────────────────────────────

/** День для нормы: известная сумма, пропущенные основные приёмы, кончился ли. */
export type KcalDay = {
  sum: KcalSum
  /** Основные приёмы без еды и без «Не было» — `missedMeals`; у сегодняшнего дня не важны. */
  missed: readonly Meal[]
  /** День кончился. Сегодня не закончено никогда. */
  past: boolean
}

/**
 * `empty` — записей нет, судить нечего; `over` — больше «не больше»; `met` —
 * выполнена; `under` — не набралось; `open` — не ясно (сегодня — ещё идёт).
 */
export type KcalOutcome = 'empty' | 'over' | 'met' | 'under' | 'open'

/** Исход дня по нижней границе. Сравнивается округлённое — то, что на экране. */
export function kcalOutcome({ min, max }: KcalRules, { sum, missed, past }: KcalDay): KcalOutcome {
  if (sum.total === 0) return 'empty'
  const kcal = Math.round(sum.kcal)
  if (max !== undefined && kcal > max) return 'over'
  // Сумма окончательная: день кончился, и поднять её больше нечему.
  const final = past && sum.counted === sum.total && missed.length === 0
  const enough = min === undefined || kcal >= min
  if (enough && (max === undefined || final)) return 'met'
  return final ? 'under' : 'open'
}

/** Доля полоски хода, от 0 до 1: до «не больше», а без него — до «не меньше». */
export function kcalProgress({ min, max }: KcalRules, sum: KcalSum): number {
  const goal = max ?? min
  return goal === undefined ? 0 : Math.min(1, Math.round(sum.kcal) / goal)
}

// ─── Тексты ────────────────────────────────────────────────────────────────

/** Правило словами: «не меньше 2 000 ккал», «не больше 2 200 ккал», «1 800–2 200 ккал». */
export function kcalRulesText({ min, max }: KcalRules): string {
  if (min !== undefined && max !== undefined) return `${formatKcal(min)}–${formatKcal(max)} ккал`
  if (min !== undefined) return `не меньше ${formatKcal(min)} ккал`
  return max === undefined ? '' : `не больше ${formatKcal(max)} ккал`
}

/** Норма без числа дня: «норма 2 000 ккал», «предел 2 200 ккал», «норма 1 800–2 200 ккал». */
function kcalGoalText({ min, max }: KcalRules): string {
  if (min !== undefined && max !== undefined) return `норма ${formatKcal(min)}–${formatKcal(max)} ккал`
  return min !== undefined ? `норма ${formatKcal(min)} ккал` : `предел ${formatKcal(max ?? 0)} ккал`
}

/**
 * Число дня против нормы — в блоке и в строке после тапа: «1 450 из 2 000 ккал»,
 * «1 450 ккал при пределе 2 200», «1 900 ккал при норме 1 800–2 200». Ни одной
 * известной — так и сказано, без нуля; записей нет — норма и «записей пока нет».
 */
export function kcalNumberText(rules: KcalRules, sum: KcalSum, past: boolean): string {
  const { min, max } = rules
  if (sum.total === 0) return `${kcalGoalText(rules)}, ${past ? 'записей нет' : 'записей пока нет'}`
  if (sum.counted === 0) return `калории не известны ни у одной ${ofRecords(sum.total)}`
  const kcal = formatKcal(sum.kcal)
  if (max === undefined) return `${kcal} из ${formatKcal(min ?? 0)} ккал`
  // Больше предела — речь о пределе, даже если есть и «не меньше».
  if (min === undefined || Math.round(sum.kcal) > max) return `${kcal} ккал при пределе ${formatKcal(max)}`
  return `${kcal} ккал при норме ${formatKcal(min)}–${formatKcal(max)}`
}

/** «ужин не записан», «обед и ужин не записаны», «завтрак, обед и ужин не записаны». */
function missedText(missed: readonly Meal[]): string {
  const names = missed.map((meal) => MEAL_NAMES[meal].toLowerCase())
  const last = names.pop() ?? ''
  return names.length === 0 ? `${last} не записан` : `${names.join(', ')} и ${last} не записаны`
}

/** Рядом с числом: сколько осталось или исход. Записей нет — пусто, без приговора. */
export function kcalStateText(rules: KcalRules, day: KcalDay): string {
  const { min, max } = rules
  const { sum, missed, past } = day
  const kcal = Math.round(sum.kcal)
  switch (kcalOutcome(rules, day)) {
    case 'empty':
      return ''
    case 'over':
      return `больше на ${formatKcal(kcal - (max ?? 0))}`
    case 'met':
      return past ? '✓' : '✓ набрано'
    case 'under':
      return `не набралось ${formatKcal((min ?? 0) - kcal)}`
    case 'open':
      break
  }
  if (sum.counted === 0) {
    // Число дня уже сказало, что калории не известны; здесь — сама норма.
    if (!past) return kcalGoalText(rules)
    return `${kcalGoalText(rules)} — не ясно${missed.length > 0 ? `: ${missedText(missed)}` : ''}`
  }
  if (past) {
    const unknown = sum.total - sum.counted
    const why = [
      ...(unknown > 0 ? [`у ${unknown} ${plural(unknown, ['записи', 'записей', 'записей'])} калории не известны`] : []),
      ...(missed.length > 0 ? [missedText(missed)] : []),
    ]
    return `не ясно: ${why.join(', ')}`
  }
  const left = max === undefined ? '' : `до предела ${formatKcal(max - kcal)}`
  if (min === undefined) return left
  if (kcal >= min) return `в границах, ${left}`
  return [`ещё ${formatKcal(min - kcal)}`, left].filter(Boolean).join(', ')
}

/** Основание (Р-01): «по 5 из 7 записей». Нечего складывать — пусто. */
export function kcalBasisText(sum: KcalSum): string {
  return sum.counted === 0 ? '' : `по ${sum.counted} ${ofRecords(sum.total)}`
}

/**
 * Чьи калории не известны: блюда по одному разу, по порядку записей, — в блоке
 * у каждого поле, чтобы вписать (Р-79). `lost` — у скольких записей блюда в справочнике уже нет: вести некуда.
 */
export function kcalUnknown(
  records: readonly Intake[],
  dishes: ReadonlyMap<string, Dish>,
): { dishes: Dish[]; lost: number } {
  const found = new Map<string, Dish>()
  let lost = 0
  for (const record of records) {
    if (record.deleted) continue
    const dish = dishes.get(record.dishId)
    if (intakeKcal(record, dish) !== null) continue
    if (!dish || dish.deleted) lost += 1
    else found.set(dish.id, dish)
  }
  return { dishes: [...found.values()], lost }
}
