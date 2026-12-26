/**
 * Период выгрузки markdown (Р-34): какие месяцы и годы предложить и какой
 * промежуток выбран.
 *
 * Чистые функции: знают только даты. Взято из «Делу Время» с d86f0aa;
 * их номера помечены — «их Р-NN», голые — «Трапезы» (Р-53). Их итоги месяца и года
 * не взяты: итог месяца «Трапезы» — свой, на «Неделе» (Р-61, Р-72,
 * `modules/food/month.ts`), итога года нет.
 */

import {
  formatMonth,
  isDateStr,
  isMonthStr,
  monthOf,
  monthPeriod,
  yearPeriod,
  type DateStr,
  type MonthStr,
  type Period,
} from '../shared/core/dates.ts'

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** «Сентябрь 2026» — заголовком. */
export function monthTitle(month: MonthStr): string {
  return capitalized(formatMonth(month))
}

// ─── Выбор месяца и года (их Р-77), период выгрузки (их Р-79) ─────────────

/**
 * Месяцы для выбора: те, где есть записи, и текущий, свежие сверху. Месяцев
 * без записей нет: с опечаткой в годе — 0202 — их были бы десятки тысяч (Р-95).
 * Кривые и будущие даты не в счёт.
 */
export function monthChoices(dates: readonly string[], today: DateStr): MonthStr[] {
  const months = new Set([monthOf(today)])
  for (const date of dates) if (isDateStr(date) && date <= today) months.add(monthOf(date))
  return [...months].sort().reverse()
}

/** Годы тех же месяцев, свежие сверху, — четырьмя знаками, как их читает `exportSpan`: `0202`. */
export function yearChoices(months: readonly MonthStr[]): string[] {
  return [...new Set(months.map((month) => month.slice(0, 4)))]
}

/** Период выгрузки markdown и его название для шапки файла. Null — за всё время. */
export type ExportSpan = { period: Period; label: string } | null

/** Значение списка: `''` — всё время, `y:2026` — год, `m:2026-02` — месяц. Кривое — всё время. */
export function exportSpan(value: string): ExportSpan {
  const year = /^y:(\d{4})$/.exec(value)?.[1]
  if (year !== undefined) return { period: yearPeriod(Number(year)), label: `${year} год` }
  const month = /^m:(.+)$/.exec(value)?.[1]
  if (month !== undefined && isMonthStr(month)) return { period: monthPeriod(month), label: formatMonth(month) }
  return null
}
