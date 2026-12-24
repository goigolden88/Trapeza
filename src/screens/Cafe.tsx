import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Dish, Intake, Meal } from '../app/model.ts'
import { activeDishes, createDishFromSearch } from '../modules/food/catalog.ts'
import { dayMeals } from '../modules/food/day.ts'
import { amountText } from '../modules/food/forms.ts'
import { MEAL_NAMES, MEALS } from '../modules/food/labels.ts'
import { currentMeal, DEFAULT_MEAL_HOURS, MEAL_HOURS_KEY, readMealHours, type MealHours } from '../modules/food/meals.ts'
import { cleanName, normName } from '../modules/food/names.ts'
import { pickSections, type NewDishOffer } from '../modules/food/picker.ts'
import {
  placeButtons,
  placeDishes,
  placeDishText,
  placesOf,
  placeSummary,
  placeText,
  placeVerdict,
  recordsAt,
  type Place,
} from '../modules/food/places.ts'
import { ratingOf } from '../modules/food/rating.ts'
import { writeStar, writeTap, type Food } from '../modules/food/useFood.ts'
import { ulid } from '../shared/core/id.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { useOnce } from '../shared/ui/once.ts'
import { useNow } from '../shared/ui/useNow.ts'
import { useToday } from '../shared/ui/useToday.ts'
import { DishChips, PickFound } from './Pick.tsx'
import { Stars } from './Stars.tsx'

type Data = Food['data']

/** Сохранение с ошибкой на экране. true — прошло. */
type Save = (action: () => Promise<unknown>) => Promise<boolean>

/** Как часто сверять текущий приём с часами: границы — целые часы. */
const CLOCK_MS = 60_000

/**
 * Вкладка «Кафе» на «Блюдах» (Р-70): место → что там ели, со средней по
 * записям этого места, — «что тут брать». Место — свёрнутый блок; порядок
 * мест — как у подсказок поля «Где».
 *
 * «Записать здесь» и «Другое место» — запись, начатая с места (Р-84). Место —
 * `?place=` в адресе: «Назад» возвращает к списку, обновление держит экран.
 */
export function Cafe({ data, save }: { data: Data; save: Save }) {
  const [params, setParams] = useSearchParams()
  const places = placesOf(data.intake)
  const record = (name: string) => setParams({ v: 'cafe', place: name })

  const asked = cleanName(params.get('place') ?? '')
  if (asked) {
    const key = normName(asked)
    return (
      <RecordHere
        key={key}
        // Место уже есть — пишется его названием, как бы его ни набрали.
        name={placeText({ place: asked }, places)}
        place={places.find((place) => place.key === key)}
        data={data}
        save={save}
        onBack={() => setParams({ v: 'cafe' })}
      />
    )
  }

  return (
    <div className="cafe">
      <OtherPlace onOpen={record} />
      {places.length === 0 && (
        <p className="muted">
          Мест пока нет: впишите, где едите, — место появится здесь с первой записью. Старые заметки «в кафе» сюда не
          попадают.
        </p>
      )}
      {places.map((place) => (
        <Fold key={place.key} id={`cafe:${place.key}`} title={place.name} summary={placeSummary(place)} folded>
          <button type="button" className="btn" onClick={() => record(place.name)}>
            Записать здесь
          </button>
          <PlaceDishes place={place} dishes={data.dishes} />
        </Fold>
      ))}
    </div>
  )
}

/** Место, которого в списке ещё нет. Есть такое — откроется оно. */
function OtherPlace({ onOpen }: { onOpen: (name: string) => void }) {
  const [name, setName] = useState('')
  return (
    <form
      className="cafe__other"
      onSubmit={(event) => {
        event.preventDefault()
        if (cleanName(name)) onOpen(cleanName(name))
      }}
    >
      <label className="field">
        <span>Другое место</span>
        <input name="cafe-place" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <button type="submit" className="btn" disabled={!cleanName(name)}>
        Записать здесь
      </button>
    </form>
  )
}

function PlaceDishes({ place, dishes }: { place: Place; dishes: Dish[] }) {
  return (
    <ul className="plain">
      {placeDishes(place, dishes).map((dish) => {
        const verdict = placeVerdict(dish)
        return (
          <li key={dish.dishId} className="cafe__dish">
            <span className="cafe__name">{dish.name}</span>
            {verdict && <b className="cafe__verdict">{verdict}</b>}
            <span className="cafe__basis muted">{placeDishText(dish)}</span>
          </li>
        )
      })}
    </ul>
  )
}

/** Что сделал последний тап: записал или упёрся в запись в граммах. */
type Last = { name: string; record: Intake } | { name: string; blocked: true }

/**
 * Запись в этом месте (Р-84): тап по блюду — сразу запись на сегодня, в приём
 * по часам или выбранный чипом; под кнопками — что записано и звёзды, по желанию.
 * Записали найденное поиском — поиск пуст, а «записано» и звёзды сразу под ним.
 */
function RecordHere({
  name,
  place,
  data,
  save,
  onBack,
}: {
  name: string
  /** Нет — здесь ещё ничего не записано. */
  place: Place | undefined
  data: Data
  save: Save
  onBack: () => void
}) {
  const today = useToday()
  const now = useNow(CLOCK_MS)
  const [hours, setHours] = useState<MealHours>(DEFAULT_MEAL_HOURS)
  const [chosen, setChosen] = useState<Meal | null>(null)
  const [query, setQuery] = useState('')
  const [last, setLast] = useState<Last | null>(null)
  // Порядок кнопок — с открытия: от своих же звёзд они под пальцем не прыгают.
  const [shown] = useState(() => placeButtons(place, data.dishes).map((dish) => dish.id))
  // Только «Завести и записать»: повторный тап по блюду — порция.
  const { busy, once } = useOnce()
  // Сколько раз записали найденное поиском.
  const [foundTaps, setFoundTaps] = useState(0)
  const search = useRef<HTMLInputElement>(null)
  const lastRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void db.settings.get(MEAL_HOURS_KEY).then((stored) => setHours(readMealHours(stored)))
    // Открыли из низа длинного списка — экран начинается сверху.
    window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    // Найденное было длинным, и тапнули внизу — экран доезжает до «записано» сам. Уже видно — стоит на месте.
    if (foundTaps > 0) lastRef.current?.scrollIntoView({ block: 'nearest' })
  }, [foundTaps])

  const meal = chosen ?? currentMeal(now, hours)
  const present = new Set(recordsAt(dayMeals(data.intake, today)[meal], name).map((record) => record.dishId))
  const buttons = placeButtons(place, data.dishes, shown)

  /** `created` — блюдо, которого в базе ещё нет или оно в архиве. */
  async function tap(dish: Dish, created = false) {
    const done = await save(async () => {
      if (created) await db.put('dishes', dish)
      const { result } = await writeTap(today, meal, dish.id, name)
      setLast('blocked' in result ? { name: dish.name, blocked: true } : { name: dish.name, record: result.record })
    })
    // Не записалось — прежнее «записано» над ошибкой обманывало бы.
    if (!done) setLast(null)
    return done
  }

  /**
   * Тап по найденному: записалось — поиск пуст, клавиатура убрана, «записано»
   * и звёзды на виду. Не записалось — набранное остаётся.
   */
  async function tapFound(dish: Dish, created = false) {
    if (!(await tap(dish, created))) return
    search.current?.blur()
    setQuery('')
    setFoundTaps((count) => count + 1)
  }

  async function add(offer: NonNullable<NewDishOffer>) {
    const dish: Dish =
      offer.kind === 'restore'
        ? { ...offer.dish, archived: false }
        : // Заведено в кафе — «не готовится дома» (Р-66): «Покупки» и «Что приготовить» его не ждут.
          { ...createDishFromSearch(data.dishes, offer.name, ulid()), ingredients: [] }
    await tapFound(dish, true)
  }

  // После тапа по найденному список под полем всё равно сменился, и «записано»
  // встаёт над кнопками; дальше там и стоит, чтобы кнопки не прыгали. Записывали
  // только кнопками — под ними, по той же причине.
  const searching = normName(query) !== ''
  const onTop = foundTaps > 0 && !searching
  const lastBlock = last && (
    <div ref={lastRef} className={onTop ? 'cafe-here__shown cafe-here__shown--top' : 'cafe-here__shown'}>
      <LastTap last={last} intake={data.intake} save={save} />
    </div>
  )

  return (
    <section className="block cafe-here">
      <button type="button" className="link-btn cafe-here__back" onClick={onBack}>
        ‹ Все места
      </button>
      <h2 className="cafe-here__name">{name}</h2>

      <h3 className="pick__label">Сегодня, приём</h3>
      <div className="chips" role="group" aria-label="Приём">
        {MEALS.map((each) => (
          <button
            key={each}
            type="button"
            className={each === meal ? 'chip chip--on' : 'chip'}
            aria-pressed={each === meal}
            onClick={() => setChosen(each)}
          >
            {MEAL_NAMES[each]}
          </button>
        ))}
      </div>

      <h3 className="pick__label">Что взяли</h3>
      <input
        ref={search}
        className="search"
        type="search"
        name="cafe-search"
        placeholder="Найти блюдо или завести новое"
        aria-label="Найти блюдо или завести новое"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {onTop && lastBlock}
      {searching ? (
        <PickFound
          query={query}
          sections={pickSections(activeDishes(data.dishes), data.categories, data.intake, meal, today)}
          all={data.dishes}
          present={present}
          busy={busy}
          onTap={(dish) => void tapFound(dish)}
          onAdd={(offer) => void once(() => add(offer))}
        />
      ) : buttons.length > 0 ? (
        <DishChips dishes={buttons} present={present} onTap={(dish) => void tap(dish)} />
      ) : (
        <p className="muted">Здесь ещё ничего не записано — наберите название блюда.</p>
      )}

      {!onTop && lastBlock}
    </section>
  )
}

/** «Капучино — записано в обед» и звёзды этой записи. */
function LastTap({ last, intake, save }: { last: Last; intake: Intake[]; save: Save }) {
  if ('blocked' in last) {
    return (
      <p className="cafe-here__last" role="status">
        «{last.name}» здесь уже записано в граммах — поправьте ту запись на «Сегодня»
      </p>
    )
  }
  // Из базы, как только экран её перечитал: там и оценка, и правка с другого устройства.
  const record = intake.find((each) => each.id === last.record.id) ?? last.record
  if (record.deleted) return null
  const amount = amountText(record)
  return (
    <div className="cafe-here__last">
      <p role="status">
        <b>{last.name}</b> — записано в {MEAL_NAMES[record.meal].toLowerCase()}
        {amount && ` · ${amount}`}
      </p>
      <Stars rating={ratingOf(record)} onTap={(star) => void save(() => writeStar(record.id, star))} />
    </div>
  )
}
