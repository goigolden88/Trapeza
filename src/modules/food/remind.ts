/**
 * О чём напоминает учёт еды (Р-30): сегодня ничего не записано или вчера не
 * записан основной приём и у него нет отметки «Не было» (Р-29, Р-59).
 * Снятый в «Основных приёмах» приём не напоминается. О вчерашнем судит то же
 * правило, что у «Как обычно?» (`missedYesterday`, Р-85): о перерыве —
 * ни слова, как и на экране.
 *
 * Вчерашний день, а не сегодняшние приёмы: без звонка проверку будит браузер,
 * время выбирает он, и в одиннадцать утра «обед не записан» было бы ложью.
 * Вчерашний день закончился — пропуск в нём настоящий.
 *
 * Перестал записывать — зовёт несколько дней и замолкает до новой записи
 * (Р-77). Сколько дней, считает ядро (`stillAsking`); здесь — от какого дня
 * считать и слова последнего раза.
 *
 * Чистые функции: зовёт их `notify.ts` — и из service worker, и по кнопке
 * «Проверить», и на дни вперёд, когда ставится план звонков.
 */

import { isDateStr, type DateStr } from '../../shared/core/dates.ts'
import type { Intake, Meal, Skip } from '../../app/model.ts'
import { MEAL_NAMES } from './labels.ts'
import { missedYesterday } from './usual.ts'

export type Notice = { title: string; body: string }

/**
 * Тема «не записанный день». Имя уходит на сервер звонков, поэтому условное:
 * по делу она называлась бы `day` (Я-51 «FamilyCore»). После выпуска не
 * меняется и другой теме не достаётся.
 */
export const DAY_TOPIC = 't1'

/** Во сколько напоминать, пока человек не выбрал своё время. */
export const REMIND_AT = '20:00'

const TO_TODAY = 'На «Сегодня» — «Как обычно?» одним тапом.'

/** Приписка последнего раза: дальше тишина, и о ней сказано заранее. */
const LAST_TIME = 'Больше не напомню, пока не появится запись.'

/**
 * День последней записи человека, не позже `day`; null — записей нет. Запись —
 * приём еды или отметка «Не было»: загрузка блюд, составов и рецептов — нет.
 */
export function lastEntryDay(intake: readonly Intake[], skips: readonly Skip[], day: DateStr): DateStr | null {
  let last: DateStr | null = null
  for (const { date, deleted } of [...intake, ...skips]) {
    if (deleted || !isDateStr(date) || date > day) continue
    if (last === null || date > last) last = date
  }
  return last
}

/**
 * Напоминание о незаполненном дне. Null — напоминать не о чем. `skipped` —
 * ключи отметок «Не было» (`skippedKeys`), `mains` — основные приёмы,
 * `lastTime` — сегодня зовёт в последний раз.
 */
export function unfilledNotice(
  intake: readonly Intake[],
  today: DateStr,
  skipped: readonly string[],
  mains: readonly Meal[],
  lastTime = false,
): Notice | null {
  const notice = unfilled(intake, today, skipped, mains)
  return notice && lastTime ? { ...notice, body: `${notice.body} ${LAST_TIME}` } : notice
}

function unfilled(
  intake: readonly Intake[],
  today: DateStr,
  skipped: readonly string[],
  mains: readonly Meal[],
): Notice | null {
  const missed = missedYesterday(intake, skipped, today, mains)
  const todayEmpty = !intake.some((record) => !record.deleted && record.date === today)

  if (missed.length > 0) {
    const names = missed.map((meal) => MEAL_NAMES[meal].toLowerCase()).join(', ')
    return {
      title: `Вчера не ${missed.length === 1 ? 'записан' : 'записаны'}: ${names}`,
      body: todayEmpty ? `И сегодня пока ничего. ${TO_TODAY}` : TO_TODAY,
    }
  }
  if (todayEmpty) {
    return { title: 'Сегодня ничего не записано', body: 'Одним тапом — блюдо на «Сегодня»; привычное — «Как обычно?» и шаблоны.' }
  }
  return null
}
