import { describe, expect, it } from 'vitest'
import type { Category, Dish, Intake, StoreRecord } from './app/model.ts'
import { SYNCED_STORES } from './app/model.ts'
import type { StoreData } from './shared/core/db.ts'
import { deletions } from './shared/core/deleted.ts'
import { deletedRows } from './deleted.ts'

const time = (minute: number) => `2026-12-23T10:${String(minute).padStart(2, '0')}:00.000Z`

function base(part: Partial<StoreData<StoreRecord>>): StoreData<StoreRecord> {
  return { categories: [], dishes: [], templates: [], norms: [], intake: [], meals: [], skips: [], ...part }
}

const titles = (data: StoreData<StoreRecord>) =>
  deletions(data, { stores: SYNCED_STORES, rows: deletedRows, limit: 20 }).list.map((each) =>
    each.records.map((record) => record.title),
  )

const dish = (id: string, name: string, minute: number, fields: Partial<Dish> = {}): Dish => ({
  id,
  updatedAt: time(minute),
  name,
  ...fields,
})

const eaten = (id: string, dishId: string, minute: number): Intake => ({
  id,
  updatedAt: time(minute),
  date: '2026-12-22',
  meal: 'dinner',
  dishId,
  deleted: true,
})

describe('«Недавно удалённое» — подписи', () => {
  it('блюдо названо; живое с тем же названием — удалённое не показывается', () => {
    const gone = dish('dish:борщ', 'Борщ', 1, { deleted: true })
    expect(titles(base({ dishes: [gone] }))).toEqual([['Блюдо: Борщ']])
    // Регистр и пробелы — то же название, как и у поиска двойников.
    expect(titles(base({ dishes: [gone, dish('dish:борщ:2', ' борщ', 2)] }))).toEqual([])
    expect(titles(base({ dishes: [gone, dish('dish:борщ:2', 'Борщ', 2, { deleted: true })] }))).toHaveLength(2)
  })

  it('категория — так же', () => {
    const gone: Category = { id: 'cat:супы', updatedAt: time(1), name: 'Супы', order: 1, deleted: true }
    expect(titles(base({ categories: [gone] }))).toEqual([['Категория: Супы']])
    expect(titles(base({ categories: [gone, { ...gone, id: 'cat:супы:2', updatedAt: time(2), deleted: false }] }))).toEqual([])
  })

  it('слитое блюдо — не удаление', () => {
    expect(titles(base({ dishes: [dish('dish:щи', 'Щи', 1, { deleted: true, movedTo: 'dish:борщ' })] }))).toEqual([])
  })

  it('запись — приём, день и блюдо; очищенный приём — одной строкой', () => {
    const data = base({
      dishes: [dish('dish:борщ', 'Борщ', 0)],
      intake: [eaten('i1', 'dish:борщ', 1), eaten('i2', 'dish:нет', 1)],
    })
    expect(titles(data)).toEqual([['Ужин, 22.12.2026: Борщ', 'Ужин, 22.12.2026: блюдо удалено']])
  })

  it('отметки «Не было» и основные приёмы не показываются', () => {
    const data = base({
      skips: [{ id: 's1', updatedAt: time(1), date: '2026-12-22', meal: 'lunch', deleted: true }],
      meals: [{ id: 'meals:main', updatedAt: time(2), meals: ['lunch'], deleted: true }],
    })
    expect(titles(data)).toEqual([])
  })
})
