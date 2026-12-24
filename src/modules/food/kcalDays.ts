/**
 * Норма калорий по дням отрезка (Р-78, Р-83): один расчёт на «Сегодня»,
 * «Неделю», срез и текст для ИИ — числа у них одни.
 *
 * День судит `kcalOutcome`; здесь — из чего он складывается и сколько дней
 * отрезка в норме.
 *
 * Чистые функции, без React и без базы.
 */

import { periodDays, plural, type DateStr, type Period } from '../../shared/core/dates.ts'
import type { Dish, Intake, SharedRecord, Skip } from '../../app/model.ts'
import { formatKcal, ofRecords, sumKcal } from './kcal.ts'
import { kcalNormOn, kcalOutcome, kcalRulesText, kcalStateText, type KcalDay, type KcalOutcome, type KcalRules } from './kcalNorm.ts'
import { readMainMeals, skippedKeys } from './skips.ts'
import { missedMeals } from './usual.ts'

export type KcalData = {
  readonly intake: readonly Intake[]
  readonly meals: readonly SharedRecord[]
  readonly skips: readonly Skip[]
}

export type JudgedDay = {
  date: DateStr
  day: KcalDay
  /** Норма, действовавшая в этот день; не было — null, и исхода нет. */
  rules: KcalRules | null
  outcome: KcalOutcome | null
}

/** Судья дней: записи и отметки разбираются один раз, дальше — день за днём. */
export function kcalJudge(
  data: KcalData,
  dishes: ReadonlyMap<string, Dish>,
  today: DateStr,
): (date: DateStr) => JudgedDay {
  const byDay = new Map<string, Intake[]>()
  for (const record of data.intake) {
    if (record.deleted) continue
    const list = byDay.get(record.date)
    if (list) list.push(record)
    else byDay.set(record.date, [record])
  }
  const mains = readMainMeals(data.meals)
  const skipped = skippedKeys(data.skips, data.intake)

  return (date) => {
    const records = byDay.get(date) ?? []
    const past = date < today
    const day: KcalDay = {
      sum: sumKcal(records, dishes),
      missed: past ? missedMeals(records, date, mains, skipped) : [],
      past,
    }
    const rules = kcalNormOn(data.meals, date)
    return { date, day, rules, outcome: rules && kcalOutcome(rules, day) }
  }
}

export type KcalSpan = {
  /** Дней в норме. */
  met: number
  /** Дней с ясным исходом: в норме, больше или не набралось. */
  clear: number
  /** Дней с записями, чей исход не ясен; незаконченное сегодня — тоже. */
  open: number
  /** Правило отрезка; null — за отрезок действовали разные. */
  rules: KcalRules | null
}

/**
 * Сколько наступивших дней отрезка в норме. Дни без нормы и без записей
 * не в счёт. Нормы не было ни в одном — null.
 */
export function kcalSpan(judge: (date: DateStr) => JudgedDay, period: Period, today: DateStr): KcalSpan | null {
  const span: KcalSpan = { met: 0, clear: 0, open: 0, rules: null }
  let first: KcalRules | null = null
  let changed = false
  for (const date of periodDays(period)) {
    if (date > today) break
    const { rules, outcome } = judge(date)
    if (rules === null) continue
    if (first === null) first = rules
    else if (rules.min !== first.min || rules.max !== first.max) changed = true
    if (outcome === 'open') span.open += 1
    else if (outcome !== 'empty') span.clear += 1
    if (outcome === 'met') span.met += 1
  }
  return first === null ? null : { ...span, rules: changed ? null : first }
}

// ─── Тексты ────────────────────────────────────────────────────────────────

/** «2 не ясны» — после числа ясных. */
function openText(open: number): string {
  return `${open} ${plural(open, ['не ясен', 'не ясны', 'не ясны'])}`
}

/** «в норме 4 дня из 5 · 2 не ясны». Ясных нет — так и сказано, без «0 из 0». */
export function kcalSpanText({ met, clear, open }: KcalSpan): string {
  if (clear === 0) return open === 0 ? 'записей нет' : `ясных дней нет · ${openText(open)}`
  const head = `в норме ${met} ${plural(met, ['день', 'дня', 'дней'])} из ${clear}`
  return open === 0 ? head : `${head} · ${openText(open)}`
}

/** Правило отрезка: «не меньше 2 000 ккал в день» или «норма менялась». */
export function kcalSpanRule({ rules }: KcalSpan): string {
  return rules === null ? 'норма менялась' : `${kcalRulesText(rules)} в день`
}

/** Основание для среза: «не меньше 2 000 ккал в день: из 5 дней с ясным исходом, 2 не ясны». */
export function kcalSpanBasis(span: KcalSpan): string {
  const { clear, open } = span
  const of = `из ${clear} ${plural(clear, ['дня', 'дней', 'дней'])} с ясным исходом`
  return `${kcalSpanRule(span)}: ${of}${open === 0 ? '' : `, ${openText(open)}`}`
}

/** Почему числа дней в норме нет — словами. */
export function kcalSpanUnknown({ open }: KcalSpan): string {
  return `Ни одного дня с ясным исходом: ${open === 0 ? 'в дни с нормой записей нет' : openText(open)}`
}

/**
 * День строкой на «Неделе»: «1 850 ккал ✓», «2 320 ккал — больше на 120»,
 * «записей нет». Нормы в тот день не было — только число.
 */
export function kcalDayText({ day, rules }: JudgedDay): string {
  const { sum, past } = day
  if (sum.total === 0) return 'записей нет'
  if (sum.counted === 0) {
    return `ккал не известны ни у одной ${ofRecords(sum.total)}${rules && past ? ' — не ясно' : ''}`
  }
  const kcal = `${formatKcal(sum.kcal)} ккал`
  const state = rules ? kcalStateText(rules, day) : ''
  if (!state) return kcal
  return state.startsWith('✓') ? `${kcal} ${state}` : `${kcal} — ${state}`
}
