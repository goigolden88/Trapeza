import { describe, expect, it } from 'vitest'
import type { Category, Dish, Intake } from '../../app/model.ts'
import { FREQUENT_MAX, frequentDishes, LOOSE_NAME, namesNewDish, newDishOffer, pickSections, searchSections, sectionsSize } from './picker.ts'

const at = '2026-09-16T10:00:00.000Z'

function category(name: string, order: number, fields: Partial<Category> = {}): Category {
  return { id: `cat:${name}`, updatedAt: at, name, order, ...fields }
}

function dish(name: string, categoryName?: string): Dish {
  return { id: `dish:${name}`, updatedAt: at, name, ...(categoryName ? { categoryId: `cat:${categoryName}` } : {}) }
}

let next = 0
function eaten(date: string, name: string, fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${String(next).padStart(3, '0')}`, updatedAt: at, date, meal: 'lunch', dishId: `dish:${name}`, ...fields }
}

const names = (list: readonly Dish[]) => list.map((each) => each.name)

describe('«Частые» — Р-26', () => {
  const live = [dish('Борщ', 'Супы'), dish('Компот', 'Напитки'), dish('Щи', 'Супы'), dish('Плов', 'Второе')]

  it('только бывшее в этом приёме до дня, по частоте; другой приём и сам день не в счёт', () => {
    const intake = [
      eaten('2026-03-10', 'Щи'),
      eaten('2026-03-11', 'Щи'),
      eaten('2026-03-11', 'Компот'),
      eaten('2026-03-11', 'Плов', { meal: 'dinner' }),
      eaten('2026-03-12', 'Борщ'),
    ]
    expect(names(frequentDishes(live, intake, 'lunch', '2026-03-12'))).toEqual(['Щи', 'Компот'])
  })

  it('свежих меньше предела — свежее первым, давнее за ним, даже если бывало чаще — Р-88', () => {
    const intake = [
      eaten('2026-01-04', 'Компот'),
      eaten('2026-01-05', 'Борщ'),
      eaten('2026-01-06', 'Борщ'),
      eaten('2026-03-10', 'Щи'),
    ]
    expect(names(frequentDishes(live, intake, 'lunch', '2026-03-12'))).toEqual(['Щи', 'Борщ', 'Компот'])
  })

  describe('возвращение после перерыва — Р-88', () => {
    // Привычное: чем меньше номер, тем больше дней блюдо было завтраком в октябре.
    const habits = Array.from({ length: FREQUENT_MAX }, (_, n) => dish(`Привычное ${n}`))
    const october = habits.flatMap((each, n) =>
      Array.from({ length: FREQUENT_MAX - n }, (_, back) =>
        eaten(`2026-10-${String(back + 10)}`, each.name, { meal: 'breakfast' }),
      ),
    )
    const all = [dish('Кофе'), ...habits]
    const coffee = eaten('2026-12-24', 'Кофе', { meal: 'breakfast' })

    it('в день возвращения — привычные; назавтра записанное первое, за ним прежние', () => {
      const intake = [...october, coffee]
      expect(names(frequentDishes(all, intake, 'breakfast', '2026-12-24'))).toEqual(names(habits))
      expect(names(frequentDishes(all, intake, 'breakfast', '2026-12-25'))).toEqual(['Кофе', ...names(habits).slice(0, -1)])
    })

    it('не бывшего в этом приёме нет, даже если место осталось; у приёма без истории — пусто', () => {
      const intake = [...october.filter((each) => each.dishId === 'dish:Привычное 0'), coffee, eaten('2026-10-10', 'Привычное 1')]
      expect(names(frequentDishes(all, intake, 'breakfast', '2026-12-25'))).toEqual(['Кофе', 'Привычное 0'])
      expect(frequentDishes(all, intake, 'dinner', '2026-12-25')).toEqual([])
    })

    it('свежих набралось на весь ряд — давнее не вытесняет, как бы часто ни бывало', () => {
      const fresh = Array.from({ length: FREQUENT_MAX + 1 }, (_, n) => dish(`Свежее ${n}`))
      const intake = [...october, ...fresh.map((each) => eaten('2026-12-20', each.name, { meal: 'breakfast' }))]
      expect(names(frequentDishes([...all, ...fresh], intake, 'breakfast', '2026-12-25'))).toEqual(
        names(fresh).slice(0, FREQUENT_MAX),
      )
    })
  })

  it('окно пусто — вся история до дня, как у порядка Р-17', () => {
    const intake = [eaten('2026-02-05', 'Борщ'), eaten('2026-02-06', 'Борщ'), eaten('2026-03-10', 'Компот')]
    expect(names(frequentDishes(live, intake, 'lunch', '2026-09-18'))).toEqual(['Борщ', 'Компот'])
  })

  it('не больше предела; истории нет — пусто', () => {
    const many = Array.from({ length: FREQUENT_MAX + 3 }, (_, n) => dish(`Блюдо ${String(n).padStart(2, '0')}`))
    const intake = many.map((each) => eaten('2026-03-10', each.name))
    expect(frequentDishes(many, intake, 'lunch', '2026-03-12')).toHaveLength(FREQUENT_MAX)
    expect(frequentDishes(live, [], 'lunch', '2026-03-12')).toEqual([])
  })
})

describe('разделы по категориям — Р-26', () => {
  const categories = [
    category('Напитки', 2),
    category('Супы', 0),
    category('Второе', 1, { archived: true }),
    category('Пустая', 3),
    category('Старая', 4, { deleted: true }),
  ]
  const live = [
    dish('Борщ', 'Супы'),
    dish('Щи', 'Супы'),
    dish('Компот', 'Напитки'),
    dish('Плов', 'Второе'),
    dish('Сырок'),
    dish('Пряник', 'Старая'),
  ]

  it('категории в ручном порядке, архивная на месте, пустая не показана; без категории и с удалённой — последними', () => {
    const sections = pickSections(live, categories, [], 'lunch', '2026-03-12')
    expect(sections.map((section) => section.name)).toEqual(['Супы', 'Второе', 'Напитки', LOOSE_NAME])
    expect(sections.at(-1)).toEqual({ id: null, name: LOOSE_NAME, dishes: [dish('Пряник', 'Старая'), dish('Сырок')] })
    expect(sectionsSize(sections)).toBe(live.length)
  })

  it('внутри категории — по частоте в этом приёме, затем по названию', () => {
    const intake = [eaten('2026-03-10', 'Щи'), eaten('2026-03-11', 'Щи'), eaten('2026-03-11', 'Борщ', { meal: 'dinner' })]
    const soups = pickSections(live, categories, intake, 'lunch', '2026-03-12')[0]
    expect(names(soups?.dishes ?? [])).toEqual(['Щи', 'Борщ'])
  })

  it('поиск — те же разделы, только найденное; регистр и «ё» не в счёт; пустой запрос — всё', () => {
    const extra = [...live, dish('Ёжики', 'Второе')]
    const sections = pickSections(extra, categories, [], 'lunch', '2026-03-12')
    const found = searchSections(sections, ' ЕЖ ')
    expect(found.map((section) => [section.name, names(section.dishes)])).toEqual([['Второе', ['Ёжики']]])
    expect(searchSections(sections, 'щ').map((section) => section.name)).toEqual(['Супы'])
    expect(searchSections(sections, '')).toEqual(sections)
    expect(searchSections(sections, 'нет такого')).toEqual([])
  })
})

describe('название нового блюда или поиск — Р-95', () => {
  const sections = pickSections([dish('Борщ', 'Супы'), dish('Рис с овощами')], [category('Супы', 0)], [], 'lunch', '2026-03-12')

  it.each([
    ['бор', false, 'нашёлся борщ — поиск'],
    ['Борщ', false, 'точное название — тоже поиск'],
    ['Рис', false, 'нашёлся «Рис с овощами» — поиск, хоть «Завести „Рис“» и предложено'],
    ['кутья', true, 'не нашлось ничего — новое блюдо'],
    ['', false, 'пусто'],
    ['   ', false, 'одни пробелы'],
  ])('«%s» — %s: %s', (query, expected) => {
    expect(namesNewDish(query, sections)).toBe(expected)
  })

  it('блюд ещё нет — любое название новое', () => {
    expect(namesNewDish('Борщ', [])).toBe(true)
  })
})

describe('новое блюдо из поиска — Р-36, Р-84', () => {
  const pizza = { ...dish('Пицца'), archived: true }
  const gone = { ...dish('Шаурма'), deleted: true }

  it('ничего похожего — завести с названием запроса без лишних пробелов', () => {
    expect(newDishOffer('  пицца   с грибами ', [dish('Борщ')])).toEqual({ kind: 'create', name: 'пицца с грибами' })
  })

  it('нашлись похожие, а точного нет — завести: «Рис» при «Рис с овощами»', () => {
    expect(newDishOffer('Рис', [dish('Рис с овощами')])).toEqual({ kind: 'create', name: 'Рис' })
  })

  it('точное есть — ничего; регистр и пробелы не в счёт; пустой запрос — тоже ничего', () => {
    const rice = [dish('Рис с овощами'), dish('Рис')]
    for (const query of ['Рис', 'рис ', 'РИС', '   ']) expect(newDishOffer(query, rice)).toBeNull()
  })

  it('то же название в архиве — вернуть его, регистр и «ё» не в счёт; надгробие — заводится заново', () => {
    expect(newDishOffer('ПИЦЦА', [pizza])).toEqual({ kind: 'restore', dish: pizza })
    expect(newDishOffer('пицца', [pizza, dish('Пицца с грибами')])).toEqual({ kind: 'restore', dish: pizza })
    expect(newDishOffer('шаурма', [gone])).toEqual({ kind: 'create', name: 'шаурма' })
  })

  it('двойник в архиве не заслоняет живое блюдо с тем же названием', () => {
    expect(newDishOffer('пицца', [pizza, { ...dish('Пицца'), id: 'dish:пицца:2' }])).toBeNull()
  })
})
