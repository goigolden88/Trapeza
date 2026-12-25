import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { CookPick, Dish, SharedRecord } from '../app/model.ts'
import {
  ALL_PICKED_TEXT,
  COOK_FIRST,
  COOK_GAP_DAYS,
  COOK_KEEP_DAYS,
  COOK_MIN_DAYS,
  cookDishText,
  cookIdeas,
  daysIn,
  dropCook,
  hiddenText,
  NO_IDEAS_TEXT,
  NO_INGREDIENTS_TEXT,
  pickCook,
  stepCook,
  weekDishes,
  type CookDish,
  type WeekDish,
} from '../modules/food/cook.ts'
import { FILL_INGREDIENTS_PATH } from '../modules/food/fill.ts'
import { ingredientText, NOT_AT_HOME } from '../modules/food/ingredients.ts'
import { FORMS, portions } from '../modules/food/labels.ts'
import { normName } from '../modules/food/names.ts'
import { writeCook, type Food } from '../modules/food/useFood.ts'
import { days, nowIso, plural, type DateStr } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/** Правка списка недели: живые записи из базы → что записать. */
type Change = (records: readonly SharedRecord[]) => CookPick[]

/**
 * «Что приготовить» — `?v=cook` на «Покупках» (Р-81): список «На эту неделю»,
 * под ним — свои блюда, которые ели не раз, но давно. Вводить ничего не надо:
 * кого показать и в каком порядке, решает `modules/food/cook.ts`.
 *
 * Список недели — общий на все устройства: это записи, а не настройка. По нему
 * «Покупки» считают «На выбранное» (Р-82).
 */
export function Cook({ food, today, header }: { food: Food; today: DateStr; header: ReactNode }) {
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(COOK_FIRST)
  const [error, setError] = useState('')

  if (food.status !== 'ready') {
    return (
      <>
        {header}
        {food.status === 'failed' ? (
          <p className="error">Записи не прочитались: {food.error}</p>
        ) : (
          <p className="muted">Считаю…</p>
        )}
      </>
    )
  }

  const { data } = food
  const dishes = new Map(data.dishes.map((dish) => [dish.id, dish]))
  const cook = cookIdeas(data.intake, data.dishes, today)
  const week = weekDishes(data.meals, data.intake, dishes, today)
  const picked = new Set(week.map((each) => each.dish.id))
  const free = (list: readonly CookDish[]) => list.filter((each) => !picked.has(each.dish.id))
  const ideas = free(cook.ideas)
  const never = free(cook.never)
  const key = normName(query)
  const found = cook.all.filter((each) => normName(each.dish.name).includes(key))

  async function save(change: Change): Promise<void> {
    setError('')
    try {
      await writeCook(change)
    } catch (failure) {
      setError(describe(failure))
    }
  }
  const pick = ({ dish, portions: usual }: CookDish) =>
    save((records) => pickCook(records, dishes, dish.id, usual, nowIso()))

  const rows = (list: readonly CookDish[], onPicked?: () => void) => (
    <ul className="plain">
      {list.map((each) => (
        <Row key={each.dish.id} dish={each.dish} facts={cookDishText(each, today)} note={noteOf(each.dish)}>
          {picked.has(each.dish.id) ? (
            <span className="cook__picked muted">уже в списке недели</span>
          ) : (
            <button
              type="button"
              className="btn cook__pick"
              aria-label={`На эту неделю: ${each.dish.name}`}
              onClick={() => void pick(each).then(onPicked)}
            >
              На эту неделю
            </button>
          )}
        </Row>
      ))}
    </ul>
  )

  return (
    <div className="cook">
      {header}
      {error && <p className="error">{error}</p>}

      {week.length > 0 && (
        <section className="block cook__week">
          <h2 className="dish-group__title">На эту неделю</h2>
          <p className="muted">
            Записали блюдо в еду — уйдёт отсюда само; не записали — уйдёт через {days(COOK_KEEP_DAYS)}.
          </p>
          <ul className="plain">
            {week.map((each) => (
              <Row key={each.dish.id} dish={each.dish}>
                <Portions
                  week={each}
                  onStep={(direction) => void save((records) => stepCook(records, dishes, each.dish.id, direction))}
                  onDrop={() => void save((records) => dropCook(records, dishes, each.dish.id))}
                />
              </Row>
            ))}
          </ul>
        </section>
      )}

      {cook.all.length === 0 ? (
        <p className="stub">
          Блюд пока нет. Они заводятся на вкладке <Link to="/dishes">«Блюда»</Link> или сами — из записей на «Сегодня».
        </p>
      ) : (
        <input
          className="search"
          type="search"
          name="cook-search"
          placeholder="Найти своё блюдо"
          aria-label="Найти своё блюдо"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}

      {key ? (
        <section className="block">
          <p className="muted">
            Найдено {found.length} из {cook.all.length} {plural(cook.all.length, FORMS.dishOf)}
          </p>
          {rows(found, () => setQuery(''))}
        </section>
      ) : (
        <>
          {cook.history && (
            <section className="block cook__ideas">
              <h2 className="dish-group__title">Давно не было</h2>
              {ideas.length === 0 ? (
                <p className="stub">{cook.ideas.length === 0 ? NO_IDEAS_TEXT : ALL_PICKED_TEXT}</p>
              ) : (
                <>
                  <p className="muted">
                    Домашние блюда, которые ели хотя бы {daysIn(COOK_MIN_DAYS)}, а за последние {days(COOK_GAP_DAYS)} с
                    записями — ни разу. Тап по блюду — рецепт.
                  </p>
                  {rows(ideas.slice(0, shown))}
                  {ideas.length > shown && (
                    <button type="button" className="btn cook__more" onClick={() => setShown(shown + COOK_FIRST)}>
                      Показать ещё
                    </button>
                  )}
                </>
              )}
              {cook.hidden > 0 && (
                <p className="muted cook__hidden">
                  {hiddenText(cook.hidden)}.{' '}
                  <Link className="cook__fill" to={FILL_INGREDIENTS_PATH}>
                    «Блюда» → «Заполнить с ИИ»
                  </Link>
                </p>
              )}
            </section>
          )}
          {never.length > 0 && (
            <Fold id="cook:never" title="Есть рецепт, но ещё не ели" summary={never.length} folded>
              {rows(never)}
            </Fold>
          )}
        </>
      )}
    </div>
  )
}

/** Рецепт есть, а состава нет: приготовить можно, а в «Покупки» класть нечего. */
function noteOf(dish: Dish): string {
  return dish.ingredients === undefined && (dish.recipe ?? '').trim() !== '' ? NO_INGREDIENTS_TEXT : ''
}

/** Строка блюда: тап по названию — рецепт на чтение, справа — что с блюдом сделать. */
function Row({
  dish,
  facts = '',
  note = '',
  children,
}: {
  dish: Dish
  facts?: string
  note?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <li className="cook__row">
      <button type="button" className="plain-btn cook__open" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="cook__name">{dish.name}</span>
        {facts && <span className="cook__facts muted">{facts}</span>}
        {note && <span className="cook__facts muted">{note}</span>}
      </button>
      {children}
      {open && <Reading dish={dish} />}
    </li>
  )
}

/** Рецепт на чтение; рецепта нет — состав. Правка — на «Блюдах». */
function Reading({ dish }: { dish: Dish }) {
  const recipe = (dish.recipe ?? '').trim()
  if (recipe) return <p className="cook__read cook__recipe">{recipe}</p>
  if (dish.ingredients === undefined) {
    return (
      <p className="cook__read muted">
        Ни рецепта, ни состава нет — заполняются на{' '}
        <Link to={{ pathname: '/dishes', search: `?q=${encodeURIComponent(dish.name)}` }}>«Блюдах»</Link>.
      </p>
    )
  }
  if (dish.ingredients.length === 0) return <p className="cook__read muted">{NOT_AT_HOME}.</p>
  return (
    <div className="cook__read">
      <p className="muted">Состав — на одну порцию</p>
      <ul>
        {dish.ingredients.map((each, index) => (
          <li key={index}>{ingredientText(each)}</li>
        ))}
      </ul>
    </div>
  )
}

/** «−» и «+» у порций блюда недели — здесь и на «Покупках», в «На выбранное» (Р-82). */
export function StepButton({
  name,
  direction,
  onStep,
}: {
  name: string
  direction: 1 | -1
  onStep: (direction: 1 | -1) => void
}) {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={`${name}: ${direction === 1 ? 'больше' : 'меньше'} на половину`}
      onClick={() => onStep(direction)}
    >
      {direction === 1 ? '+' : '−'}
    </button>
  )
}

/** Порции блюда недели — шагом, как у записи еды, — и «Убрать». */
function Portions({
  week,
  onStep,
  onDrop,
}: {
  week: WeekDish
  onStep: (direction: 1 | -1) => void
  onDrop: () => void
}) {
  const { name } = week.dish
  return (
    <div className="cook__portions">
      <StepButton name={name} direction={-1} onStep={onStep} />
      <span className="cook__count">{portions(week.portions)}</span>
      <StepButton name={name} direction={1} onStep={onStep} />
      <button type="button" className="link-btn cook__drop" aria-label={`Убрать: ${name}`} onClick={onDrop}>
        Убрать
      </button>
    </div>
  )
}
