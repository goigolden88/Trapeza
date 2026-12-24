import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import { AISLE_NAMES } from '../modules/food/ingredients.ts'
import {
  arrangeLines,
  assumedText,
  basisText,
  BOUGHT_KEY,
  DEFAULT_SHOPPING_DAYS,
  EMPTY_TEXT,
  fewText,
  groupTotal,
  HOME_KEY,
  lineQuantity,
  missingText,
  notAtHomeText,
  periodChip,
  periodTitle,
  readKeys,
  SHOPPING_PERIODS,
  shoppingList,
  shoppingText,
  type MissingDish,
} from '../modules/food/shopping.ts'
import { useFood, type Food } from '../modules/food/useFood.ts'
import type { DateStr } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { useToday } from '../shared/ui/useToday.ts'
import { Cook } from './Cook.tsx'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/** Блюда, у которых чего-то не хватает: тап — поиск этого блюда на «Блюдах». */
function DishLinks({ dishes }: { dishes: readonly MissingDish[] }) {
  return (
    <ul className="plain shop__missing">
      {dishes.map((dish) => (
        <li key={dish.id}>
          <Link className="shop__dish" to={{ pathname: '/dishes', search: `?q=${encodeURIComponent(dish.name)}` }}>
            {dish.name}
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** Вид «Покупок» (Р-81): `?v=` в адресе; без параметра — список покупок. */
type View = 'shopping' | 'cook'

const VIEWS: readonly { view: View; label: string }[] = [
  { view: 'shopping', label: 'Покупки' },
  { view: 'cook', label: 'Что приготовить' },
]

/** Переключатель «Покупки · Что приготовить» — тем же видом, что у «Блюд» (Р-64, Р-81). */
function ViewToggle({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  return (
    <div className="chips shop-views" role="group" aria-label="Покупки или что приготовить">
      {VIEWS.map((each) => (
        <button
          key={each.view}
          type="button"
          className={each.view === view ? 'chip chip--on' : 'chip'}
          aria-pressed={each.view === view}
          onClick={() => onChange(each.view)}
        >
          {each.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Экран за тележкой `#/shopping` (Р-40): список покупок и «Что приготовить»
 * (`Cook.tsx`) — переключателем под заголовком. Вид — `?v=` в адресе: «Назад»
 * и обновление его держат.
 */
export function Shopping() {
  const food = useFood()
  const today = useToday()
  const [params, setParams] = useSearchParams()
  const view: View = params.get('v') === 'cook' ? 'cook' : 'shopping'
  // Новая запись в истории: «Назад» возвращает на прежний вид.
  const toggle = <ViewToggle view={view} onChange={(next) => setParams(next === 'shopping' ? {} : { v: next })} />

  if (view === 'shopping') return <ShoppingList food={food} today={today} toggle={toggle} />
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

/**
 * Список покупок (Р-67): что купить на период — из того, что обычно
 * ем, по составу блюд (Р-66).
 *
 * Список считает `modules/food/shopping.ts`; экран только показывает его
 * с основанием (Р-01) и помнит на этом устройстве «всегда дома» и «куплено»
 * — в настройках, они не синхронизируются. Период — чипами, отметки он
 * не снимает: «куплено» — про продукт, а не про число.
 */
function ShoppingList({ food, today, toggle }: { food: Food; today: DateStr; toggle: ReactNode }) {
  const [days, setDays] = useState(DEFAULT_SHOPPING_DAYS)
  const [home, setHome] = useState<string[] | null>(null)
  const [bought, setBought] = useState<string[] | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void Promise.all([db.settings.get(HOME_KEY), db.settings.get(BOUGHT_KEY)]).then(
      ([storedHome, storedBought]) => {
        setHome(readKeys(storedHome))
        setBought(readKeys(storedBought))
      },
      (failure: unknown) => setError(describe(failure)),
    )
  }, [])

  async function store(key: string, next: string[], set: (value: string[]) => void) {
    setError('')
    set(next)
    try {
      await db.settings.set(key, next)
    } catch (failure) {
      setError(describe(failure))
    }
  }

  const header = (
    <header className="screen-head">
      <h1>Покупки</h1>
      {toggle}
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
    </header>
  )

  if (food.status === 'failed') {
    return (
      <>
        {header}
        <p className="error">Записи не прочитались: {food.error}</p>
      </>
    )
  }
  if (food.status === 'loading' || home === null || bought === null) {
    return (
      <>
        {header}
        {error ? <p className="error">Настройки не прочитались: {error}</p> : <p className="muted">Считаю…</p>}
      </>
    )
  }

  const homeSet = new Set(home)
  const boughtSet = new Set(bought)
  const dishes = new Map(food.data.dishes.map((each) => [each.id, each]))
  const list = shoppingList(food.data.intake, dishes, today, homeSet)

  if (list.window === null) {
    return (
      <>
        {header}
        <p className="stub">{EMPTY_TEXT}</p>
      </>
    )
  }

  const few = fewText(list.logged)
  const toggleBought = (key: string) =>
    void store(BOUGHT_KEY, boughtSet.has(key) ? bought.filter((each) => each !== key) : [...bought, key], setBought)
  const setAtHome = (key: string, on: boolean) =>
    void store(HOME_KEY, on ? [...home, key] : home.filter((each) => each !== key), setHome)
  const anyBought = list.groups.some((group) => group.lines.some((line) => boughtSet.has(line.key)))

  async function share() {
    setNote('')
    const text = shoppingText(list.groups, days, boughtSet)
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: `Покупки ${periodTitle(days)}`, text })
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
      {header}
      {/* Число — с основанием (Р-01): какие это недели и сколько в них дней учёта (Р-71). */}
      <p className="muted shop__basis">{basisText(list.window, list)}</p>
      {few && <p className="shop__few">{few}</p>}
      {error && <p className="error">{error}</p>}

      {list.notAtHome > 0 && <p className="muted">{notAtHomeText(list.notAtHome)}</p>}
      {list.missing.length > 0 && (
        <Fold id="shopping:missing" title={missingText(list.missing.length)} folded sub>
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

      {list.groups.length === 0 ? (
        <p className="stub">Купить нечего: у съеденного за окно нет продуктов с составом — или все они «всегда дома».</p>
      ) : (
        <>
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
                          onClick={() => toggleBought(line.key)}
                        >
                          <span className="check-btn__box" aria-hidden="true">
                            {done ? '✓' : ''}
                          </span>
                        </button>
                        <span className="shop-item__text">
                          {line.product}
                          {quantity !== null && <span className="shop-item__qty"> {quantity}</span>}
                        </span>
                        <button type="button" className="link-btn shop-item__home" onClick={() => setAtHome(line.home, true)}>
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
              <button type="button" className="btn" onClick={() => void store(BOUGHT_KEY, [], setBought)}>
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
                <button type="button" className="link-btn shop__back" onClick={() => setAtHome(each.key, false)}>
                  {each.product} — вернуть в список
                </button>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      <p className="muted">
        Список — оценка по прошлому: что ели, умноженное на состав блюд. Состав блюд загружается через
        «Настройки» → «Экспорт и импорт» → «Импорт записей». Подробнее — в <Link to="/help">справке</Link>,
        «Покупки».
      </p>
    </>
  )
}
