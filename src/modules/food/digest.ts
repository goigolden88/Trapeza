/**
 * Срез итогов «Трапезы» для метаприложения семьи (Р-55; Я-16…Я-21 «FamilyCore»).
 *
 * Функцию зовёт проход синхронизации ядра через `summary` конфига и кладёт
 * результат файлом `summary.json` в репозиторий данных. Само приложение срез
 * не читает. Считается только из живых синхронизируемых записей и дня
 * расчёта (Я-16): отметки «Не было» и основные приёмы — такие записи
 * с Р-59, и срез их видит.
 *
 * Числа — теми же функциями, что экран «Неделя»: срез и экран не спорят.
 * Заметки записей и рецепты в срез не идут никогда (Я-14).
 */

import {
  addDays,
  days,
  formatPeriod,
  isDateStr,
  monthOf,
  monthPeriod,
  plural,
  type DateStr,
  type Period,
} from '../../shared/core/dates.ts'
import {
  summaryPeriods,
  UNKNOWN,
  type Attention,
  type Metric,
  type SummaryBody,
  type SummaryPeriod,
  type Unknown,
} from '../../shared/core/summary.ts'
import type { Dish, Meal, StoreRecord } from '../../app/model.ts'
import { dayLink } from './feed.ts'
import { kcalJudge, kcalSpan, kcalSpanBasis, kcalSpanUnknown, type JudgedDay } from './kcalDays.ts'
import { MEAL_NAMES, normRuleText } from './labels.ts'
import { activeNorms, checkWeek, indexDays, type DayIndex } from './norms.ts'
import { monthNormText, monthSummary } from './month.ts'
import { MAIN_MEALS, readMainMeals, skippedKeys } from './skips.ts'
import { asksAbout, missedMeals } from './usual.ts'
import { loggedText, weekSummary } from './week.ts'

/** Живые записи синхронизируемых хранилищ — то, что даёт проход ядра. */
export type DigestData = { readonly [S in keyof StoreRecord]: readonly StoreRecord[S][] }

/** Свой код «не известно»: записи есть, но ккал не известны ни у одной (Р-55). */
export const NO_KCAL = 'no-kcal'

const RECORDS: [string, string, string] = ['запись', 'записи', 'записей']
const RECORDS_OF: [string, string, string] = ['записи', 'записей', 'записей']
const RECORDS_BY: [string, string, string] = ['записи', 'записям', 'записям']

const DAYS_OF: [string, string, string] = ['дня', 'дней', 'дней']
const PASSED_OF: [string, string, string] = ['наступившего дня', 'наступивших дней', 'наступивших дней']

/** Порции — до сотых: доли от граммов не должны менять файл от прохода к проходу. */
function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/** Идёт ли отрезок в день расчёта. */
function isCurrent(period: SummaryPeriod, day: DateStr): boolean {
  return period.from <= day && day <= period.to
}

/**
 * Дни в норме калорий (Р-83) — той же функцией, что «Сегодня» и «Неделя».
 * Нормы не было ни в одном дне отрезка — строки нет; ясных дней нет —
 * «не известно» словами, а не ноль.
 */
function kcalNormMetrics(judge: (date: DateStr) => JudgedDay, period: Period, day: DateStr): Metric[] {
  const span = kcalSpan(judge, period, day)
  if (span === null) return []
  return [
    {
      key: 'kcal.norm',
      label: 'Дни в норме калорий',
      value:
        span.clear === 0
          ? { unknown: UNKNOWN.notEnough, text: kcalSpanUnknown(span) }
          : { n: span.met, unit: 'days' },
      basis: kcalSpanBasis(span),
    },
  ]
}

function weekMetrics(
  data: DigestData,
  dishes: ReadonlyMap<string, Dish>,
  index: DayIndex,
  judge: (date: DateStr) => JudgedDay,
  from: DateStr,
  day: DateStr,
): Metric[] | Unknown {
  const week = weekSummary(data.intake, dishes, data.categories, from, day)
  if (week.records === 0) {
    return { unknown: UNKNOWN.noData, text: 'За неделю ни одной записи: «не ел» и «не записывал» учёт не различает' }
  }
  const current = week.elapsed < week.days.length
  const logged = current ? `${loggedText(week)} наступивших` : loggedText(week)
  const byRecords = `по ${week.records} ${plural(week.records, RECORDS_BY)}`
  const assumed =
    week.assumed > 0
      ? `; ${week.assumed} ${plural(week.assumed, RECORDS)} в граммах без веса порции ${plural(week.assumed, ['посчитана', 'посчитаны', 'посчитаны'])} одной порцией`
      : ''

  const { kcal, counted, total } = week.kcal
  const kcalOf = `по ${counted} из ${total} ${plural(total, RECORDS_OF)}`
  const noKcal: Unknown = { unknown: NO_KCAL, text: `Ккал не известны ни у одной из ${total} ${plural(total, RECORDS_OF)}` }

  const metrics: Metric[] = [
    {
      key: 'intake.logged',
      label: 'Дни учёта',
      value: { n: week.logged, unit: 'days' },
      basis: current
        ? `Из ${week.elapsed} ${plural(week.elapsed, PASSED_OF)} недели`
        : `Из ${days(week.days.length)} недели`,
    },
    { key: 'intake.records', label: 'Записей', value: { n: week.records, unit: 'count' }, basis: logged },
    {
      key: 'intake.portions',
      label: 'Порций',
      value: { n: round2(week.portions), unit: 'count' },
      basis: `${byRecords}${assumed}`,
    },
    {
      key: 'intake.loose',
      label: 'Порций без категории',
      value: { n: round2(week.loose), unit: 'count' },
      basis: `${week.looseRecords} ${plural(week.looseRecords, RECORDS)} из ${week.records}; в нормы не входят`,
    },
    {
      key: 'kcal.total',
      label: 'Ккал',
      value: counted === 0 ? noKcal : { n: Math.round(kcal), unit: 'kcal' },
      basis: counted < total ? `${kcalOf} — у остальных блюд ккал не известны` : kcalOf,
    },
    {
      key: 'kcal.perDay',
      label: 'Ккал в день учёта',
      value: counted === 0 ? noKcal : { n: Math.round(kcal / week.logged), unit: 'kcal' },
      basis: `В среднем за ${week.logged} ${plural(week.logged, ['день', 'дня', 'дней'])} учёта, ${kcalOf}`,
    },
    ...kcalNormMetrics(judge, week.period, day),
  ]

  for (const norm of activeNorms(data.norms)) {
    const check = checkWeek(norm, index, from, day)
    // Не `current`: в воскресенье наступили все семь дней, но оно ещё не кончилось (Р-74).
    const going = check.week.to >= day
    const unfinished = going ? ` или ${plural(check.unknown, ['не закончился', 'не закончились', 'не закончились'])}` : ''
    const unknown = check.unknown === 0 ? '' : `, ${check.unknown} без записей${unfinished}`
    metrics.push({
      key: `norm.${norm.id}`,
      label: `Норма: ${norm.name}`,
      value: { verdict: check.verdict },
      basis: `${normRuleText(norm)}: ${days(check.days)} с записью${unknown}`,
    })
  }
  return metrics
}

/**
 * Месяц — тем же расчётом, что экран (Р-61): дни учёта, записи и ккал в день
 * учёта — по календарю, в концах отрезка ядра; нормы — числом выполненных
 * недель, и какие недели в счёте — в их основании (Р-72).
 */
function monthMetrics(
  data: DigestData,
  dishes: ReadonlyMap<string, Dish>,
  index: DayIndex,
  judge: (date: DateStr) => JudgedDay,
  from: DateStr,
  day: DateStr,
): Metric[] | Unknown {
  const month = monthSummary(data.intake, dishes, data.norms, index, monthOf(from), day)
  if (month.records === 0) {
    return { unknown: UNKNOWN.noData, text: 'За месяц ни одной записи: «не ел» и «не записывал» учёт не различает' }
  }
  const { kcal, counted, total } = month.kcal

  const metrics: Metric[] = [
    {
      key: 'intake.logged',
      label: 'Дни учёта',
      value: { n: month.logged, unit: 'days' },
      basis: month.current
        ? `Из ${month.elapsed} ${plural(month.elapsed, PASSED_OF)}`
        : `Из ${month.days} ${plural(month.days, DAYS_OF)}`,
    },
    {
      key: 'intake.records',
      label: 'Записей',
      value: { n: month.records, unit: 'count' },
      basis: month.current ? `${loggedText(month)} наступивших` : loggedText(month),
    },
    {
      key: 'kcal.perDay',
      label: 'Ккал в день учёта',
      value:
        counted === 0
          ? { unknown: NO_KCAL, text: `Ккал не известны ни у одной из ${total} ${plural(total, RECORDS_OF)}` }
          : { n: Math.round(kcal / month.logged), unit: 'kcal' },
      basis: `В среднем за ${month.logged} ${plural(month.logged, ['день', 'дня', 'дней'])} учёта, по ${counted} из ${total} ${plural(total, RECORDS_OF)}`,
    },
    ...kcalNormMetrics(judge, monthPeriod(month.month), day),
  ]

  for (const line of month.norms) {
    metrics.push({
      key: `norm.${line.norm.id}`,
      label: `Норма: ${line.norm.name}`,
      value:
        line.counted === 0
          ? { unknown: UNKNOWN.notEnough, text: `Ни одной недели месяца с ясным исходом: ${monthNormText(line)}` }
          : { n: line.met, unit: 'count' },
      basis: `${normRuleText(line.norm)} в неделю: ${monthNormText(line)}; недели ${formatPeriod(month.span)}`,
    })
  }
  return metrics
}

/**
 * «Требует внимания» (Р-55, Я-18): вчера нет записи основного приёма и нет
 * отметки «Не было» (Р-59). Снятый в «Основных приёмах» — не пропуск.
 * Перед вчера записей не было — пусто: учёт не начат или идёт перерыв (Р-80).
 */
export function attentionOf(
  data: Pick<DigestData, 'intake' | 'skips' | 'meals'>,
  day: DateStr,
): Attention[] {
  const yesterday = addDays(day, -1)
  const live = data.intake.filter((record) => !record.deleted && isDateStr(record.date))
  const skipped = skippedKeys(data.skips, live)
  if (!asksAbout(live, skipped, yesterday)) return []
  const mains = readMainMeals(data.meals)
  const missed = missedMeals(live, yesterday, mains, skipped)
  if (missed.length === 0) return []
  const list = (meals: readonly Meal[]) => meals.map((meal) => MEAL_NAMES[meal].toLowerCase()).join(', ')
  // Основные приёмы — в основании, когда какой-то снят: иначе читатель не
  // знает, почему ужин без записи пропуском не назван.
  const own = mains.length < MAIN_MEALS.length ? `; основные приёмы — ${list(mains)}` : ''
  return [
    {
      key: 'meals.missed',
      label: 'Приёмы без записи',
      count: missed.length,
      day: yesterday,
      link: dayLink(yesterday, day),
      basis: `Нет ни записи, ни отметки «Не было»: ${list(missed)}${own}`,
    },
  ]
}

/** Тело среза на день `day`: четыре отрезка ядра и «требует внимания». */
export function summary(data: DigestData, day: DateStr): SummaryBody {
  const dishes = new Map(data.dishes.map((dish) => [dish.id, dish]))
  const index = indexDays(data.intake, dishes)
  const judge = kcalJudge(data, dishes, day)
  return {
    periods: summaryPeriods(day).map((period) => ({
      ...period,
      through: isCurrent(period, day) ? day : null,
      metrics:
        period.grain === 'week'
          ? weekMetrics(data, dishes, index, judge, period.from, day)
          : monthMetrics(data, dishes, index, judge, period.from, day),
    })),
    attention: attentionOf(data, day),
  }
}
