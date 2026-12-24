import { describe, expect, it } from 'vitest'
import type { Intake, Skip } from '../../app/model.ts'
import { lastEntryDay, unfilledNotice } from './remind.ts'
import { MAIN_MEALS, skipKey } from './skips.ts'

const at = '2026-09-16T10:00:00.000Z'
const today = '2026-09-19'
const yesterday = '2026-09-18'

let next = 0
function eaten(date: string, meal: Intake['meal'], fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${next}`, updatedAt: at, date, meal, dishId: 'dish:каша', ...fields }
}

/** Учёт шёл и до вчера: без этого о вчерашнем не напоминают вовсе — Р-85. */
const before = eaten('2026-09-17', 'snack')

const fullYesterday = [eaten(yesterday, 'breakfast'), eaten(yesterday, 'lunch'), eaten(yesterday, 'dinner')]

describe('напоминание о незаполненном дне — Р-30', () => {
  it('вчера всё записано и сегодня есть запись — напоминать не о чем', () => {
    expect(unfilledNotice([...fullYesterday, eaten(today, 'snack')], today, [], MAIN_MEALS)).toBeNull()
  })

  it('сегодня ни одной записи — даже перекус считается записью', () => {
    expect(unfilledNotice(fullYesterday, today, [], MAIN_MEALS)).toEqual({
      title: 'Сегодня ничего не записано',
      body: 'Одним тапом — блюдо на «Сегодня»; привычное — «Как обычно?» и шаблоны.',
    })
  })

  it('вчера не записан один приём — называется; перекус вчера не в счёт', () => {
    const intake = [before, eaten(yesterday, 'breakfast'), eaten(yesterday, 'lunch'), eaten(yesterday, 'snack'), eaten(today, 'breakfast')]
    expect(unfilledNotice(intake, today, [], MAIN_MEALS)).toEqual({
      title: 'Вчера не записан: ужин',
      body: 'На «Сегодня» — «Как обычно?» одним тапом.',
    })
  })

  it('вчера пропущено несколько и сегодня пусто — всё в одном уведомлении', () => {
    expect(unfilledNotice([before, eaten(yesterday, 'lunch')], today, [], MAIN_MEALS)).toEqual({
      title: 'Вчера не записаны: завтрак, ужин',
      body: 'И сегодня пока ничего. На «Сегодня» — «Как обычно?» одним тапом.',
    })
  })

  it('«Не было» — не пропуск; удалённая запись — не запись', () => {
    const intake = [before, eaten(yesterday, 'breakfast'), eaten(yesterday, 'lunch', { deleted: true }), eaten(today, 'lunch')]
    expect(unfilledNotice(intake, today, [skipKey(yesterday, 'dinner')], MAIN_MEALS)?.title).toBe('Вчера не записан: обед')
    expect(unfilledNotice(intake, today, [skipKey(yesterday, 'dinner'), skipKey(yesterday, 'lunch')], MAIN_MEALS)).toBeNull()
  })

  it('снятый в «Основных приёмах» — не пропуск — Р-59', () => {
    const intake = [before, eaten(yesterday, 'lunch'), eaten(yesterday, 'dinner'), eaten(today, 'lunch')]
    expect(unfilledNotice(intake, today, [], MAIN_MEALS)?.title).toBe('Вчера не записан: завтрак')
    expect(unfilledNotice(intake, today, [], ['lunch', 'dinner'])).toBeNull()
  })

  it('перед вчера записей не было — о вчера ни слова, о пустом сегодня — как всегда — Р-85', () => {
    const intake = [eaten('2026-08-01', 'lunch'), eaten(yesterday, 'lunch')]
    expect(unfilledNotice(intake, today, [], MAIN_MEALS)?.title).toBe('Сегодня ничего не записано')
    expect(unfilledNotice([...intake, eaten(today, 'lunch')], today, [], MAIN_MEALS)).toBeNull()
  })

  it('в последний раз — сказано, что дальше тишина; не о чем — и сказать нечего — Р-77', () => {
    expect(unfilledNotice(fullYesterday, today, [], MAIN_MEALS, true)?.body).toMatch(/ Больше не напомню, пока не появится запись\.$/)
    expect(unfilledNotice([...fullYesterday, eaten(today, 'lunch')], today, [], MAIN_MEALS, true)).toBeNull()
  })
})

describe('день последней записи — Р-77', () => {
  const skip = (date: string, fields: Partial<Skip> = {}): Skip => ({ id: `s${date}`, updatedAt: at, date, meal: 'lunch', ...fields })

  it('поздний из еды и отметок «Не было»; нет ни того ни другого — null', () => {
    expect(lastEntryDay([], [], today)).toBeNull()
    expect(lastEntryDay([eaten('2026-09-15', 'lunch'), eaten('2026-09-10', 'lunch')], [skip('2026-09-12')], today)).toBe('2026-09-15')
    expect(lastEntryDay([eaten('2026-09-10', 'lunch')], [skip('2026-09-12')], today)).toBe('2026-09-12')
  })

  it('не позже спрошенного дня; удалённое и испорченная дата — не в счёт', () => {
    const intake = [eaten('2026-09-10', 'lunch'), eaten('2026-09-20', 'lunch'), eaten(today, 'lunch', { deleted: true }), eaten('2026-09-1', 'lunch')]
    expect(lastEntryDay(intake, [skip(yesterday, { deleted: true })], today)).toBe('2026-09-10')
  })
})
