import { describe, expect, it } from 'vitest'
import { addDays, monthPeriod } from '../../shared/core/dates.ts'
import { filterFeed } from '../../shared/core/feed.ts'
import type { Category, Dish, Intake, Norm } from '../../app/model.ts'
import {
  COMPARE_WEEKS,
  dayDetail,
  dayLink,
  intakeFeed,
  intakeMarkdown,
  mealsLine,
  MISSING_DISH,
  type MarkdownData,
} from './feed.ts'
import { createKcalNorm } from './kcalNorm.ts'

const at = '2026-09-16T10:00:00.000Z'
const TODAY = '2026-09-17'

const categories: Category[] = [
  { id: 'cat:сладости', updatedAt: at, name: 'Сладости', order: 0, group: 'Пироги и сладости' },
  { id: 'cat:каши', updatedAt: at, name: 'Каши', order: 1, group: 'Каши' },
]

const dishes: Dish[] = [
  { id: 'dish:каша', updatedAt: at, name: 'Каша', categoryId: 'cat:каши', kcalPortion: 200 },
  { id: 'dish:компот', updatedAt: at, name: 'Компот' },
  { id: 'dish:суп', updatedAt: at, name: 'Суп', portionGrams: 300 },
  { id: 'dish:торт', updatedAt: at, name: 'Торт', categoryId: 'cat:сладости' },
  { id: 'dish:пирог', updatedAt: at, name: 'Пирог', deleted: true },
]

let counter = 0
function eaten(date: string, meal: Intake['meal'], dish: string, fields: Partial<Intake> = {}): Intake {
  counter += 1
  return { id: `i${String(counter).padStart(4, '0')}`, updatedAt: at, date, meal, dishId: `dish:${dish}`, ...fields }
}

const march = [
  eaten('2026-03-02', 'dinner', 'торт', { note: 'у мамы' }),
  eaten('2026-03-02', 'breakfast', 'каша'),
  eaten('2026-03-02', 'breakfast', 'компот', { portions: 2 }),
  eaten('2026-03-02', 'lunch', 'суп', { grams: 450, at: '14:40' }),
  eaten('2026-03-02', 'snack', 'пирог'),
  eaten('2026-03-02', 'snack', 'нет-такого', { deleted: true }),
]

const byId = new Map(dishes.map((dish) => [dish.id, dish]))

describe('строка ленты на день', () => {
  it('приёмы в порядке дня, блюда в порядке записи; порции ×, граммы — «г»; надгробие — своим именем', () => {
    expect(mealsLine(march.filter((record) => !record.deleted), byId)).toBe(
      'Завтрак: Каша, Компот ×2 · Обед: Суп 450 г · Ужин: Торт · Перекус: Пирог',
    )
    expect(mealsLine([eaten('2026-03-03', 'lunch', 'пропало')], byId)).toBe(`Обед: ${MISSING_DISH}`)
  })

  it('под строкой — порции дня и ккал с основанием; ккал не известны ни у одной — без них', () => {
    const live = march.filter((record) => !record.deleted)
    // Каша 1 + Компот 2 + Суп 450/300 + Торт 1 + Пирог 1 = 6,5; ккал — только у каши.
    expect(dayDetail(live, byId)).toBe('6,5 порции · 200 ккал по 1 из 5 записей')
    expect(dayDetail([eaten('2026-03-03', 'lunch', 'компот')], byId)).toBe('1 порция')
  })

  it('строка на день, не на запись; удалённые не в счёт; тап — день на «Сегодня», сегодня — без параметра', () => {
    const items = intakeFeed([...march, eaten(TODAY, 'lunch', 'каша')], dishes, categories, TODAY)
    expect(items.map((item) => [item.id, item.date, item.link])).toEqual([
      ['day:2026-03-02', '2026-03-02', '/?day=2026-03-02'],
      [`day:${TODAY}`, TODAY, '/'],
    ])
    expect(dayLink('2026-03-02', TODAY)).toBe('/?day=2026-03-02')
  })

  it('поиск находит день по категории, группе, заметке и дате словами, а не только по названиям', () => {
    const items = intakeFeed(march, dishes, categories, TODAY)
    for (const query of ['сладости март', 'пироги', 'у мамы', 'каши 02.03.2026', 'компот']) {
      expect(filterFeed(items, { query }).map((item) => item.id), query).toEqual(['day:2026-03-02'])
    }
    expect(filterFeed(items, { query: 'сладости апрель' })).toEqual([])
  })

  it('поиск находит день по месту; кривое место ленту не роняет (Р-70)', () => {
    const items = intakeFeed(
      [
        eaten('2026-05-04', 'lunch', 'суп', { place: 'Столовая на углу' }),
        eaten('2026-05-05', 'lunch', 'суп', { place: 7 as unknown as string }),
      ],
      dishes,
      categories,
      TODAY,
    )
    expect(filterFeed(items, { query: 'столовая май' }).map((item) => item.id)).toEqual(['day:2026-05-04'])
  })

  it('кривая дата — своей строкой, без перехода: запись не теряется', () => {
    const [item] = intakeFeed([eaten('03.02.2026', 'lunch', 'каша')], dishes, categories, TODAY)
    expect(item?.date).toBe('03.02.2026')
    expect(item?.link).toBeUndefined()
  })
})

/** Данные выгрузки: остальные хранилища пусты, пока тест не скажет иначе. */
function stored(intake: readonly Intake[], more: Partial<MarkdownData> = {}): MarkdownData {
  return { intake, dishes, categories, norms: [], meals: [], skips: [], ...more }
}

/** Строки таблицы «По неделям», без шапки и черты. */
function weekRows(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(2)
    .map((line) => line.replace(/\s/g, ' '))
}

describe('раздел markdown', () => {
  const april = [eaten('2026-04-01', 'breakfast', 'каша', { note: '*сладкая* с [ягодами]' })]

  it('недели таблицей, месяц с итогом и основанием, день с порциями и калориями, приёмы подпунктами; от старых к новым', () => {
    const text = intakeMarkdown(stored([...april, ...march]), '2026-04-01')
    expect(text.split('\n')).toEqual([
      '### По неделям',
      '',
      'Недели — целиком, с понедельника по воскресенье.',
      '',
      '| Неделя | Дни учёта | Ккал в день учёта |',
      '| --- | --- | --- |',
      '| 2–8 марта 2026 | 1 из 7 | 200 ккал по 1 из 5 записей |',
      '| 9–15 марта 2026 | записей нет | — |',
      '| 16–22 марта 2026 | записей нет | — |',
      '| 23–29 марта 2026 | записей нет | — |',
      '| 30 марта – 5 апреля 2026, идёт | 1 из 3 | 200 ккал по 1 из 1 записи |',
      '',
      '### Март 2026',
      '',
      'Учёт в 1 дне · 6,5 порции · 5 записей · 200 ккал по 1 из 5 записей',
      '',
      '- 02.03, пн — 6,5 порции · 200 ккал по 1 из 5 записей',
      '  - Завтрак: Каша, Компот ×2',
      '  - Обед: Суп 450 г (14:40)',
      '  - Ужин: Торт (у мамы)',
      '  - Перекус: Пирог',
      '',
      '### Апрель 2026',
      '',
      'Учёт в 1 дне · 1 порция · 1 запись · 200 ккал по 1 из 1 записи',
      '',
      '- 01.04, ср — 1 порция · 200 ккал по 1 из 1 записи',
      '  - Завтрак: Каша (\\*сладкая\\* с \\[ягодами\\])',
    ])
  })

  it('калории у дня — с основанием; не известны ни у одной — без них (Р-83)', () => {
    const lines = intakeMarkdown(
      stored([eaten('2026-05-04', 'lunch', 'каша', { portions: 8 }), eaten('2026-05-04', 'lunch', 'суп'), eaten('2026-05-05', 'lunch', 'суп')]),
      '2026-05-05',
    )
      .split('\n')
      .map((line) => line.replace(/\s/g, ' '))
    expect(lines).toContain('- 04.05, пн — 9 порций · 1 600 ккал по 1 из 2 записей')
    expect(lines).toContain('- 05.05, вт — 1 порция')
  })

  it('за период — только его дни; кривая дата в период не попадает, за всё время — в конце', () => {
    const crooked = eaten('когда-то', 'lunch', 'компот')
    const period = intakeMarkdown(stored([...april, ...march, crooked]), TODAY, monthPeriod('2026-04'))
    expect(period).toContain('### Апрель 2026')
    expect(period).not.toContain('### Март')
    expect(period).not.toContain('Дата не разобрана')
    const all = intakeMarkdown(stored([...april, ...march, crooked]), TODAY)
    expect(all.split('\n').slice(-4)).toEqual(['### Дата не разобрана', '', '- «когда-то» — 1 порция', '  - Обед: Компот'])
  })

  it('оценка — в строке записи между временем и заметкой; кривая — не видна (Р-65)', () => {
    const coffee: Dish = { id: 'dish:кофе', updatedAt: at, name: 'Кофе' }
    const day = [
      eaten('2026-05-04', 'breakfast', 'кофе', { at: '09:30', rating: 5, note: 'у дома' }),
      eaten('2026-05-04', 'lunch', 'кофе', { rating: 2 }),
      eaten('2026-05-04', 'dinner', 'кофе', { rating: 7, note: 'на вокзале' }),
    ]
    const lines = intakeMarkdown(stored(day, { dishes: [coffee] }), TODAY).split('\n')
    expect(lines).toContain('  - Завтрак: Кофе (09:30, ★5, у дома)')
    expect(lines).toContain('  - Обед: Кофе (★2)')
    expect(lines).toContain('  - Ужин: Кофе (на вокзале)')
  })

  it('место — между оценкой и заметкой, разметка экранируется; кривое — не видно (Р-70)', () => {
    const coffee: Dish = { id: 'dish:кофе', updatedAt: at, name: 'Кофе' }
    const day = [
      eaten('2026-05-04', 'breakfast', 'кофе', { at: '09:30', rating: 5, place: 'Кофейня у дома', note: 'с молоком' }),
      eaten('2026-05-04', 'lunch', 'кофе', { place: 'Бар *Угол*' }),
      eaten('2026-05-04', 'dinner', 'кофе', { place: 7 as unknown as string }),
      eaten('2026-05-04', 'snack', 'кофе', { place: ' ' }),
    ]
    const lines = intakeMarkdown(stored(day, { dishes: [coffee] }), TODAY).split('\n')
    expect(lines).toContain('  - Завтрак: Кофе (09:30, ★5, Кофейня у дома, с молоком)')
    expect(lines).toContain('  - Обед: Кофе (Бар \\*Угол\\*)')
    expect(lines).toContain('  - Ужин: Кофе')
    expect(lines).toContain('  - Перекус: Кофе')
  })

  it('записей нет — так и сказано; до первой записи — тоже', () => {
    expect(intakeMarkdown(stored([]), TODAY)).toBe('Записей нет.')
    expect(intakeMarkdown(stored([]), TODAY, monthPeriod('2026-05'))).toBe('Записей нет.')
    expect(intakeMarkdown(stored(march), TODAY, monthPeriod('2026-01'))).toBe('Записей нет.')
  })
})

describe('«По неделям» — таблица для сравнения (Р-83)', () => {
  const week = { from: '2026-09-11', to: TODAY }
  // Записи с июля: недель до конца периода больше восьми. 17 сентября — четверг.
  const long = ['2026-07-01', '2026-08-04', '2026-09-08', '2026-09-15'].map((date) => eaten(date, 'lunch', 'каша'))

  it('за 7 дней — восемь недель, перерыв посередине назван; под заголовком — что шире периода', () => {
    const text = intakeMarkdown(stored(long), TODAY, week)
    expect(weekRows(text)).toEqual([
      '| 27 июля – 2 августа 2026 | записей нет | — |',
      '| 3–9 августа 2026 | 1 из 7 | 200 ккал по 1 из 1 записи |',
      '| 10–16 августа 2026 | записей нет | — |',
      '| 17–23 августа 2026 | записей нет | — |',
      '| 24–30 августа 2026 | записей нет | — |',
      '| 31 августа – 6 сентября 2026 | записей нет | — |',
      '| 7–13 сентября 2026 | 1 из 7 | 200 ккал по 1 из 1 записи |',
      '| 14–20 сентября 2026, идёт | 1 из 4 | 200 ккал по 1 из 1 записи |',
    ])
    expect(COMPARE_WEEKS).toBe(8)
    expect(text).toContain('таблица шире выбранного периода')
    // Дни — по-прежнему только за период.
    expect(text).toContain('- 15.09, вт')
    expect(text).not.toContain('- 08.09')
  })

  it('период длиннее восьми недель — все его недели; до первой записи недель нет', () => {
    const rows = weekRows(intakeMarkdown(stored(long), TODAY, { from: '2026-06-01', to: TODAY }))
    expect(rows).toHaveLength(12)
    expect(rows[0]).toContain('29 июня – 5 июля 2026')
  })

  it('прошлый период — недели до его конца, а не до сегодня; недели целиком', () => {
    const rows = weekRows(intakeMarkdown(stored(long), TODAY, { from: '2026-08-05', to: '2026-08-06' }))
    expect(rows).toHaveLength(6)
    expect(rows[rows.length - 1]).toBe('| 3–9 августа 2026 | 1 из 7 | 200 ккал по 1 из 1 записи |')
  })

  describe('пустые недели подряд — Р-95', () => {
    const last = eaten('2026-09-08', 'lunch', 'каша')
    const table = (date: string, period: Parameters<typeof intakeMarkdown>[2] = null) =>
      weekRows(intakeMarkdown(stored([eaten(date, 'lunch', 'каша'), last]), TODAY, period))

    it('восемь — строками, как раньше', () => {
      const rows = table('2026-07-08')
      expect(rows).toHaveLength(COMPARE_WEEKS + 3)
      expect(rows[1]).toBe('| 13–19 июля 2026 | записей нет | — |')
      expect(rows[COMPARE_WEEKS]).toBe('| 31 августа – 6 сентября 2026 | записей нет | — |')
    })

    it('девять — одной строкой: промежуток, сколько недель, «записей нет»', () => {
      expect(table('2026-07-01')).toEqual([
        '| 29 июня – 5 июля 2026 | 1 из 7 | 200 ккал по 1 из 1 записи |',
        '| 6 июля – 6 сентября 2026, 9 недель | записей нет | — |',
        '| 7–13 сентября 2026 | 1 из 7 | 200 ккал по 1 из 1 записи |',
        '| 14–20 сентября 2026, идёт | записей нет | — |',
      ])
    })

    it('до сегодня — в промежутке и идущая неделя, и это сказано', () => {
      expect(weekRows(intakeMarkdown(stored([eaten('2026-07-01', 'lunch', 'каша')]), TODAY)).slice(1)).toEqual([
        '| 6 июля – 20 сентября 2026, 11 недель, последняя идёт | записей нет | — |',
      ])
    })

    it('период начался посреди перерыва — промежуток с его первой недели, не раньше', () => {
      expect(table('2026-01-05', { from: '2026-06-10', to: TODAY })[0]).toBe(
        '| 8 июня – 6 сентября 2026, 13 недель | записей нет | — |',
      )
    })

    // Полный проход на каждую из 95 тысяч недель шёл бы две минуты — тест не уложился бы в свой предел.
    it('записи за два года и одна с 0202 годом: таблица — промежутком, файл не раздут', () => {
      const years = Array.from({ length: 730 }, (_, ago) => addDays(TODAY, -ago)).flatMap((date) =>
        (['breakfast', 'lunch', 'dinner', 'snack'] as const).map((meal) => eaten(date, meal, 'каша')),
      )
      const without = intakeMarkdown(stored(years), TODAY)
      const text = intakeMarkdown(stored([...years, eaten('0202-12-01', 'lunch', 'каша')]), TODAY)
      const rows = weekRows(text)
      expect(rows[0]).toBe('| 29 ноября – 5 декабря 0202 | 1 из 7 | 200 ккал по 1 из 1 записи |')
      expect(rows[1]).toMatch(/^\| 6 декабря 0202 – 15 сентября 2024, 95\d{3} недел[иья] \| записей нет \| — \|$/)
      // Остальное — слово в слово, как без опечатки.
      expect(rows.slice(2)).toEqual(weekRows(without))
      expect(text).toContain('### Декабрь 0202')
      expect(text.length - without.length).toBeLessThan(500)
    })
  })

  it('в периоде записей нет, а история есть — таблица есть, дней нет', () => {
    const text = intakeMarkdown(stored(long), TODAY, { from: '2026-08-20', to: '2026-08-26' })
    expect(weekRows(text)).toHaveLength(8)
    expect(text).not.toContain('\n- ')
    expect(text.endsWith('\n\nЗа выбранный период записей нет.')).toBe(true)
  })

  it('нормы — словами экрана: недельная с правилом в шапке, калории — дни и правило; смена нормы названа', () => {
    const sweet: Norm = { id: 'n', updatedAt: at, name: 'Сладкое | торт', categoryIds: ['cat:сладости'], maxDays: 1, order: 0 }
    const intake = [
      ...long,
      // Неделя 7–13: торт дважды; у каши 8 порций — 1 600 ккал.
      eaten('2026-09-09', 'lunch', 'торт'),
      eaten('2026-09-10', 'lunch', 'торт'),
      eaten('2026-09-11', 'lunch', 'каша', { portions: 8 }),
    ]
    const meals = [createKcalNorm({ min: 200 }, '2026-09-08', at), createKcalNorm({ min: 1500 }, '2026-09-11', at)]
    const text = intakeMarkdown(stored(intake, { norms: [sweet], meals }), TODAY, week)
    expect(text).toContain('| Неделя | Дни учёта | Ккал в день учёта | Дни в норме калорий | Сладкое \\| торт: не больше 1 дня |')
    expect(weekRows(text).slice(-3)).toEqual([
      '| 31 августа – 6 сентября 2026 | записей нет | — | — | — |',
      '| 7–13 сентября 2026 | 4 из 7 | 450 ккал по 2 из 4 записей | в норме 2 дня из 2 · 2 не ясны (норма менялась) | 2 дня при пределе 1 |',
      '| 14–20 сентября 2026, идёт | 1 из 4 | 200 ккал по 1 из 1 записи | ясных дней нет · 1 не ясен (не меньше 1 500 ккал в день) | 0 дней при пределе 1 |',
    ])
    expect(weekRows(text)[1]).toBe('| 3–9 августа 2026 | 1 из 7 | 200 ккал по 1 из 1 записи | нормы не было | 0 дней при пределе 1 |')
  })

  it('ккал не известны ни у одной записи недели — так и сказано, без нуля', () => {
    expect(weekRows(intakeMarkdown(stored([eaten('2026-09-15', 'lunch', 'торт')]), TODAY, week))).toEqual([
      '| 14–20 сентября 2026, идёт | 1 из 4 | ккал не известны ни у одной из 1 записи |',
    ])
  })
})
