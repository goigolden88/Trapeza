import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Category, Dish, Intake, Norm, Skip, Template } from '../../app/model.ts'

/**
 * Два и три окна «Трапезы» (Я-66 «FamilyCore»): база одна, у каждого окна своё
 * соединение и свои `watchMerges` и `watchSkips`. Запись соседа приходит
 * как чужая, и правила отвечают на неё сами — сделанное второй раз не пишут.
 */

type Window = {
  db: (typeof import('../../app/core.ts'))['db']
  close: () => Promise<void>
  /** Что это окно записало само: «хранилище: сколько». */
  wrote: string[]
}

/** Окно — свой экземпляр модулей: своя база-соединение, свой канал, свои таймеры. */
async function openWindow(): Promise<Window> {
  vi.resetModules()
  const { db } = await import('../../app/core.ts')
  const { watchMerges, watchSkips } = await import('./useFood.ts')
  await db.ready()
  const wrote: string[] = []
  db.onChange(({ store, origin, count }) => {
    if (origin === 'local') wrote.push(`${store}: ${count}`)
  })
  const offs = [watchMerges(), watchSkips()]
  return {
    db,
    wrote,
    close: async () => {
      for (const off of offs) off()
      await db.close()
    },
  }
}

/** Типов node в проекте нет. */
declare const setImmediate: (run: () => void) => void

/** База и канал отвечают по-настоящему — дать им доработать. */
async function settle() {
  for (let i = 0; i < 100; i += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

/** Прошло столько секунд: правило ждёт секунду тишины, круг виден за несколько. */
async function pass(seconds: number) {
  await settle()
  for (let i = 0; i < seconds; i += 1) {
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
  }
}

const EARLY = '2026-12-01T10:00:00.000Z'
const LATE = '2026-12-02T10:00:00.000Z'

const soups: Category = { id: 'cat:супы', updatedAt: EARLY, name: 'Супы', order: 0 }
const soupsToo: Category = { id: 'cat:супы:phone', updatedAt: EARLY, name: 'супы', order: 1 }
const borscht: Dish = { id: 'dish:борщ', updatedAt: EARLY, name: 'Борщ', categoryId: soups.id, recipe: 'Варить' }
const borschtToo: Dish = { id: 'dish:борщ:phone', updatedAt: LATE, name: 'Борщ', categoryId: soupsToo.id, kcal100: 60 }
const lunch = (id: string, dishId: string): Intake => ({ id, updatedAt: EARLY, date: '2026-12-01', meal: 'lunch', dishId })
const usual: Template = { id: 'T', updatedAt: EARLY, name: 'Обед', meal: 'lunch', items: [{ dishId: borschtToo.id }], order: 0 }
const norm: Norm = { id: 'N', updatedAt: EARLY, name: 'Супы', categoryIds: [soupsToo.id], minDays: 3, order: 0 }

let windows: Window[] = []

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(async () => {
  for (const each of windows) await each.close()
  windows = []
  vi.useRealTimers()
})

describe.each([2, 3])('окон — %i: ответ правил на запись соседа', (count) => {
  beforeEach(async () => {
    for (let i = 0; i < count; i += 1) windows.push(await openWindow())
    await pass(2)
  })

  it('одноимённые, пришедшие с сервера, слиты один раз, и дальше тихо', async () => {
    const [first] = windows as [Window]
    await first.db.merge('categories', [soups, soupsToo], 'remote')
    await first.db.merge('dishes', [borscht, borschtToo], 'remote')
    await first.db.merge('templates', [usual], 'remote')
    await first.db.merge('norms', [norm], 'remote')
    await first.db.merge('intake', [lunch('1', borscht.id), lunch('2', borschtToo.id)], 'remote')
    await pass(4)

    const all = await first.db.getAll('dishes', { includeDeleted: true })
    expect(all).toHaveLength(2)
    expect(all.find((each) => each.id === borscht.id)).toMatchObject({
      name: 'Борщ',
      categoryId: soups.id,
      recipe: 'Варить',
      kcal100: 60,
    })
    expect(all.find((each) => each.id === borschtToo.id)).toMatchObject({ deleted: true, movedTo: borscht.id })
    expect((await first.db.getAll('categories')).map((each) => each.id)).toEqual([soups.id])
    expect((await first.db.getAll('intake')).map((each) => each.dishId)).toEqual([borscht.id, borscht.id])
    expect((await first.db.getAll('templates'))[0]?.items).toEqual([{ dishId: borscht.id }])
    expect((await first.db.getAll('norms'))[0]?.categoryIds).toEqual([soups.id])

    // Приход видят все разом, и план пишет каждое — но не больше раза, а потом молчат.
    const wrote = windows.map((each) => [...each.wrote])
    expect(wrote.flat().length).toBeGreaterThan(0)
    for (const each of wrote) expect(new Set(each).size).toBe(each.length)
    await pass(20)
    expect(windows.map((each) => each.wrote)).toEqual(wrote)
  })

  it('еда, записанная в одном окне, снимает «Не было» — и по кругу не ходит', async () => {
    const [first, second] = windows as [Window, Window]
    const skip: Skip = { id: 'S', updatedAt: EARLY, date: '2026-12-01', meal: 'lunch', reason: 'не успел' }
    await second.db.put('skips', skip)
    await pass(2)
    await first.db.put('intake', lunch('1', borscht.id))
    await pass(2)

    expect(await first.db.getAll('skips')).toEqual([])
    expect(await first.db.getAll('skips', { includeDeleted: true })).toHaveLength(1)
    const wrote = windows.map((each) => [...each.wrote])
    // У второго — ещё и сама отметка.
    expect(wrote.flat().filter((each) => each.startsWith('skips')).length).toBeLessThanOrEqual(1 + count)
    await pass(20)
    expect(windows.map((each) => each.wrote)).toEqual(wrote)
  })

  it('обычные правки в разных окнах правил не будят: пишет только человек, и чужое цело', async () => {
    const [first, second] = windows as [Window, Window]
    await first.db.put('dishes', borscht)
    await second.db.put('intake', lunch('1', borscht.id))
    await pass(20)

    expect(windows.map((each) => each.wrote)).toEqual([['dishes: 1'], ['intake: 1'], []].slice(0, count))
    expect(await second.db.get('dishes', borscht.id)).toMatchObject({ name: 'Борщ', recipe: 'Варить' })
  })
})
