import { describe, expect, it } from 'vitest'
import {
  AISLE_NAMES,
  AISLES,
  aisleName,
  aisleOf,
  ingredientText,
  readIngredients,
  UNIT_NAMES,
  UNITS,
  unitOf,
} from './ingredients.ts'

describe('единицы и отделы', () => {
  it('единица — подпись по-русски или код, регистр не в счёт', () => {
    for (const unit of UNITS) {
      expect(unitOf(unit)).toBe(unit)
      expect(unitOf(UNIT_NAMES[unit])).toBe(unit)
      expect(unitOf(` ${UNIT_NAMES[unit].toLocaleUpperCase('ru')} `)).toBe(unit)
    }
    expect(unitOf('кг')).toBeNull()
    expect(unitOf(5)).toBeNull()
  })

  it('отдел — подпись по-русски без учёта регистра или код', () => {
    for (const aisle of AISLES) {
      expect(aisleOf(aisle)).toBe(aisle)
      expect(aisleOf(AISLE_NAMES[aisle].toLocaleLowerCase('ru'))).toBe(aisle)
    }
    expect(aisleOf('МОЛОЧНОЕ И ЯЙЦА')).toBe('dairy')
    expect(aisleOf('Рынок')).toBeNull()
  })
})

describe('разбор состава', () => {
  it('единицы по-русски и кодом, отдел без регистра, «по вкусу» без количества', () => {
    const read = readIngredients([
      { product: ' Гречка ', amount: 80, unit: 'г', aisle: 'бакалея' },
      { product: 'Молоко', amount: '200', unit: 'ml', aisle: 'dairy' },
      { product: 'Яйцо', amount: '1,5', unit: 'ШТ' },
      { product: 'Соль', aisle: 'Бакалея' },
      { product: 'Перец', unit: 'г' },
    ])
    expect(read).toEqual({
      ingredients: [
        { product: 'Гречка', amount: 80, unit: 'g', aisle: 'grocery' },
        { product: 'Молоко', amount: 200, unit: 'ml', aisle: 'dairy' },
        { product: 'Яйцо', amount: 1.5, unit: 'pcs' },
        { product: 'Соль', aisle: 'grocery' },
        { product: 'Перец' },
      ],
      notes: [],
    })
  })

  it('пустой список — законен: блюдо не готовят дома', () => {
    expect(readIngredients([])).toEqual({ ingredients: [], notes: [] })
  })

  it('отдел не из списка — не отказ, а «Прочее» с заметкой', () => {
    const read = readIngredients([{ product: 'Сыр', amount: 30, unit: 'г', aisle: 'Рынок' }])
    expect(read).toEqual({
      ingredients: [{ product: 'Сыр', amount: 30, unit: 'g', aisle: 'other' }],
      notes: ['состав, строка 1 — отдел «Рынок» не из списка, записан в «Прочее»'],
    })
  })

  it('кривая строка — отказ с номером строки и причиной', () => {
    const problem = (rows: unknown) => {
      const read = readIngredients(rows)
      return 'problem' in read ? read.problem : null
    }
    const ok = { product: 'Свёкла', amount: 100, unit: 'г' }
    expect(problem('свёкла, морковь')).toBe('состав «свёкла, морковь» — не список')
    expect(problem([ok, 'морковь'])).toBe('состав, строка 2 — не объект с полями')
    expect(problem([{ amount: 5, unit: 'г' }])).toBe('состав, строка 1 — нет продукта ("product")')
    expect(problem([{ product: 7 }])).toBe('состав, строка 1 — продукт «7» — не текст')
    expect(problem([ok, { product: 'Лук', amount: 0, unit: 'г' }])).toBe(
      'состав, строка 2 — количество «0» — не число больше нуля',
    )
    expect(problem([{ product: 'Лук', amount: 'немного', unit: 'г' }])).toBe(
      'состав, строка 1 — количество «немного» — не число больше нуля',
    )
    expect(problem([{ product: 'Лук', amount: 50 }])).toBe('состав, строка 1 — количество без единицы (г, мл, шт)')
    expect(problem([ok, ok, { product: 'Картофель', amount: 1, unit: 'кг' }])).toBe(
      'состав, строка 3 — единица «кг» — не из г, мл, шт',
    )
    expect(problem([{ product: 'Лук', aisle: 3 }])).toBe('состав, строка 1 — отдел «3» — не текст')
  })
})

describe('подписи', () => {
  it('строка — продукт с количеством или «по вкусу»; отдел — «Прочее», если не указан', () => {
    expect(ingredientText({ product: 'Гречка', amount: 80, unit: 'g' })).toBe('Гречка — 80 г')
    expect(ingredientText({ product: 'Яйцо', amount: 1.5, unit: 'pcs' })).toBe('Яйцо — 1,5 шт')
    expect(ingredientText({ product: 'Соль' })).toBe('Соль — по вкусу')
    expect(aisleName({ product: 'Соль', aisle: 'grocery' })).toBe('Бакалея')
    expect(aisleName({ product: 'Соль' })).toBe('Прочее')
  })
})
