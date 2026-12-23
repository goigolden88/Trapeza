import { describe, expect, it } from 'vitest'
import type { Category, Dish, Intake } from '../../app/model.ts'
import {
  chosenParts,
  FILL_LIMIT,
  fillBatch,
  fillGaps,
  fillGapsText,
  fillRequest,
  type FillData,
} from './fill.ts'

const at = '2026-12-23T10:00:00.000Z'

function dish(name: string, fields: Partial<Dish> = {}): Dish {
  return { id: `dish:${name}`, updatedAt: at, name, ...fields }
}

function eaten(name: string, date: string, fields: Partial<Intake> = {}): Intake {
  return { id: `${name}${date}${fields.meal ?? ''}`, updatedAt: at, date, meal: 'lunch', dishId: `dish:${name}`, ...fields }
}

const drinks: Category = { id: 'cat:напитки', updatedAt: at, name: 'Напитки', order: 1 }
const soups: Category = { id: 'cat:супы', updatedAt: at, name: 'Супы', order: 0 }
const old: Category = { id: 'cat:старое', updatedAt: at, name: 'Старое', order: 2, archived: true }

const full = { categoryId: soups.id, kcalPortion: 100, ingredients: [] }
const data = (fields: Partial<FillData>): FillData => ({ categories: [soups, drinks, old], dishes: [], intake: [], ...fields })

describe('чего не хватает', () => {
  it('калории — когда порцию не посчитать; `[]` в составе — заполнен; архив и удалённые не просятся', () => {
    const gaps = fillGaps(
      data({
        dishes: [
          dish('Щи', full),
          dish('Вода', { ...full, kcalPortion: 0 }),
          dish('Чай', { ingredients: [] }),
          dish('Борщ', { ...full, kcalPortion: undefined, kcal100: 50 }),
          dish('Каша', { ...full, ingredients: undefined }),
          dish('Архивное', { archived: true }),
          dish('Удалённое', { deleted: true }),
        ],
      }),
    )
    expect(gaps).toEqual([
      { part: 'kcal', count: 2 },
      { part: 'ingredients', count: 1 },
      { part: 'category', count: 1 },
    ])
    expect(fillGapsText(gaps)).toBe('калорий — у 2 блюд, состава — у 1, категории — у 1')
    expect(fillGapsText([{ part: 'ingredients', count: 1 }])).toBe('состава — у 1 блюда')
  })

  it('всё заполнено — пусто; своих категорий нет — категория не просится', () => {
    expect(fillGaps(data({ dishes: [dish('Щи', full)] }))).toEqual([])
    expect(fillGaps(data({ dishes: [dish('Щи', { ...full, categoryId: undefined })], categories: [old] }))).toEqual([])
  })

  it('выбрано: сначала калории; заполнились — следующее из недостающего; снял всё — пусто', () => {
    const gaps = [{ part: 'kcal', count: 1 }, { part: 'ingredients', count: 1 }] as const
    expect(chosenParts(null, gaps)).toEqual(['kcal'])
    expect(chosenParts(['ingredients', 'kcal'], gaps)).toEqual(['kcal', 'ingredients'])
    expect(chosenParts([], gaps)).toEqual([])
    expect(chosenParts(null, gaps.slice(1))).toEqual(['ingredients'])
    expect(chosenParts(['kcal'], gaps.slice(1))).toEqual(['ingredients'])
  })
})

describe('блюда захода', () => {
  it('только те, кому не хватает выбранного; первыми — те, что ели в большее число дней', () => {
    const dishes = [dish('Щи', full), dish('Борщ'), dish('Каша'), dish('Чай'), dish('Суп', { kcalPortion: 1 })]
    const intake = [
      eaten('Чай', '2026-12-01'),
      eaten('Чай', '2026-12-02'),
      // Один день, сколько бы записей в нём ни было; удалённая — не в счёт.
      eaten('Каша', '2026-12-01'),
      eaten('Каша', '2026-12-01', { meal: 'dinner' }),
      eaten('Каша', '2026-12-01', { meal: 'snack' }),
      eaten('Борщ', '2026-12-03', { deleted: true }),
      eaten('Щи', '2026-12-03'),
    ]
    const names = (parts: Parameters<typeof fillBatch>[1]) =>
      fillBatch(data({ dishes, intake }), parts).dishes.map((each) => each.name)
    expect(names(['kcal'])).toEqual(['Чай', 'Каша', 'Борщ'])
    expect(names(['kcal', 'ingredients'])).toEqual(['Чай', 'Каша', 'Борщ', 'Суп'])
    expect(names([])).toEqual([])
  })

  it('не больше предела, остальные — числом', () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => dish(`Блюдо ${index}`))
    const over = fillBatch(data({ dishes: many(FILL_LIMIT + 35) }), ['kcal'])
    expect(over.dishes).toHaveLength(FILL_LIMIT)
    expect(over.rest).toBe(35)
    expect(fillBatch(data({ dishes: many(FILL_LIMIT) }), ['kcal']).rest).toBe(0)
  })
})

describe('текст запроса', () => {
  const dishes = [
    dish('Чай'),
    dish('Борщ', { portionGrams: 300, categoryId: soups.id }),
    dish('Сырок "Б"', { kcal100: 400, ingredients: [] }),
  ]

  it('у каждого блюда — чего именно не хватает и что известно; сколько блюд — числом', () => {
    const text = fillRequest(dishes, ['kcal', 'ingredients'], [soups])
    expect(text).toContain('Список — 3 блюда:')
    expect(text.split('\n').slice(-3)).toEqual([
      '- "Чай" — "portionGrams" и "kcal100", "ingredients"',
      '- "Борщ" — "kcal100", "ingredients"; известно: порция 300 г · категория «Супы»',
      '- "Сырок \\"Б\\"" — "portionGrams"; известно: 400 ккал/100 г',
    ])
  })

  it('категории — списком своих, без архивных, и новых не придумывать; не просили — о них ни слова', () => {
    const text = fillRequest(dishes, ['category'], [soups, drinks, old])
    expect(text).toContain('только из моих категорий: «Супы», «Напитки». Новых не придумывай')
    expect(text).not.toContain('Старое')
    expect(text).toContain('- "Чай" — "category"')
    expect(text).not.toContain('"kcalPortion"')
    expect(fillRequest(dishes, ['kcal'], [soups])).not.toContain('"category"')
  })
})
