import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Intake, Skip } from './app/model.ts'
import { db } from './app/core.ts'
import { addDays } from './shared/core/dates.ts'
import { MAIN_MEALS, skippedKeys } from './modules/food/skips.ts'
import { unansweredMeals } from './modules/food/usual.ts'
import { reminders } from './notify.ts'

/**
 * Напоминание целиком — свои записи, свои правила, счёт дней ядра (Р-30, Р-77).
 * Звонок здесь выключен, и сеть обязана молчать: `fetch` подменён и считается.
 */

const at = '2026-12-21T18:00:00.000Z'
const SUNDAY = '2026-12-20'
const MONDAY ='2026-12-21'
const TUESDAY = '2026-12-22'
const WEDNESDAY = '2026-12-23'
const THURSDAY = '2026-12-24'
const FRIDAY = '2026-12-25'
const LAST = 'Больше не напомню, пока не появится запись.'

const network = vi.fn(() => Promise.reject(new TypeError('в тесте сети нет')))

beforeEach(async () => {
  await db.close().catch(() => {})
  globalThis.indexedDB = new IDBFactory()
  network.mockClear()
  vi.stubGlobal('fetch', network)
})

afterEach(async () => {
  expect(network).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  await db.close().catch(() => {})
})

let next = 0
function eaten(date: string, fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${next}`, updatedAt: at, date, meal: 'lunch', dishId: 'dish:каша', ...fields }
}

function skipped(date: string, fields: Partial<Skip> = {}): Skip {
  next += 1
  return { id: `s${next}`, updatedAt: at, date, meal: 'dinner', ...fields }
}

/** Что напомнило бы в этот день; null — тишина. Темы — те же, что у звонка и у его плана на дни вперёд. */
async function reminder(day: string): Promise<{ title: string; body: string } | null> {
  const topics = (await reminders.bell?.topics(day)) ?? []
  expect(topics.map((topic) => topic.tag)).toEqual(['t1'])
  return topics[0]?.notice ?? null
}

describe('тишина после трёх пустых дней — Р-77', () => {
  it('последняя запись за понедельник: вторник, среда, четверг — зовёт, с пятницы — тишина', async () => {
    // Учёт шёл и до понедельника: иначе о нём самом не напоминают — Р-85.
    await db.put('intake', eaten(SUNDAY))
    await db.put('intake', eaten(MONDAY))
    const first = await reminder(TUESDAY)
    expect(first?.title).toBe('Вчера не записаны: завтрак, ужин')
    expect(first?.body).not.toContain(LAST)
    expect((await reminder(WEDNESDAY))?.body).not.toContain(LAST)
    const third = await reminder(THURSDAY)
    expect(third?.title).toBe('Вчера не записаны: завтрак, обед, ужин')
    expect(third?.body).toBe(`И сегодня пока ничего. На «Сегодня» — «Как обычно?» одним тапом. ${LAST}`)
    expect(await reminder(FRIDAY)).toBeNull()
    expect(await reminder(addDays(MONDAY, 30))).toBeNull()
  })

  it('записей не было никогда — тишина', async () => {
    expect(await reminder(TUESDAY)).toBeNull()
  })

  it('блюда, составы и рецепты — не запись: счёт не сбивают', async () => {
    await db.put('dishes', { id: 'dish:каша', updatedAt: at, name: 'Каша', recipe: 'Варить', ingredients: [{ product: 'Крупа' }] })
    expect(await reminder(TUESDAY)).toBeNull()
    await db.put('intake', eaten(MONDAY))
    await db.put('dishes', { id: 'dish:суп', updatedAt: `${FRIDAY}T10:00:00.000Z`, name: 'Суп' })
    expect(await reminder(FRIDAY)).toBeNull()
  })

  it('одни отметки «Не было» — тоже запись: счёт от них', async () => {
    await db.put('skips', skipped(SUNDAY))
    await db.put('skips', skipped(MONDAY))
    expect((await reminder(TUESDAY))?.title).toBe('Вчера не записаны: завтрак, обед')
    expect((await reminder(THURSDAY))?.body).toContain(LAST)
    expect(await reminder(FRIDAY)).toBeNull()
  })

  it('запись задним числом за вчера — счёт заново', async () => {
    await db.put('intake', eaten(MONDAY))
    expect(await reminder(FRIDAY)).toBeNull()
    await db.put('intake', eaten(THURSDAY))
    const again = await reminder(FRIDAY)
    expect(again?.title).toBe('Вчера не записаны: завтрак, ужин')
    expect(again?.body).not.toContain(LAST)
  })

  it('удалённая запись и запись на будущий день — не в счёт', async () => {
    await db.put('intake', eaten(MONDAY))
    await db.put('intake', eaten(THURSDAY, { deleted: true }))
    await db.put('skips', skipped(THURSDAY, { deleted: true }))
    await db.put('skips', skipped('2026-12-30'))
    await db.put('intake', eaten('2026-12-30'))
    expect(await reminder(FRIDAY)).toBeNull()
  })
})

describe('о вчерашнем — только когда о нём спрашивает «Как обычно?» — Р-85', () => {
  const SATURDAY = addDays(FRIDAY, 1)
  const NOTHING_TODAY = 'Сегодня ничего не записано'

  /** Дни, о которых в этот день спрашивает «Как обычно?», — тем же чтением, что у экрана. */
  async function asksYesterday(day: string): Promise<boolean> {
    const [intake, skips] = await Promise.all([db.getAll('intake'), db.getAll('skips')])
    return unansweredMeals(intake, day, 'dinner', skippedKeys(skips, intake), MAIN_MEALS).some((row) => row.date !== day)
  }

  it('вернулся после долгого перерыва: назавтра о дне возвращения не напоминает', async () => {
    await db.put('intake', eaten('2026-12-01'))
    await db.put('intake', eaten(FRIDAY))
    expect(await reminder(FRIDAY)).toBeNull()
    expect((await reminder(SATURDAY))?.title).toBe(NOTHING_TODAY)
    await db.put('intake', eaten(SATURDAY))
    expect(await reminder(SATURDAY)).toBeNull()
  })

  it('перерыв ровно на границе: вернулся в пятницу и записал — про четверг молчит', async () => {
    await db.put('intake', eaten(MONDAY))
    await db.put('intake', eaten(FRIDAY))
    expect(await reminder(FRIDAY)).toBeNull()
  })

  it('напоминание и экран согласны в каждый день — с перерывом, без него и в первый день учёта', async () => {
    for (const day of [addDays(MONDAY, -9), addDays(MONDAY, -5), MONDAY, FRIDAY, SATURDAY]) await db.put('intake', eaten(day))
    const days = Array.from({ length: 16 }, (_, i) => addDays(MONDAY, i - 9))
    const reminded = []
    const asked = []
    for (const day of days) {
      reminded.push([day, (await reminder(day))?.title.startsWith('Вчера не запис') ?? false])
      asked.push([day, await asksYesterday(day)])
    }
    expect(reminded).toEqual(asked)
    expect(asked.some(([, asks]) => asks)).toBe(true)
  })
})

describe('без звонка напоминает браузер — теми же правилами', () => {
  const shown = vi.fn((_title: string, _options?: NotificationOptions) => Promise.resolve())
  const registration = { scope: 'https://example.test/Trapeza/', showNotification: shown } as unknown as ServiceWorkerRegistration
  const wake = (day: string) => reminders.remind(registration, { now: new Date(`${day}T15:00:00`) })

  beforeEach(() => shown.mockClear())

  it('зовёт раз в день, на третий — в последний раз, дальше молчит', async () => {
    await db.put('intake', eaten(MONDAY))
    expect(await wake(TUESDAY)).toBe('shown')
    expect(await wake(TUESDAY)).toBe('already')
    expect(await wake(WEDNESDAY)).toBe('shown')
    expect(await wake(THURSDAY)).toBe('shown')
    expect(shown.mock.calls.at(-1)?.[1]?.body).toContain(LAST)
    expect(await wake(FRIDAY)).toBe('nothing')
    expect(shown).toHaveBeenCalledTimes(3)
  })

  it('день записан — уведомления нет', async () => {
    for (const meal of ['breakfast', 'lunch', 'dinner'] as const) await db.put('intake', eaten(MONDAY, { meal }))
    await db.put('intake', eaten(TUESDAY))
    expect(await wake(TUESDAY)).toBe('nothing')
    expect(shown).not.toHaveBeenCalled()
  })

  it('ключи дней на устройстве прежние', async () => {
    await db.put('intake', eaten(MONDAY))
    await db.settings.set('reminderLastDay', TUESDAY)
    expect(await wake(TUESDAY)).toBe('already')
  })
})
