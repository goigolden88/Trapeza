import { describe, expect, it } from 'vitest'
import { ASK_SPANS, askPeriod, askSpans } from '../shared/core/ask.ts'
import { formatPeriod } from '../shared/core/dates.ts'
import { SYNCED_STORES } from '../app/model.ts'
import { createKcalNorm } from '../modules/food/kcalNorm.ts'
import { KIND_ORDER, type Data } from '../registry.ts'
import { ASK_QUESTIONS, ASK_SECTIONS, ASK_UNKNOWN, askMarkdown } from './ask.ts'

const at = '2026-12-01T10:00:00.000Z'
const day = '2026-12-21'

function empty(): Data {
  return Object.fromEntries(SYNCED_STORES.map((store) => [store, []])) as unknown as Data
}

function withDays(): Data {
  const data = empty()
  data.dishes.push({ id: 'dish:каша', updatedAt: at, name: 'Каша' })
  data.intake.push(
    { id: 'a', updatedAt: at, date: '2026-12-20', meal: 'breakfast', dishId: 'dish:каша' },
    { id: 'b', updatedAt: at, date: '2026-12-15', meal: 'lunch', dishId: 'dish:каша' },
    { id: 'c', updatedAt: at, date: '2026-12-10', meal: 'dinner', dishId: 'dish:каша' },
  )
  return data
}

describe('«Спросить ИИ»: выгрузка за период', () => {
  const sections = ASK_SECTIONS.map((each) => each.id)

  it('разделы — все виды записей, в их порядке', () => {
    expect(sections).toEqual(KIND_ORDER)
  })

  it('за 7 дней — только дни периода, период назван в шапке', () => {
    const period = askPeriod('week', day)
    const text = askMarkdown(withDays(), day, period, sections)
    expect(text).toContain(`Период: ${formatPeriod(period)}.`)
    expect(text).toContain('## Еда')
    expect(text).toContain('- 20.12, ')
    expect(text).toContain('- 15.12, ')
    expect(text).not.toContain('10.12')
    expect(text).not.toContain('Разделы:')
  })

  it('недели для сравнения — шире периода, перед днями; калории дня — с основанием (Р-83)', () => {
    const data = withDays()
    data.dishes[0] = { id: 'dish:каша', updatedAt: at, name: 'Каша', kcalPortion: 200 }
    data.meals.push(createKcalNorm({ min: 150 }, '2026-12-14', at))
    const text = askMarkdown(data, day, askPeriod('week', day), sections)
    // Первая запись — 10 декабря, четверг: раньше её недели строк нет.
    expect(text.split('\n').filter((line) => /^\| \d/.test(line))).toEqual([
      '| 7–13 декабря 2026 | 1 из 7 | 200 ккал по 1 из 1 записи | нормы не было |',
      '| 14–20 декабря 2026 | 2 из 7 | 200 ккал по 2 из 2 записей | в норме 2 дня из 2 (не меньше 150 ккал в день) |',
      '| 21–27 декабря 2026, идёт | записей нет | — | — |',
    ])
    expect(text).toContain('таблица шире выбранного периода')
    expect(text.indexOf('### По неделям')).toBeLessThan(text.indexOf('- 15.12, '))
    expect(text).toContain('- 20.12, вс — 1 порция · 200 ккал по 1 из 1 записи')
  })

  it('пустой период — «Записей нет.»', () => {
    const period = { from: '2026-11-01', to: '2026-11-07' } as const
    expect(askMarkdown(withDays(), day, period, sections)).toContain('## Еда\n\nЗаписей нет.')
  })
})

describe('«Спросить ИИ»: вопросы', () => {
  it('три готовых вопроса с разными id', () => {
    expect(ASK_QUESTIONS.map((each) => each.label)).toEqual(['Покупки на неделю', 'Разбор питания', 'Что изменилось'])
    expect(new Set(ASK_QUESTIONS.map((each) => each.id)).size).toBe(ASK_QUESTIONS.length)
  })

  it('каждый открывается с «Месяцем», «Всё время» не появляется — Р-87', () => {
    expect(ASK_QUESTIONS.map((each) => [each.id, each.span])).toEqual([
      ['shopping', 'month'],
      ['diet', 'month'],
      ['changes', 'month'],
    ])
    expect(askSpans(ASK_QUESTIONS)).toEqual(ASK_SPANS)
  })

  it('в текстах и в оговорке нет цифр: число устарело бы молча', () => {
    for (const each of ASK_QUESTIONS) expect(each.text).not.toMatch(/\d/)
    expect(ASK_UNKNOWN).not.toMatch(/\d/)
  })

  it('оговорка: калорийность — оценка, норму калорий человек поставил сам (Р-83)', () => {
    expect(ASK_UNKNOWN).toContain('оценка')
    expect(ASK_UNKNOWN).toContain('Норму калорий, если она есть, человек поставил себе сам')
  })
})
