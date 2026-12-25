import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Dish } from '../app/model.ts'
import { stepCook, weekDishes, type WeekDish } from '../modules/food/cook.ts'
import { FILL_INGREDIENTS_PATH } from '../modules/food/fill.ts'
import { AISLE_NAMES } from '../modules/food/ingredients.ts'
import {
  ARCHIVED_MISSING_TEXT,
  arrangeLines,
  assumedText,
  basisText,
  BOUGHT_DAY_KEY,
  BOUGHT_KEY,
  DEFAULT_SHOPPING_DAYS,
  editBought,
  editKeys,
  EMPTY_TEXT,
  fewText,
  groupTotal,
  HOME_KEY,
  leftOutText,
  lineQuantity,
  missingDishText,
  missingText,
  notAtHomeText,
  pastTripText,
  periodChip,
  PICKED_DAYS,
  pickedDishText,
  pickedShopping,
  pickedTitle,
  readDay,
  readKeys,
  sameTrip,
  SHOPPING_PERIODS,
  shoppingList,
  shoppingText,
  usualTitle,
  type MissingDish,
  type Shopping as UsualShopping,
  type StoredMarks,
} from '../modules/food/shopping.ts'
import { useFood, writeCook, type Food } from '../modules/food/useFood.ts'
import type { DateStr } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { useToday } from '../shared/ui/useToday.ts'
import { Cook, StepButton } from './Cook.tsx'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/** Поиск блюда на «Блюдах» — туда ведут блюда, у которых чего-то не хватает. */
const dishSearch = (dish: MissingDish) => ({ pathname: '/dishes', search: `?q=${encodeURIComponent(dish.name)}` })

/** Блюда, у которых чего-то не хватает: тап — поиск этого блюда на «Блюдах». */
function DishLinks({ dishes }: { dishes: readonly MissingDish[] }) {
  return (
    <ul className="plain shop__missing">
      {dishes.map((dish) => (
        <li key={dish.id}>
          <Link className="shop__dish" to={dishSearch(dish)}>
            {missingDishText(dish)}
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** Вид экрана (Р-81): список покупок или «Что приготовить». */
type View = 'shopping' | 'cook'

const VIEWS: readonly { view: View; label: string }[] = [
  { view: 'shopping', label: 'Покупки' },
  { view: 'cook', label: 'Что приготовить' },
]

/** Вид списка (Р-82): на выбранное на неделю или средний по прошлому. */
type Kind = 'picked' | 'usual'

const KINDS: readonly { view: Kind; label: string }[] = [
  { view: 'picked', label: 'На выбранное' },
  { view: 'usual', label: 'Как обычно' },
]

/** Переключатель чипами — тем же видом, что у «Блюд» (Р-64, Р-81). Тап по открытому ничего не меняет. */
function Toggle<T extends string>({
  label,
  className,
  options,
  value,
  onChange,
}: {
  label: string
  className: string
  options: readonly { view: T; label: string }[]
  value: T
  onChange: (view: T) => void
}) {
  return (
    <div className={`chips ${className}`} role="group" aria-label={label}>
      {options.map((each) => (
        <button
          key={each.view}
          type="button"
          className={each.view === value ? 'chip chip--on' : 'chip'}
          aria-pressed={each.view === value}
          onClick={() => {
            if (each.view !== value) onChange(each.view)
          }}
        >
          {each.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Экран за тележкой `#/shopping` (Р-40): список покупок и «Что приготовить»
 * (`Cook.tsx`) — переключателем под заголовком. Вид — `?v=` в адресе: `cook` —
 * «Что приготовить», `usual` — список «Как обычно», когда есть и «На выбранное»
 * (Р-82); «Назад» и обновление его держат.
 */
export function Shopping() {
  const food = useFood()
  const today = useToday()
  const [params, setParams] = useSearchParams()
  const v = params.get('v')
  const view: View = v === 'cook' ? 'cook' : 'shopping'
  // Новая запись в истории: «Назад» возвращает на прежний вид.
  const toggle = (
    <Toggle
      label="Покупки или что приготовить"
      className="shop-views"
      options={VIEWS}
      value={view}
      onChange={(next) => setParams(next === 'shopping' ? {} : { v: next })}
    />
  )

  if (view === 'shopping') {
    return (
      <ShoppingList
        food={food}
        today={today}
        toggle={toggle}
        kind={v === 'usual' ? 'usual' : 'picked'}
        onKind={(next) => setParams(next === 'picked' ? {} : { v: next })}
      />
    )
  }
  return (
    <Cook
      food={food}
      today={today}
      header={
        <header className="screen-head">
          <h1>Покупки</h1>
          {toggle}
        </header>
      }
    />
  )
}

/** «Всегда дома» и «куплено» этого устройства — одни на оба вида списка. */
type Marks = {
  home: readonly string[]
  /** Отмеченное в нынешнем походе (Р-89). */
  bought: readonly string[]
  /** Отмеченное в прежнем походе: снято, но ещё не забыто. Идёт нынешний — пусто. */
  past: readonly string[]
  /** Строка о снятом: «Отмеченное 14 декабря снято — это новый поход». */
  pastText: string
  error: string
  toggleBought: (key: string) => void
  clearBought: () => void
  /** «Вернуть»: прежние отметки — снова в счёте, сегодняшним днём. */
  restoreBought: () => void
  setAtHome: (key: string, on: boolean) => void
}

/** Правка отметок: из лежащих сейчас — новые. Чистая: применяется и к базе, и к показанному. */
type MarkEdit = (marks: StoredMarks) => StoredMarks

/** Очередь чтений и записей отметок — одна на окно: уход с экрана начатое не обгоняет. */
let queue: Promise<void> = Promise.resolve()

/** Ставит в очередь. Свои ошибки `work` ловит сам. */
function inTurn(work: () => Promise<void>) {
  queue = queue.then(work)
}

async function readMarks(): Promise<StoredMarks> {
  const [home, bought, day] = await Promise.all([
    db.settings.get(HOME_KEY),
    db.settings.get(BOUGHT_KEY),
    db.settings.get(BOUGHT_DAY_KEY),
  ])
  return { home: readKeys(home), bought: readKeys(bought), day: readDay(day) }
}

/**
 * Правка поверх того, что лежит в базе сейчас (Р-92); пишется только изменённое.
 * Сначала отметки, потом день: оборвись запись посередине — новая отметка
 * окажется под «Вернуть», а не прежние молча оживут.
 */
async function writeMarks(edit: MarkEdit): Promise<StoredMarks> {
  const now = await readMarks()
  const next = edit(now)
  if (next.home !== now.home) await db.settings.set(HOME_KEY, next.home)
  if (next.bought !== now.bought) await db.settings.set(BOUGHT_KEY, next.bought)
  if (next.day !== now.day) await db.settings.set(BOUGHT_DAY_KEY, next.day)
  return next
}

/**
 * Отметки из настроек устройства — они не синхронизируются. `ready: false` — ещё
 * читаются. Прежний поход решается при показе (Р-89): открытый экран ничего не
 * пишет, забывает прежнее только новая отметка. О настройках ядро соседнему окну
 * не говорит, поэтому отметки перечитываются при возврате в окно (Р-92).
 */
function useMarks(today: DateStr): { ready: false; error: string } | ({ ready: true } & Marks) {
  const [stored, setStored] = useState<StoredMarks | null>(null)
  const [readError, setReadError] = useState('')
  const [writeError, setWriteError] = useState('')
  /** Что лежит в базе, насколько известно, и правки, которые туда ещё не дошли. */
  const known = useRef<StoredMarks | null>(null)
  const pending = useRef<readonly MarkEdit[]>([])

  /** На экране — лежащее в базе и поверх него тапы, которые ещё пишутся: тап виден сразу. */
  function show() {
    if (known.current) setStored(pending.current.reduce((marks, edit) => edit(marks), known.current))
  }

  useEffect(() => {
    const refresh = () =>
      inTurn(async () => {
        try {
          known.current = await readMarks()
          setReadError('')
          show()
        } catch (failure) {
          setReadError(describe(failure))
        }
      })
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', refresh)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  function change(edit: MarkEdit) {
    setWriteError('')
    pending.current = [...pending.current, edit]
    show()
    inTurn(async () => {
      try {
        known.current = await writeMarks(edit)
      } catch (failure) {
        setWriteError(describe(failure))
        // Часть могла записаться; не прочиталось и это — остаётся известное до тапа.
        known.current = await readMarks().catch(() => known.current)
      }
      pending.current = pending.current.filter((each) => each !== edit)
      show()
    })
  }

  const error = writeError || readError
  if (stored === null) return { ready: false, error }
  const same = sameTrip(stored.day, today)
  const bought = same ? stored.bought : []

  return {
    ready: true,
    home: stored.home,
    bought,
    past: same ? [] : stored.bought,
    pastText: pastTripText(stored.day, today),
    error,
    toggleBought: (key) => {
      const on = !bought.includes(key)
      change((marks) => editBought(marks, key, on, today))
    },
    clearBought: () => change((marks) => ({ ...marks, bought: [] })),
    restoreBought: () => change((marks) => ({ ...marks, day: today })),
    setAtHome: (key, on) => change((marks) => ({ ...marks, home: editKeys(marks.home, key, on) })),
  }
}

/**
 * Список покупок. Есть выбранное на неделю — два вида чипами: «На выбранное»
 * (Р-82) открыт сам, «Как обычно» (Р-67) — рядом; нет — только «Как обычно»,
 * без чипов. Считает `modules/food/shopping.ts`; экран показывает список
 * с основанием (Р-01) и помнит на этом устройстве «всегда дома» и «куплено».
 */
function ShoppingList({
  food,
  today,
  toggle,
  kind,
  onKind,
}: {
  food: Food
  today: DateStr
  toggle: ReactNode
  kind: Kind
  onKind: (kind: Kind) => void
}) {
  const [days, setDays] = useState(DEFAULT_SHOPPING_DAYS)
  const marks = useMarks(today)

  const periods = (
    <div className="chips" role="group" aria-label="На сколько дней">
      {SHOPPING_PERIODS.map((each) => (
        <button
          key={each}
          type="button"
          className={each === days ? 'chip chip--on' : 'chip'}
          aria-pressed={each === days}
          onClick={() => setDays(each)}
        >
          {periodChip(each)}
        </button>
      ))}
    </div>
  )
  const header = (chips: ReactNode) => (
    <header className="screen-head">
      <h1>Покупки</h1>
      {toggle}
      {chips}
    </header>
  )

  if (food.status === 'failed') {
    return (
      <>
        {header(periods)}
        <p className="error">Записи не прочитались: {food.error}</p>
      </>
    )
  }
  if (food.status === 'loading' || !marks.ready) {
    return (
      <>
        {header(periods)}
        {marks.error ? <p className="error">Настройки не прочитались: {marks.error}</p> : <p className="muted">Считаю…</p>}
      </>
    )
  }

  const dishes = new Map(food.data.dishes.map((each) => [each.id, each]))
  const week = weekDishes(food.data.meals, food.data.intake, dishes, today)
  const kinds = week.length > 0 && (
    <Toggle label="На выбранное или как обычно" className="shop-kinds" options={KINDS} value={kind} onChange={onKind} />
  )

  if (week.length > 0 && kind === 'picked') {
    return (
      <>
        {header(kinds)}
        <Picked week={week} dishes={dishes} marks={marks} />
      </>
    )
  }
  return (
    <>
      {header(
        <>
          {kinds}
          {periods}
        </>,
      )}
      {week.length === 0 && (
        <Link className="shop__choose" to="/shopping?v=cook">
          Выбрать блюда на неделю
        </Link>
      )}
      <Usual list={shoppingList(food.data.intake, dishes, today, new Set(marks.home))} days={days} marks={marks} />
    </>
  )
}

/**
 * «На выбранное» (Р-82): продукты ровно на блюда «На эту неделю». Основание —
 * сами блюда с порциями; порции меняются тут же, той же записью, что на «Что
 * приготовить». Блюдо без продуктов — ссылкой, вместо порций.
 */
function Picked({ week, dishes, marks }: { week: readonly WeekDish[]; dishes: ReadonlyMap<string, Dish>; marks: Marks }) {
  const [error, setError] = useState('')
  const list = pickedShopping(week, new Set(marks.home))

  async function step(dishId: string, direction: 1 | -1) {
    setError('')
    try {
      await writeCook((records) => stepCook(records, dishes, dishId, direction))
    } catch (failure) {
      setError(describe(failure))
    }
  }

  return (
    <>
      {error && <p className="error">{error}</p>}
      {marks.error && <p className="error">{marks.error}</p>}
      <ul className="plain shop-picks">
        {list.dishes.map((each) => (
          <li key={each.dish.id} className="shop-pick">
            <span className="shop-pick__text">{pickedDishText(each)}</span>
            <StepButton name={each.dish.name} direction={-1} onStep={(direction) => void step(each.dish.id, direction)} />
            <StepButton name={each.dish.name} direction={1} onStep={(direction) => void step(each.dish.id, direction)} />
          </li>
        ))}
        {list.leftOut.map((each) => (
          <li key={each.id}>
            <Link className="shop__dish" to={dishSearch(each)}>
              {leftOutText(each)}
            </Link>
          </li>
        ))}
      </ul>

      {list.dishes.length === 0 ? (
        <p className="muted">Тап по названию — блюдо на «Блюдах»: состав заполняется там, и продукты появятся здесь.</p>
      ) : (
        <Products
          list={list}
          days={PICKED_DAYS}
          title={pickedTitle(list.dishes)}
          empty="Купить нечего: все продукты выбранных блюд — «всегда дома»."
          marks={marks}
        />
      )}

      <p className="muted">
        Завтраков и прочего, что едите постоянно, в этом списке нет — оно в «Как обычно». Подробнее — в{' '}
        <Link to="/help">справке</Link>, «Покупки».
      </p>
    </>
  )
}

/** «Как обычно» (Р-67): что купить на период — из того, что обычно ем, по составу блюд (Р-66). */
function Usual({ list, days, marks }: { list: UsualShopping; days: number; marks: Marks }) {
  if (list.window === null) return <p className="stub">{EMPTY_TEXT}</p>

  const few = fewText(list.logged)
  return (
    <>
      {/* Число — с основанием (Р-01): какие это недели и сколько в них дней учёта (Р-71). */}
      <p className="muted shop__basis">{basisText(list.window, list)}</p>
      {few && <p className="shop__few">{few}</p>}
      {marks.error && <p className="error">{marks.error}</p>}

      {list.notAtHome > 0 && <p className="muted">{notAtHomeText(list.notAtHome)}</p>}
      {list.missing.length > 0 && (
        <Fold id="shopping:missing" title={missingText(list.missing.length)} folded sub>
          {/* Архивных ИИ не спрашивает (Р-79): ссылка — когда есть кого, об архиве сказано (Р-92). */}
          {list.missing.some((each) => !each.archived) && (
            <Link className="shop__fill" to={FILL_INGREDIENTS_PATH}>
              Заполнить все с ИИ
            </Link>
          )}
          {list.missing.some((each) => each.archived) && <p className="muted">{ARCHIVED_MISSING_TEXT}</p>}
          <p className="muted">Тап по названию — блюдо на «Блюдах»: там видно, чего не хватает.</p>
          <DishLinks dishes={list.missing} />
        </Fold>
      )}
      {list.assumed.records > 0 && (
        <Fold id="shopping:assumed" title={assumedText(list.assumed.records)} folded sub>
          <p className="muted">
            Тап по названию — блюдо на «Блюдах»: заполни там «Порция, г», и список посчитает граммы как есть.
          </p>
          <DishLinks dishes={list.assumed.dishes} />
        </Fold>
      )}

      <Products
        list={list}
        days={days}
        title={usualTitle(days)}
        empty="Купить нечего: у съеденного за окно нет продуктов с составом — или все они «всегда дома»."
        marks={marks}
      />

      <p className="muted">
        Список — оценка по прошлому: что ели, умноженное на состав блюд. Подробнее — в{' '}
        <Link to="/help">справке</Link>, «Покупки». Состав поможет заполнить ИИ:{' '}
        <Link className="shop__fill" to={FILL_INGREDIENTS_PATH}>
          «Блюда» → «Заполнить с ИИ»
        </Link>
      </p>
    </>
  )
}

/**
 * Продукты по отделам, «Поделиться», «Новый список» и блок «Всегда дома» —
 * одни на оба вида. Период отметок не снимает: «куплено» — про продукт, а не
 * про число.
 */
function Products({
  list,
  days,
  title,
  empty,
  marks,
}: {
  list: Pick<UsualShopping, 'groups' | 'home'>
  days: number
  /** Заголовок «Поделиться». */
  title: string
  /** Что сказать, когда покупать нечего. */
  empty: string
  marks: Marks
}) {
  const [note, setNote] = useState('')
  const boughtSet = new Set(marks.bought)
  const anyBought = list.groups.some((group) => group.lines.some((line) => boughtSet.has(line.key)))
  // Прежде отмеченного в этом списке нет — и говорить о снятом нечего.
  const anyPast = list.groups.some((group) => group.lines.some((line) => marks.past.includes(line.key)))

  async function share() {
    setNote('')
    const text = shoppingText(list.groups, days, boughtSet, title)
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text })
        return
      } catch (failure) {
        // Закрытое меню «Поделиться» — не ошибка.
        if (failure instanceof DOMException && failure.name === 'AbortError') return
      }
    }
    try {
      await navigator.clipboard.writeText(text)
      setNote('Скопировано')
    } catch {
      setNote('Скопировать не вышло')
    }
  }

  return (
    <>
      {list.groups.length === 0 ? (
        <p className="stub">{empty}</p>
      ) : (
        <>
          {anyPast && (
            <div className="shop__past">
              <span className="shop__past-text">{marks.pastText}</span>
              <button type="button" className="btn" onClick={marks.restoreBought}>
                Вернуть
              </button>
            </div>
          )}
          {list.groups.map((group) => {
            const total = groupTotal(group, days, boughtSet)
            return (
              <section key={group.aisle} className="block">
                {/* Итог отдела (Р-68) — что ещё купить: из чисел строк, без купленного. */}
                <h2 className="dish-group__title">
                  {AISLE_NAMES[group.aisle]}
                  {total !== null && <span className="shop__total"> — {total}</span>}
                </h2>
                <ul className="plain">
                  {arrangeLines(group.lines, boughtSet).map((line) => {
                    const done = boughtSet.has(line.key)
                    const quantity = lineQuantity(line, days)
                    return (
                      <li key={line.key} className={done ? 'shop-item shop-item--done' : 'shop-item'}>
                        <button
                          type="button"
                          className="check-btn"
                          aria-pressed={done}
                          aria-label={`Куплено: ${line.product}`}
                          onClick={() => marks.toggleBought(line.key)}
                        >
                          <span className="check-btn__box" aria-hidden="true">
                            {done ? '✓' : ''}
                          </span>
                        </button>
                        <span className="shop-item__text">
                          {line.product}
                          {quantity !== null && <span className="shop-item__qty"> {quantity}</span>}
                        </span>
                        <button
                          type="button"
                          className="link-btn shop-item__home"
                          onClick={() => marks.setAtHome(line.home, true)}
                        >
                          всегда дома
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}

          <div className="row row--wrap">
            <button type="button" className="btn btn--primary" onClick={() => void share()}>
              Поделиться
            </button>
            {anyBought && (
              <button type="button" className="btn" onClick={marks.clearBought}>
                Новый список
              </button>
            )}
          </div>
          {note && <p className="muted">{note}</p>}
        </>
      )}

      {list.home.length > 0 && (
        <Fold id="shopping:home" title="Всегда дома" summary={list.home.length} folded>
          <p className="muted">Эти продукты не предлагаются. Тап — вернуть в список. Помнит это устройство.</p>
          <ul className="plain">
            {list.home.map((each) => (
              <li key={each.key}>
                <button type="button" className="link-btn shop__back" onClick={() => marks.setAtHome(each.key, false)}>
                  {each.product} — вернуть в список
                </button>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </>
  )
}
