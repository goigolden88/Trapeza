import { useEffect, useState } from 'react'
import { db } from '../../app/core.ts'
import type { CookPick, Intake, Meal, SharedRecord, Skip, SyncedStore } from '../../app/model.ts'
import { nowIso, today, type DateStr } from '../../shared/core/dates.ts'
import { ulid } from '../../shared/core/id.ts'
import { reconcilePlan, type CatalogData, type CatalogPlan } from './catalog.ts'
import { dayMeals, tapDish } from './day.ts'
import { editDish, editIntake, type DishInput, type Draft, type IntakeInput } from './forms.ts'
import { createKcalNorm, editKcalNorm, kcalNormOn, type KcalEdit, type KcalInput } from './kcalNorm.ts'
import { tapDishAt } from './places.ts'
import { rateRecord } from './rating.ts'
import { liftedSkips } from './skips.ts'

/** Хранилища еды — все синхронизируемые. */
const STORES = ['categories', 'dishes', 'templates', 'norms', 'intake', 'meals', 'skips'] as const satisfies readonly SyncedStore[]

export type Food = {
  status: 'loading' | 'ready' | 'failed'
  error: string
  /** Всё с надгробиями: по ним видно, какие id заняты и куда перенесено. */
  data: { [K in keyof CatalogData]: CatalogData[K][number][] } & {
    /**
     * Основные приёмы — `readMainMeals` (Р-59), норма калорий — `kcalNormOn`
     * (Р-78), блюда на неделю — `weekDishes` (Р-81).
     */
    meals: SharedRecord[]
    /** Отметки «Не было»; действующие — `activeSkips` (Р-59). */
    skips: Skip[]
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

async function readAll(): Promise<Food['data']> {
  const [categories, dishes, templates, norms, intake, meals, skips] = await Promise.all(
    STORES.map((store) => db.getAll(store, { includeDeleted: true })),
  )
  // Порядок `STORES` и деструктуризации один; типы по позиции TypeScript не проследит.
  return { categories, dishes, templates, norms, intake, meals, skips } as Food['data']
}

/**
 * Справочник и записи еды из базы. Перечитывается на любую запись в них —
 * своей рукой, импортом или из копии.
 *
 * Записей за всю историю немного — шесть–восемь в день, — и частота (Р-08)
 * всё равно смотрит на всю историю до дня, поэтому читается всё сразу.
 */
export function useFood(): Food {
  const [state, setState] = useState<Food>({
    status: 'loading',
    error: '',
    data: { categories: [], dishes: [], templates: [], norms: [], intake: [], meals: [], skips: [] },
  })

  useEffect(() => {
    let alive = true

    async function load() {
      try {
        const data = await readAll()
        if (alive) setState({ status: 'ready', error: '', data })
      } catch (failure) {
        if (alive) setState((previous) => ({ ...previous, status: 'failed', error: describe(failure) }))
      }
    }

    void load()
    const off = db.onChange((event) => {
      if ((STORES as readonly string[]).includes(event.store)) void load()
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  return state
}

/**
 * Настройки на все устройства — хранилище `meals`: основные приёмы и норма
 * калорий. Для «Настроек»: всю еду им читать незачем. Null — ещё читается.
 */
export function useSharedSettings(): { records: SharedRecord[] | null; error: string } {
  const [records, setRecords] = useState<SharedRecord[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    const load = () =>
      void db
        .getAll('meals')
        .then((list) => alive && setRecords(list))
        .catch((failure) => alive && setError(describe(failure)))
    load()
    // Правка с другого устройства приходит синхронизацией — экран за ней.
    const off = db.onChange((event) => {
      if (event.store === 'meals') load()
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  return { records, error }
}

/** Очередь тапов и правок — одна на приложение и вне отрисовки: экран о ней не знает. */
let taps: Promise<unknown> = Promise.resolve()

/** В очередь тапов. Сбой уходит тому, кто звал, а очередь идёт дальше. */
function inTurn<T>(action: () => Promise<T>): Promise<T> {
  const step = taps.then(action)
  taps = step.catch(() => undefined)
  return step
}

/**
 * Тап по блюду — в базу. Тапы идут по очереди, и каждый читает приём из базы,
 * а не с экрана: экран перечитывает её позже, и второй быстрый тап не увидел
 * бы первого — вышли бы две записи вместо «2 порции» (Р-11).
 *
 * `before` — живые записи дня до тапа: по ним видно, какие нормы он задел.
 * Сбой уходит тому, кто тапнул, а очередь идёт дальше.
 *
 * `place` — запись начата с места, на «Кафе» (`tapDishAt`, Р-84); на «Сегодня»
 * его нет, и место там не спрашивается.
 */
export function writeTap(
  date: DateStr,
  meal: Meal,
  dishId: string,
  place?: string,
): Promise<{ before: Intake[]; result: ReturnType<typeof tapDish> }> {
  return inTurn(async () => {
    const before = await db.getByIndex('intake', 'date', { from: date, to: date })
    // Порядок — как на экране, по id: порция прибавляется к первой из двойников (Р-20).
    const records = dayMeals(before, date)[meal]
    const make = () => ({ id: ulid(), updatedAt: nowIso(), date, meal })
    const result = place === undefined ? tapDish(records, dishId, make) : tapDishAt(records, dishId, place, make)
    if ('record' in result) await db.put('intake', result.record)
    return { before, result }
  })
}

/**
 * Тап по звезде под записанным на «Кафе» (Р-84) — в той же очереди, что тапы
 * по блюдам: порция и оценка пишут одну запись, и позже пришедшее не стирает
 * прежнего. Записи уже нет — ничего.
 */
export function writeStar(id: string, star: number): Promise<void> {
  return inTurn(async () => {
    const record = await db.get('intake', id)
    if (record && !record.deleted) await db.put('intake', rateRecord(record, star))
  })
}

/**
 * «Сохранить» в правке записи (Р-86): тронутые поля — поверх записи из базы,
 * в той же очереди, что тапы. Менять нечего — в базу не пишет. Возвращает
 * причину отказа; '' — прошло.
 */
export function writeIntakeEdit(id: string, draft: Draft<IntakeInput>): Promise<string> {
  return inTurn(async () => {
    const record = await db.get('intake', id)
    if (!record || record.deleted) return 'Этой записи больше нет — её удалили'
    const others = await db.getByIndex('intake', 'date', { from: record.date, to: record.date })
    const edit = editIntake(draft, record, others)
    if ('problem' in edit) return edit.problem
    if (edit.record !== record) await db.put('intake', edit.record)
    return ''
  })
}

/**
 * «Сохранить» и «В архив» в карточке блюда (Р-86) — так же: тронутое поверх
 * блюда из базы. Набрано с ошибкой — не пишется ничего, и в архив тоже.
 */
export function writeDishEdit(id: string, draft: Draft<DishInput>, archive = false): Promise<string> {
  return inTurn(async () => {
    const dishes = await db.getAll('dishes', { includeDeleted: true })
    const dish = dishes.find((each) => each.id === id)
    if (!dish || dish.deleted) return 'Этого блюда больше нет — его удалили или перенесли в другое'
    const edit = editDish(draft, dish, dishes, await db.getAll('categories'))
    if ('problem' in edit) return edit.problem
    if (archive) await db.put('dishes', { ...edit.dish, archived: true })
    else if (edit.dish !== dish) await db.put('dishes', edit.dish)
    return ''
  })
}

/**
 * «Сохранить» в форме нормы калорий (Р-93): изменённая граница — поверх нормы,
 * которая действует сейчас, одним чтением и записью. Форму не трогали или она
 * не годится — в базу не пишет. День — в миг записи: форму могли открыть до
 * полуночи.
 */
export async function writeKcalNorm(start: KcalInput, input: KcalInput): Promise<KcalEdit> {
  const since = today()
  let edit: KcalEdit = { rules: null }
  await db.updateMany('meals', (fresh) => {
    edit = editKcalNorm(start, input, kcalNormOn(fresh, since))
    return 'rules' in edit && edit.rules ? [createKcalNorm(edit.rules, since, nowIso())] : []
  })
  return edit
}

/** Очередь правок «На эту неделю» — по той же причине, что у тапов. */
let cooks: Promise<unknown> = Promise.resolve()

/**
 * Правка списка «На эту неделю» (Р-81): `change` получает живые записи `meals`
 * из базы, а не с экрана, — два быстрых тапа «+» прибавляют дважды.
 */
export function writeCook(change: (records: readonly SharedRecord[]) => CookPick[]): Promise<void> {
  const step = cooks.then(async () => {
    await db.putMany('meals', change(await db.getAll('meals')))
  })
  cooks = step.catch(() => undefined)
  return step
}

/**
 * Записать план справочника.Сначала то, что ссылается, надгробия и
 * справочники последними: оборвись запись посередине — записи уже у
 * оставшегося блюда, а слияние доделает следующий запуск.
 */
export async function writePlan(plan: CatalogPlan): Promise<void> {
  await db.putMany('intake', plan.intake)
  await db.putMany('templates', plan.templates)
  await db.putMany('norms', plan.norms)
  await db.putMany('dishes', plan.dishes)
  await db.putMany('categories', plan.categories)
}

/**
 * Сколько ждать тишины после прихода данных. Восстановление из копии
 * вливает хранилища по очереди, а считать слияние надо по всем сразу.
 */
const MERGE_DELAY_MS = 1000

/**
 * Слияние одноимённых и перенос от надгробий (Р-12) — после прихода данных
 * не своей рукой: из файла-копии, с Этапа 2 — с сервера. Своя правка дубля
 * не заведёт: занятое название форма не пропускает, импорт находит его.
 *
 * Один на приложение, запускается из `app.tsx`, а не из экранов: иначе
 * каждый открытый экран писал бы то же самое. Возвращает отписку.
 * Механика — `watchCategoryMerges` «Делу Время».
 *
 * Окон приложения бывает два, и запись соседнего — тоже «не своя» (Я-66
 * «FamilyCore»): план пишет каждое окно. Дальше тихо только потому, что у
 * сделанного план пуст, — сторож `windows.test.ts`.
 */
export function watchMerges(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let running: Promise<void> | null = null

  async function run(): Promise<void> {
    await writePlan(reconcilePlan(await readAll()))
  }

  function schedule(): void {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (running) {
        schedule()
        return
      }
      // Ошибку сообщить некому: запуск фоновый. Следующий приход данных
      // попробует снова.
      running = run()
        .catch(() => undefined)
        .finally(() => {
          running = null
        })
    }, MERGE_DELAY_MS)
  }

  const off = db.onChange((event) => {
    // Своя запись — в том числе запись самого слияния — повода не даёт.
    if (event.origin === 'local') return
    if ((STORES as readonly string[]).includes(event.store)) schedule()
  })

  // Приехавшее до прошлого закрытия приложения.
  schedule()

  return () => {
    off()
    if (timer) clearTimeout(timer)
    timer = null
  }
}

/**
 * Записали еду в приём с отметкой «Не было» — отметка снимается сама (Р-59):
 * значит, всё-таки ел. Здесь, а не у каждой кнопки: еда приходит тапом,
 * шаблоном, «как вчера», импортом, из копии и с другого устройства.
 *
 * Один на приложение, из `app.tsx`, как `watchMerges`. Повод — запись еды
 * любого происхождения и пришедшие не своей рукой отметки; своя запись
 * отметок повода не даёт, иначе снятие звало бы само себя. Два окна снимают
 * каждое: снятое второй раз не снимается (`liftedSkips`). Возвращает отписку.
 */
export function watchSkips(): () => void {
  let queue: Promise<void> = Promise.resolve()

  async function run(): Promise<void> {
    const skips = await db.getAll('skips')
    const dates = skips.map((skip) => skip.date).sort()
    const from = dates[0]
    const to = dates[dates.length - 1]
    if (from === undefined || to === undefined) return
    const intake = await db.getByIndex('intake', 'date', { from, to })
    await db.putMany('skips', liftedSkips(skips, intake))
  }

  // По очереди: два прохода разом поставили бы одно надгробие дважды.
  // Ошибку сообщить некому — следующая запись еды попробует снова.
  const schedule = () => {
    queue = queue.then(run).catch(() => undefined)
  }

  const off = db.onChange((event) => {
    if (event.store === 'intake' || (event.store === 'skips' && event.origin !== 'local')) schedule()
  })

  // Приехавшее до прошлого закрытия приложения.
  schedule()

  return off
}
