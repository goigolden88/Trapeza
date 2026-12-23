import { describe, expect, it } from 'vitest'
import type { Dish,Intake, Norm } from '../../app/model.ts'
import { monthNormText, monthSummary, viewedMonth } from './month.ts'
import { indexDays } from './norms.ts'

/**
 * Итог месяца (Р-61, Р-72): дни, записи и ккал — по календарю, нормы —
 * неделями. Февраль 2026 начинается в воскресенье: его недели — 26 января –
 * 1 февраля, 2–8, 9–15, 16–22 февраля; неделя 23 февраля – 1 марта — уже
 * мартовская, хотя её дни до 28-го — в феврале.
 */

const at = '2026-02-11T09:00:00.000Z'
const FEB = '2026-02'

const dishes = new Map<string, Dish>(
  (
    [
      { id: 'dish:Торт', updatedAt: at, name: 'Торт', categoryId: 'cat:Сладости', kcalPortion: 300 },
      { id: 'dish:Каша', updatedAt: at, name: 'Каша', kcalPortion: 200 },
      { id: 'dish:Сырок', updatedAt: at, name: 'Сырок' },
    ] satisfies Dish[]
  ).map((dish) => [dish.id, dish]),
)
const sweet: Norm = { id: '01NORMSWEET', updatedAt: at, name: 'Сладкое', categoryIds: ['cat:Сладости'], maxDays: 2, order: 0 }

let next = 0
function eaten(date: string, dish: string, fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${next}`, updatedAt: at, date, meal: 'lunch', dishId: `dish:${dish}`, ...fields }
}

function month(intake: Intake[], today: string, norms: Norm[] = [sweet], of = FEB) {
  return monthSummary(intake, dishes, norms,indexDays(intake, dishes), of, today)
}

describe('какой месяц — Р-61', () => {
  it('месяц из адреса; кривой, пустой и будущий — текущий', () => {
    expect(viewedMonth('2025-12', '2026-02-11')).toBe('2025-12')
    expect(viewedMonth(null, '2026-02-11')).toBe(FEB)
    expect(viewedMonth('', '2026-02-11')).toBe(FEB)
    expect(viewedMonth('2026-13', '2026-02-11')).toBe(FEB)
    expect(viewedMonth('2026-03', '2026-02-11')).toBe(FEB)
  })
})

describe('дни, записи и ккал — по календарю, недели — для норм (Р-72)', () => {
  it('недели февраля для норм — четыре, с 26 января по 22 февраля', () => {
    const feb = month([], '2026-03-10')
    expect(feb.weeks.map((week) => week.from)).toEqual(['2026-01-26', '2026-02-02', '2026-02-09', '2026-02-16'])
    expect(feb.span).toEqual({ from: '2026-01-26', to: '2026-02-22' })
  })

  it('1 и 23–28 февраля — в феврале, 26–31 января — нет', () => {
    const january = ['26', '27', '28', '29', '30', '31'].map((day) => eaten(`2026-01-${day}`, 'Торт'))
    const february = ['01', '23', '24', '25', '26', '27', '28'].map((day) => eaten(`2026-02-${day}`, 'Каша'))
    const intake = [...january, ...february]
    const feb = month(intake, '2026-03-10')
    expect(feb).toMatchObject({ records: 7, logged: 7, elapsed: 28, days: 28 })
    expect(feb.kcal).toEqual({ kcal: 1400, counted: 7, total: 7 })
    // Норма судит прежние недели: в первой сладкое — шесть дней января.
    expect(feb.norms[0]).toMatchObject({ counted: 1, met: 0, open: 0, empty: 3 })
    expect(month(intake, '2026-03-10', [sweet], '2026-01').records).toBe(6)
    expect(month(intake, '2026-03-10', [sweet], '2026-03').records).toBe(0)
  })

  it('28–31 декабря — в декабре и 31-го, и 1-го; январь пуст', () => {
    const intake = ['28', '29', '30', '31'].map((day) => eaten(`2026-12-${day}`, 'Каша'))
    const december = { records: 4, logged: 4, elapsed: 31, days: 31, kcal: { kcal: 800, counted: 4, total: 4 } }
    expect(month(intake, '2026-12-31', [sweet], '2026-12')).toMatchObject({ ...december, current: true })
    const closed = month(intake, '2027-01-01', [sweet], '2026-12')
    expect(closed).toMatchObject({ ...december, current: false })
    expect(closed.span).toEqual({ from: '2026-11-30', to: '2026-12-27' })
    expect(month(intake, '2027-01-01', [sweet], '2027-01')).toMatchObject({ records: 0, logged: 0, elapsed: 1, current: true })
  })

  it('месяц идёт, пока сегодня в нём, а не пока идёт его неделя', () => {
    // 26 января идёт первая февральская неделя, 23 февраля — уже мартовская.
    expect(month([], '2026-01-26').current).toBe(false)
    expect(month([], '2026-02-23')).toMatchObject({ current: true, elapsed: 23 })
    expect(month([], '2026-02-28').current).toBe(true)
    expect(month([], '2026-03-01').current).toBe(false)
  })
})

describe('итог месяца — с основанием (Р-01, Р-61)', () => {
  const intake = [
    eaten('2026-02-02', 'Торт'),
    eaten('2026-02-02', 'Каша'),
    eaten('2026-02-03', 'Торт'),
    eaten('2026-02-10', 'Сырок'),
    eaten('2026-02-11', 'Каша', { deleted: true }),
    eaten('2026-02-17', 'Каша', { portions: 2 }),
  ]

  it('закончившийся: дни учёта из всех дней месяца, ккал по известным', () => {
    const feb = month(intake, '2026-03-10')
    expect(feb).toMatchObject({ records: 5, logged: 4, elapsed: 28, current: false })
    expect(feb.kcal).toEqual({ kcal: 1200, counted: 4, total: 5 })
  })

  it('идущий: дни — из наступивших с первого числа', () => {
    // Запись 17-го — днём вперёд: экран такой не пишет, но в месяце она есть
    // и в счёте, как день вперёд в сводке недели.
    const feb = month(intake, '2026-02-11')
    expect(feb).toMatchObject({ records: 5, logged: 4, elapsed: 11, days: 28, current: true })
  })

  it('без записей — ноль записей, а не ноль калорий', () => {
    const feb = month([], '2026-03-10')
    expect(feb).toMatchObject({ records: 0, logged: 0, kcal: { kcal: 0, counted: 0, total: 0 } })
  })
})

describe('нормы за месяц — числом недель (Р-24, Р-61)', () => {
  it('закончившиеся недели: выполнена, провалена, без записей', () => {
    const intake = [
      // 2–8: сладкое в трёх днях — провалена.
      eaten('2026-02-02', 'Торт'),
      eaten('2026-02-03', 'Торт'),
      eaten('2026-02-04', 'Торт'),
      // 9–15: каждый день учёт, сладкое в одном — выполнена.
      ...['09', '10', '11', '12', '13', '14', '15'].map((day) => eaten(`2026-02-${day}`, day === '09' ? 'Торт' : 'Каша')),
      // 16–22: учёт в двух днях без сладкого — не ясна.
      eaten('2026-02-16', 'Каша'),
      eaten('2026-02-17', 'Каша'),
    ]
    const [line] = month(intake, '2026-03-10').norms
    expect(line).toMatchObject({ counted: 2, met: 1, open: 1, empty: 1, pending: false })
    expect(line && monthNormText(line)).toBe('выполнена в 1 неделе из 2 · 1 неделя не ясна · 1 неделя без записей')
  })

  it('идущая судится досрочно, когда исход ясен; иначе — «идущая неделя пока не ясна»', () => {
    const failed = ['09', '10', '11'].map((day) => eaten(`2026-02-${day}`, 'Торт'))
    expect(month(failed, '2026-02-11').norms[0]).toMatchObject({ counted: 1, met: 0, pending: false })

    const [line] = month([eaten('2026-02-09', 'Торт')], '2026-02-11').norms
    expect(line).toMatchObject({ counted: 0, pending: true })
    expect(line && monthNormText(line)).toBe('недель в счёт нет · 2 недели без записей · идущая неделя пока не ясна')
  })

  it('недели до понедельника `since` не судятся; день начала — в тексте', () => {
    const since = { ...sweet, since: '2026-02-10' }
    const intake = [eaten('2026-02-02', 'Каша'), ...['16', '17', '18', '19', '20', '21', '22'].map((day) => eaten(`2026-02-${day}`, 'Каша'))]
    const [line] = month(intake, '2026-03-10', [since]).norms
    expect(line).toMatchObject({ before: 3, counted: 1, met: 1 })
    expect(line && monthNormText(line)).toBe('с 10 февраля 2026 · выполнена в 1 неделе из 1')
  })

  it('удалённой нормы нет', () => {
    expect(month([], '2026-03-10', [{ ...sweet, deleted: true }]).norms).toEqual([])
  })
})
