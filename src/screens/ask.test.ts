import { describe, expect, it } from 'vitest'
import { askPeriod } from '../shared/core/ask.ts'
import { formatPeriod } from '../shared/core/dates.ts'
import { SYNCED_STORES } from '../app/model.ts'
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

  it('пустой период — «Записей нет.»', () => {
    const period = { from: '2026-11-01', to: '2026-11-07' } as const
    expect(askMarkdown(withDays(), day, period, sections)).toContain('## Еда\n\nЗаписей нет.')
  })
})

describe('«Спросить ИИ»: вопросы', () => {
  it('два готовых вопроса с разными id', () => {
    expect(ASK_QUESTIONS.map((each) => each.label)).toEqual(['Покупки на неделю', 'Разбор питания'])
    expect(new Set(ASK_QUESTIONS.map((each) => each.id)).size).toBe(ASK_QUESTIONS.length)
  })

  it('в текстах и в оговорке нет цифр: число устарело бы молча', () => {
    for (const each of ASK_QUESTIONS) expect(each.text).not.toMatch(/\d/)
    expect(ASK_UNKNOWN).not.toMatch(/\d/)
  })
})
