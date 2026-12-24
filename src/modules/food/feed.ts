/**
 * Еда в ленте и в выгрузке markdown (02-Архитектура, «Реестр видов записей»).
 *
 * В ленте — строка на день, а не на запись: записей шесть–восемь в день,
 * и поштучно лента утонула бы в компоте. Строка — приёмы с блюдами, под
 * ней — порции дня и калории с основанием (Р-01). Тап — день на «Сегодня»,
 * где записи правятся. Так же, как учёт времени «Делу Время» (их Р-58).
 *
 * Чистые функции, без React и без базы.
 */

import {
  addDays,
  formatDate,
  formatPeriod,
  inPeriod,
  isDateStr,
  monthPeriod,
  plural,
  weekPeriod,
  weekStart,
  daysBetween,
  type DateStr,
  type Period,
} from '../../shared/core/dates.ts'
import { escapeMarkdown as md, feedHeading, type FeedItem } from '../../shared/core/feed.ts'
import type { Category, Dish, Intake, Meal, StoreRecord } from '../../app/model.ts'
import { kcalText, sumKcal } from './kcal.ts'
import { kcalJudge, kcalSpan, kcalSpanRule, kcalSpanText } from './kcalDays.ts'
import {
  FORMS,
  formatNumber,
  MEAL_NAMES,
  MEALS,
  normCheckText,
  normRuleText,
  portions,
  WEEKDAYS_SHORT,
} from './labels.ts'
import { activeNorms, checkWeek, indexDays } from './norms.ts'
import { placeOf } from './places.ts'
import { ratingText } from './rating.ts'
import { recordPortions, summarize } from './summary.ts'
import { weekSummary } from './week.ts'

/** Имя блюда записи; блюда нет вовсе — так и сказано. Надгробие — своим последним именем. */
export const MISSING_DISH = 'блюдо удалено'

/** Живые записи по дням. Кривая дата — своим днём, как лежит: запись не теряется. */
function byDay(intake: readonly Intake[]): Map<string, Intake[]> {
  const found = new Map<string, Intake[]>()
  for (const record of intake) {
    if (record.deleted) continue
    const list = found.get(record.date)
    if (list) list.push(record)
    else found.set(record.date, [record])
  }
  return found
}

/** Записи дня по приёмам в порядке дня; внутри — в порядке записи. Пустые приёмы не в счёт. */
function mealsOf(records: readonly Intake[]): [Meal, Intake[]][] {
  return MEALS.flatMap((meal): [Meal, Intake[]][] => {
    const list = records.filter((record) => record.meal === meal).sort((a, b) => a.id.localeCompare(b.id))
    return list.length > 0 ? [[meal, list]] : []
  })
}

/** «Компот ×2», «Суп 300 г», «Каша». Одна порция — без числа. */
function amountOf(record: Intake): string {
  if (record.grams !== undefined) return ` ${formatNumber(record.grams)} г`
  const count = record.portions ?? 1
  return count === 1 ? '' : ` ×${formatNumber(count)}`
}

function dishName(dishes: ReadonlyMap<string, Dish>, record: Intake): string {
  return dishes.get(record.dishId)?.name ?? MISSING_DISH
}

/** Порций в записях — как итог дня (Р-18). */
function portionsOf(records: readonly Intake[], dishes: ReadonlyMap<string, Dish>): number {
  return records.reduce((sum, record) => sum + recordPortions(record, dishes.get(record.dishId)).portions, 0)
}

/** «Завтрак: Каша, Компот ×2 · Обед: Суп обычный». */
export function mealsLine(records: readonly Intake[], dishes: ReadonlyMap<string, Dish>): string {
  return mealsOf(records)
    .map(([meal, list]) => `${MEAL_NAMES[meal]}: ${list.map((record) => dishName(dishes, record) + amountOf(record)).join(', ')}`)
    .join(' · ')
}

/**
 * Итог под строкой: «8 порций · 1 850 ккал по 5 из 7 записей». Калории —
 * только если известны хоть у одной записи: иначе в каждой строке истории
 * стояло бы «не известны».
 */
export function dayDetail(records: readonly Intake[], dishes: ReadonlyMap<string, Dish>): string {
  const kcal = sumKcal(records, dishes)
  const parts = [portions(portionsOf(records, dishes))]
  if (kcal.counted > 0) parts.push(kcalText(kcal))
  return parts.join(' · ')
}

/** Куда ведёт день: сегодняшний — главный экран без параметра, как ярлык; прошлый — `?day=`. */
export function dayLink(date: DateStr, today: DateStr): string {
  return date === today ? '/' : `/?day=${date}`
}

export function intakeFeed(
  intake: readonly Intake[],
  dishList: readonly Dish[],
  categories: readonly Category[],
  today: DateStr,
): FeedItem[] {
  const dishes = new Map(dishList.map((dish) => [dish.id, dish]))
  return [...byDay(intake)].map(([date, records]): FeedItem => {
    const summary = summarize(records, dishes, categories)
    // Ищутся и категории с группами — «сладости март», — и места, и заметки записей.
    const extra = [
      ...summary.groups.flatMap((group) => [group.name ?? '', ...group.categories.map((line) => line.name)]),
      ...records.map((record) => placeOf(record) ?? ''),
      ...records.flatMap((record) => (record.note ? [record.note] : [])),
    ]
      .filter(Boolean)
      .join(' ')
    return {
      kind: 'intake',
      id: `day:${date}`,
      date,
      title: mealsLine(records, dishes),
      detail: dayDetail(records, dishes),
      ...(extra ? { extra } : {}),
      ...(isDateStr(date) ? { link: dayLink(date, today) } : {}),
    }
  })
}

// ─── Markdown ──────────────────────────────────────────────────────────────

/** «02.03, пн» — день в разделе месяца. */
function dayLabel(date: DateStr): string {
  const weekday = WEEKDAYS_SHORT[daysBetween(weekStart(date), date)] ?? ''
  return `${formatDate(date).slice(0, 5)}, ${weekday}`
}

/**
 * «Кофе ×2 (09:30, ★5, Кофейня у дома, с молоком)» — блюдо с порцией, временем,
 * оценкой (Р-65), местом (Р-70) и заметкой.
 */
function recordText(record: Intake, dishes: ReadonlyMap<string, Dish>): string {
  const extras = [
    record.at ?? '',
    ratingText(record),
    md(placeOf(record) ?? ''),
    record.note ? md(record.note) : '',
  ].filter(Boolean)
  return `${md(dishName(dishes, record))}${amountOf(record)}${extras.length > 0 ? ` (${extras.join(', ')})` : ''}`
}

function dayLines(head: string, records: readonly Intake[], dishes: ReadonlyMap<string, Dish>): string[] {
  return [
    `- ${head} — ${dayDetail(records, dishes)}`,
    ...mealsOf(records).map(
      ([meal, list]) => `  - ${MEAL_NAMES[meal]}: ${list.map((record) => recordText(record, dishes)).join(', ')}`,
    ),
  ]
}

/** Итог месяца с основанием: «Учёт в 19 днях · 162 порции · ккал не известны ни у одной из 170 записей». */
function monthLine(days: number, records: readonly Intake[], dishes: ReadonlyMap<string, Dish>): string {
  const kcal = kcalText(sumKcal(records, dishes))
  return [
    `Учёт в ${days} ${plural(days, ['дне', 'днях', 'днях'])}`,
    portions(portionsOf(records, dishes)),
    `${records.length} ${plural(records.length, FORMS.record)}`,
    ...(kcal ? [kcal] : []),
  ].join(' · ')
}

/** Из чего собирается выгрузка: записи, справочники и всё, по чему судятся нормы. */
export type MarkdownData = {
  readonly [S in 'intake' | 'dishes' | 'categories' | 'norms' | 'meals' | 'skips']: readonly StoreRecord[S][]
}

/** Сколько последних недель в таблице, даже если период короче: за «7 дней» сравнивать не с чем (Р-83). */
export const COMPARE_WEEKS = 8

/**
 * Понедельники недель таблицы: все, что задел период, но не меньше
 * `COMPARE_WEEKS` последних до его конца. Не раньше недели первой записи
 * и не позже идущей. Записей нет — пусто.
 */
function comparedWeeks(first: DateStr | null, period: Period | null, today: DateStr): DateStr[] {
  if (first === null) return []
  const last = weekStart(period !== null && period.to < today ? period.to : today)
  const recent = addDays(last, -7 * (COMPARE_WEEKS - 1))
  const wanted = period === null || weekStart(period.from) > recent ? recent : weekStart(period.from)
  const start = period === null || wanted < weekStart(first) ? weekStart(first) : wanted
  const weeks: DateStr[] = []
  for (let monday = start; monday <= last; monday = addDays(monday, 7)) weeks.push(monday)
  return weeks
}

/**
 * Раздел «По неделям» (Р-83) — таблицей: дни учёта, ккал в день учёта, дни
 * в норме калорий и недельные нормы. Числа — тех же функций, что экран
 * «Неделя» и срез. Норма калорий не действовала ни в одной неделе — столбца
 * нет. Сравнивать нечего — пусто.
 */
function weeksMarkdown(
  data: MarkdownData,
  dishes: ReadonlyMap<string, Dish>,
  period: Period | null,
  today: DateStr,
): string[] {
  const index = indexDays(data.intake, dishes)
  const mondays = comparedWeeks(index.first, period, today)
  const first = mondays[0]
  const last = mondays[mondays.length - 1]
  if (first === undefined || last === undefined) return []

  const judge = kcalJudge(data, dishes, today)
  const norms = activeNorms(data.norms)
  const weeks = mondays.map((monday) => {
    const week = weekSummary(data.intake, dishes, data.categories, monday, today)
    return { monday, week, kcal: kcalSpan(judge, week.period, today) }
  })
  const withKcal = weeks.some(({ week, kcal }) => week.records > 0 && kcal !== null)

  const row = (cells: string[]) => `| ${cells.join(' | ')} |`
  const head = [
    'Неделя',
    'Дни учёта',
    'Ккал в день учёта',
    ...(withKcal ? ['Дни в норме калорий'] : []),
    ...norms.map((norm) => `${md(norm.name)}: ${normRuleText(norm)}`),
  ]
  const rows = weeks.map(({ monday, week, kcal }) => {
    const name = `${formatPeriod(week.period)}${week.period.to >= today ? ', идёт' : ''}`
    if (week.records === 0) return [name, 'записей нет', ...head.slice(2).map(() => '—')]
    return [
      name,
      `${week.logged} из ${week.elapsed}`,
      kcalText({ ...week.kcal, kcal: week.kcal.kcal / week.logged }),
      ...(withKcal ? [kcal === null ? 'нормы не было' : `${kcalSpanText(kcal)} (${kcalSpanRule(kcal)})`] : []),
      ...norms.map((norm) => normCheckText(norm, checkWeek(norm, index, monday, today))),
    ]
  })

  const wider = period !== null && (first < period.from || weekPeriod(last).to > period.to)
  return [
    '### По неделям',
    '',
    `Недели — целиком, с понедельника по воскресенье${wider ? '; таблица шире выбранного периода, чтобы было с чем сравнить' : ''}.${
      withKcal ? ' «Не ясны» — дни, где калории известны не у всех записей, основной приём не записан или день не закончился.' : ''
    }`,
    '',
    row(head),
    row(head.map(() => '---')),
    ...rows.map(row),
  ]
}

/**
 * Раздел выгрузки — дневником: недели таблицей (Р-83), дальше месяц с итогом
 * и основанием, под ним день строкой с порциями и калориями и приёмы
 * подпунктами. Месяцы от старых к новым; записи с кривой датой — в конце.
 * Заголовок раздела ставит реестр.
 */
export function intakeMarkdown(
  data: MarkdownData,
  today: DateStr,
  /** За период — по дню записи; кривая дата в период не попадает (Р-34). Таблица недель бывает шире. */
  period: Period | null = null,
): string {
  const dishes = new Map(data.dishes.map((dish) => [dish.id, dish]))
  const days = byDay(period === null ? data.intake : data.intake.filter((record) => inPeriod(record.date, period)))
  const lines = weeksMarkdown(data, dishes, period, today)
  if (days.size === 0) return lines.length === 0 ? 'Записей нет.' : [...lines, '', 'За выбранный период записей нет.'].join('\n')

  const dated = [...days.keys()].filter(isDateStr).sort()
  const crooked = [...days.keys()].filter((date) => !isDateStr(date)).sort()

  for (let index = 0; index < dated.length; ) {
    const month = (dated[index] as DateStr).slice(0, 7)
    const inMonth = dated.filter((date) => inPeriod(date, monthPeriod(month)))
    const records = inMonth.flatMap((date) => days.get(date) ?? [])
    if (lines.length > 0) lines.push('')
    lines.push(`### ${feedHeading(month)}`, '', monthLine(inMonth.length, records, dishes), '')
    for (const date of inMonth) lines.push(...dayLines(dayLabel(date), days.get(date) ?? [], dishes))
    index += inMonth.length
  }

  if (crooked.length > 0) {
    if (lines.length > 0) lines.push('')
    lines.push('### Дата не разобрана', '')
    for (const date of crooked) lines.push(...dayLines(`«${md(date)}»`, days.get(date) ?? [], dishes))
  }

  return lines.join('\n')
}
