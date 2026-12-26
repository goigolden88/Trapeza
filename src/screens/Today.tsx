import { useEffect, useRef, useState } from 'react'
import { Link, useNavigationType, useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import { addDays, formatDate, formatDateLong, formatPeriod, nowIso, plural, toDateStr, weekPeriod, type DateStr } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import type { Category, Dish, Intake, Meal, Norm, Skip, Template } from '../app/model.ts'
import { activeDishes, createDishFromSearch } from '../modules/food/catalog.ts'
import { clearMeal, dayMeals, viewedDay } from '../modules/food/day.ts'
import {
  amountText,
  draftOf,
  intakeInput,
  removeQuestion,
  stepPortions,
  withDraft,
  type Draft,
  type IntakeInput,
} from '../modules/food/forms.ts'
import { kcalText, sumKcal } from '../modules/food/kcal.ts'
import { kcalNormOn, kcalNumberText, type KcalRules } from '../modules/food/kcalNorm.ts'
import { DAY_HELD, FORMS, formatNumber, MEAL_NAMES, MEALS, normCheckText, portions, touchText } from '../modules/food/labels.ts'
import { currentMeal, DEFAULT_MEAL_HOURS, MEAL_HOURS_KEY, readMealHours, startedMeals, type MealHours } from '../modules/food/meals.ts'
import { normName, sameName } from '../modules/food/names.ts'
import { activeNorms, checkWeek, indexDays, touchedNorms } from '../modules/food/norms.ts'
import { memories } from '../modules/food/memories.ts'
import { frequentDishes, newDishOffer, pickSections, type NewDishOffer } from '../modules/food/picker.ts'
import { placeHints, placesOf, placeText, type Place } from '../modules/food/places.ts'
import { ratingText, tapStar } from '../modules/food/rating.ts'
import { previousMeal, repeatItems } from '../modules/food/repeat.ts'
import { summarize, type CategoryLine } from '../modules/food/summary.ts'
import {
  applyTemplate,
  checkTemplateName,
  createTemplate,
  defaultTemplateName,
  intakeFrom,
  itemsFromRecords,
  NAME_PROBLEM_TEXT,
  replaceItems,
  templatesOf,
  type PlacedItem,
  type TemplateKind,
} from '../modules/food/templates.ts'
import { useFood, writeIntakeEdit, writeTap, type Food } from '../modules/food/useFood.ts'
import { clearSkip, createSkip, readMainMeals, skipKey, skipOf, skippedKeys } from '../modules/food/skips.ts'
import {
  isQuiet,
  offerText,
  unansweredMeals,
  usualFoldId,
  usualOffer,
  waitingText,
  type Offer,
  type Unanswered,
} from '../modules/food/usual.ts'
import { weekRoute } from '../modules/food/week.ts'
import { DemoOffer } from '../shared/ui/Demo.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { askToLeave, differs } from '../shared/ui/leave.ts'
import { useOnce } from '../shared/ui/once.ts'
import { IosNote } from '../shared/ui/Install.tsx'
import { Nearby } from '../shared/ui/Nearby.tsx'
import { useNow } from '../shared/ui/useNow.ts'
import { syncDot } from '../shared/ui/syncDot.ts'
import { useSyncStatus } from '../shared/ui/useSync.ts'
import { useToday } from '../shared/ui/useToday.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'
import { AskAiLink } from '../shared/screens/AskAi.tsx'
import { OnThisDay } from '../shared/screens/OnThisDay.tsx'
import { useFirstRun } from '../shared/screens/useFirstRun.ts'
import { useWhatsNew } from '../shared/screens/useWhatsNew.ts'
import { config } from '../app/config.ts'
import { CHANGES } from '../changes.ts'
import { Card } from './card.ts'
import { useHeldDay, useHoldsDay } from './heldDay.ts'
import { KcalBlock, KcalNormEditor } from './KcalNorm.tsx'
import { DishChips, PickFound } from './Pick.tsx'
import { Stars } from './Stars.tsx'
import { useForms, type Forms } from './useForms.ts'
import { Welcome } from './Welcome.tsx'
import { WhatsNew } from '../shared/screens/WhatsNew.tsx'

type Data = Food['data']

/** Сохранение с ошибкой на экране. true — прошло. */
type Save = (action: () => Promise<unknown>) => Promise<boolean>

/** Как часто сверять текущий приём с часами: границы — целые часы. */
const CLOCK_MS = 60_000

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/**
 * Главный экран «Сегодня»: четыре приёма дня и записанное в них (Р-11).
 *
 * Запись — один тап по блюду (CLAUDE.md, «Правила интерфейса»): у сегодняшнего
 * дня список блюд текущего приёма открыт сам, приём — по часам устройства.
 * Порции, граммы, время, оценка, место и заметка — правкой записи, по желанию
 * (Р-14, Р-18, Р-65, Р-70).
 *
 * После перерыва, пока день пуст, вопросов о пропущенном нет: спокойная
 * карточка и те же приёмы (`isQuiet`, Р-80).
 *
 * Прошлый день — тот же экран с `?day=ГГГГ-ММ-ДД`, как «Время» в «Делу Время»
 * (их Р-25, Р-27): день в адресе переживает перезагрузку, без параметра —
 * сегодня; это и адрес ярлыка «Записать».
 *
 * Наступила полночь, а здесь набрано, — экран остаётся на прежнем дне, пока
 * не запишут, не сотрут или не закроют форму (Р-94).
 */
export function Today() {
  const today = useToday()
  const [params, setParams] = useSearchParams()
  const held = useHeldDay(today)
  const asked = params.get('day')
  /** День, на котором экран стоял бы без набранного. */
  const due = viewedDay(asked, today)
  // Выбранный руками день — как в адресе: от полуночи он не меняется.
  const day = due === asked ? due : held.day
  const isToday = day === today
  /** Сегодняшний — или тот, что был сегодняшним, пока на нём дописывают. */
  const isCurrent = day === held.day
  const food = useFood()
  const [hours, setHours] = useState<MealHours>(DEFAULT_MEAL_HOURS)
  const mark = syncDot(useSyncStatus())
  // В счёт первого запуска — все хранилища: у «Трапезы» данные человека — все пять (Р-15).
  const first = useFirstRun(config.stores)
  const news = useWhatsNew(first, CHANGES)

  useEffect(() => {
    void db.settings.get(MEAL_HOURS_KEY).then((stored) => setHours(readMealHours(stored)))
  }, [])

  // Показали другой день — экран с начала: «В этот день» — в самом низу, а адрес
  // тот же экран, и чужой день открылся бы с конца (Р-87). «Назад» возвращает,
  // где стояли, — это делает браузер.
  const navigation = useNavigationType()
  const shownDay = useRef(day)
  useEffect(() => {
    if (shownDay.current === day) return
    shownDay.current = day
    if (navigation !== 'POP') window.scrollTo(0, 0)
  }, [day, navigation])

  // Сегодняшний — без параметра: ровно тот адрес, что открывает ярлык.
  const show = (next: DateStr) => {
    const go = () => setParams(next === today ? {} : { day: next })
    if (next !== today || held.day === today) return go()
    // С удержанного дня адрес может и не смениться — маршруты о набранном не спросят.
    askToLeave(() => {
      held.release()
      if (asked !== null) go()
    })
  }

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row today-head">
          <h1>{isToday ? 'Сегодня' : 'День'}</h1>
          <div className="screen-head__tools">
            {/* Лента — не вкладка: её открывают найти день, а не каждый день (Р-33). */}
            <Link className="gear" to="/feed" aria-label="Лента и поиск">
              <span aria-hidden="true">⌕</span>
            </Link>
            {/* Покупки — не вкладка: список нужен раз в неделю, перед магазином (Р-40, Р-67).
                Тележка — рисунок в цвет соседних глифов: значок-эмодзи был бы цветным. */}
            <Link className="gear" to="/shopping" aria-label="Покупки">
              <svg className="gear__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2 3h3l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h9.2a1.5 1.5 0 0 0 1.5-1.2L21 7H6" />
                <circle cx="9.5" cy="20" r="1.4" />
                <circle cx="17.5" cy="20" r="1.4" />
              </svg>
            </Link>
            {/* Справка нужна, когда что-то непонятно, — а это случается здесь. */}
            <Link className="gear" to="/help" aria-label="Справка">
              <span aria-hidden="true">?</span>
            </Link>
            {/* Вопрос ИИ с записями — в шапке, а не в «Настройках»: там его не находят (Я-50 «FamilyCore»). */}
            <AskAiLink />
            <Link className="gear" to="/settings" aria-label="Настройки">
              <span aria-hidden="true">⚙</span>
              {/* Синхронизация живёт в фоне: точка зовёт в «Настройки». */}
              {mark && <span className={mark} aria-hidden="true" />}
            </Link>
          </div>
        </div>
        <div className="day-nav">
          <button type="button" className="icon-btn" aria-label="Предыдущий день" onClick={() => show(addDays(day, -1))}>
            ‹
          </button>
          {/* Календарь — поле даты браузера: к дню месяцы назад одним выбором. */}
          <input
            type="date"
            name="day"
            className="day-nav__date"
            aria-label="Выбрать день"
            max={today}
            value={day}
            onChange={(event) => {
              // Пустое — поле очистили крестиком: переходить некуда.
              if (event.target.value) show(viewedDay(event.target.value, today))
            }}
          />
          <button
            type="button"
            className="icon-btn"
            aria-label="Следующий день"
            disabled={isToday}
            onClick={() => show(addDays(day, 1))}
          >
            ›
          </button>
        </div>
        <p className="muted">
          {formatDateLong(day)}
          {isToday && ' · сегодня'}
        </p>
        {day !== due && <p>{DAY_HELD}</p>}
        {!isToday && (
          <button type="button" className="link-btn" onClick={() => show(today)}>
            К сегодняшнему дню
          </button>
        )}
      </header>

      {/* Демо — один раз, на пустой базе без токена «семья» (Я-45 «FamilyCore»).
          В счёт — тот же список, что у первого запуска. */}
      <DemoOffer own={config.stores} />

      {/* Первый запуск: пока база пуста и приветствие не закрыли. */}
      {first.welcome && <Welcome onDone={first.dismissWelcome} />}

      {/* После обновления — что поменялось. Свежей установке — ничего. */}
      {news.show.length > 0 && <WhatsNew changes={news.show} onDone={news.dismiss} />}

      {/* iPhone во вкладке Safari: у установленного своё хранилище. */}
      {first.iosNote && (
        <section className="stub block">
          <IosNote empty={first.iosNote === 'before'} />
          <button type="button" className="link-btn" onClick={first.hideIosNote}>
            Скрыть
          </button>
        </section>
      )}

      {food.status === 'failed' && <p className="error">Записи не прочитались: {food.error}</p>}
      {/* Ключ — день: открытый приём и правка записи — про свой день. Набранное внутри держит его после полуночи (Р-94). */}
      {food.status === 'ready' && (
        <Card cards={held.inside}>
          <Day key={day} day={day} today={today} isCurrent={isCurrent} data={food.data} hours={hours} />
        </Card>
      )}
    </>
  )
}

function Day({
  day,
  today,
  isCurrent,
  data,
  hours,
}: {
  day: DateStr
  /** Настоящее сегодня: удержанный день уже прошёл. */
  today: DateStr
  /** Сегодняшний день — или удержанный набранным (Р-94). */
  isCurrent: boolean
  data: Data
  hours: MealHours
}) {
  const tick = useNow(CLOCK_MS, isCurrent)
  // День кончился, а экран ещё на нём, — часы стоят на том, что было видно: сменись приём,
  // с ним ушли бы и «Не было», и поиск блюда вместе с набранным.
  const [now, setNow] = useState(tick)
  const over = day < today || toDateStr(tick) > day
  if (!over && now !== tick) setNow(tick)
  // undefined — приём не выбирали: у сегодняшнего дня открыт текущий.
  const [chosen, setChosen] = useState<Meal | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const edits = useForms<Draft<IntakeInput>>()
  const current = isCurrent ? currentMeal(now, hours) : null
  const open = chosen === undefined ? current : chosen

  const save: Save = async (action) => {
    setError('')
    try {
      await action()
      return true
    } catch (failure) {
      setError(describe(failure))
      return false
    }
  }

  const dishes = new Map(data.dishes.map((dish) => [dish.id, dish]))
  const meals = dayMeals(data.intake, day)
  const dayRecords = Object.values(meals).flat()
  const live = activeDishes(data.dishes)
  const mains = readMainMeals(data.meals)
  // Норма калорий — та, что действует в показанный день (Р-78).
  const kcalNorm = kcalNormOn(data.meals, day)
  // Места — по всей истории, а не по дню: подсказки под полем «Где» (Р-70).
  const places = placesOf(data.intake)
  // «Не было» — у основного приёма, на сегодня — у начавшегося (Р-59).
  const started = startedMeals(current)
  // После перерыва «Сегодня» не спрашивает и не упрекает (Р-80). Прошлый день, открытый руками, — как всегда.
  const quiet = isCurrent && isQuiet(data.intake, skippedKeys(data.skips, data.intake), day)

  // Пустой справочник — подсказка над приёмами, а не вместо них: первое блюдо
  // заводится и поиском приёма (Р-37).
  const empty = live.length === 0 && dayRecords.length === 0

  return (
    <>
      {empty && (
        <section className="stub block">
          <p>Пока блюд нет.</p>
          <p className="muted">
            Наберите название в поиске приёма — блюдо заведётся и запишется. Списком —{' '}
            <Link to="/settings">«Настройки»</Link> → «Экспорт и импорт» → «Импорт записей»; справочник — на вкладке{' '}
            <Link to="/dishes">«Блюда»</Link>.
          </p>
        </section>
      )}
      {error && <p className="error">{error}</p>}
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      {quiet && <QuietCard />}
      {current !== null && !quiet && (
        <Usual
          day={day}
          today={today}
          current={current}
          mains={mains}
          data={data}
          dishes={dishes}
          save={save}
          onNote={setNote}
        />
      )}
      {!quiet && (
        <KcalBlock day={day} today={today} rules={kcalNorm} records={dayRecords} data={data} dishes={dishes} />
      )}
      <DayTemplates
        day={day}
        records={dayRecords}
        templates={data.templates}
        dishes={dishes}
        allowed={started}
        save={save}
        onNote={setNote}
      />
      {MEALS.map((meal) => (
        <MealBlock
          key={meal}
          meal={meal}
          day={day}
          today={today}
          current={day === today && meal === current}
          open={meal === open}
          onToggle={() => setChosen(meal === open ? null : meal)}
          records={meals[meal]}
          edits={edits}
          dishes={dishes}
          live={live}
          categories={data.categories}
          templates={data.templates}
          intake={data.intake}
          norms={data.norms}
          kcalNorm={kcalNorm}
          skips={data.skips}
          places={places}
          skippable={!quiet && mains.includes(meal) && started.includes(meal)}
          quiet={quiet}
          save={save}
          onNote={setNote}
        />
      ))}
      {dayRecords.length > 0 && (
        <SaveTemplate kind="day" records={dayRecords} templates={data.templates} dishes={dishes} save={save} onNote={setNote} />
      )}
      {/* Кто зовёт из соседних приложений (Р-87): после записи еды, а не перед ней. */}
      {day === today && <Nearby />}
      <NormsBlock day={day} today={today} data={data} dishes={dishes} />
      <DaySummaryBlock records={dayRecords} dishes={dishes} data={data} />
      {/* Где ели и что понравилось в это же число (Р-87) — вспомнить, а не сделать: последним. */}
      {day === today && <OnThisDay feedItems={memories} />}
    </>
  )
}

/**
 * Вместо вопросов после перерыва (Р-80): с чего начать и что полезно и без
 * записей. Сколько дней пропущено, не говорится — упрёк возвращению мешает.
 */
function QuietCard() {
  return (
    <section className="stub block quiet">
      <p>Начать можно с любого приёма — прошлые дни заполнять не нужно.</p>
      <div className="quiet__links">
        {/* Первой: что приготовить, полезно и без записей (Р-81). */}
        <Link className="btn" to="/shopping?v=cook">
          Что приготовить
        </Link>
        <Link className="btn" to="/shopping">
          Покупки
        </Link>
        <Link className="btn" to="/dishes?v=cafe">
          Кафе
        </Link>
      </div>
    </section>
  )
}

function MealBlock({
  meal,
  day,
  today,
  current,
  open,
  onToggle,
  records,
  edits,
  dishes,
  live,
  categories,
  templates,
  intake,
  norms,
  kcalNorm,
  skips,
  places,
  skippable,
  quiet,
  save,
  onNote,
}: {
  meal: Meal
  day: DateStr
  today: DateStr
  current: boolean
  open: boolean
  onToggle: () => void
  records: Intake[]
  /** Открытые правки записей — общие на день: запись могут переставить в другой приём. */
  edits: Forms<Draft<IntakeInput>>
  dishes: ReadonlyMap<string, Dish>
  live: Dish[]
  categories: Category[]
  templates: Template[]
  intake: Intake[]
  norms: Norm[]
  /** Норма калорий этого дня — для строки после тапа (Р-78). */
  kcalNorm: KcalRules | null
  skips: Skip[]
  /** Места всей истории — в строке записи и подсказками в правке (Р-70). */
  places: readonly Place[]
  /** Можно ли отметить «Не было»: основной приём, на сегодня — начавшийся (Р-59). */
  skippable: boolean
  /** Тихий режим (Р-80): пустой приём не назван «не записан». */
  quiet: boolean
  save: Save
  onNote: (text: string) => void
}) {
  // Отметка у приёма с едой не действует: еда главнее (Р-59).
  const skip = skipOf(skips, intake, day, meal)
  const summary =
    records.length > 0
      ? `${records.length} ${plural(records.length, FORMS.dish)}`
      : skip
        ? skipSummary(skip)
        : quiet
          ? ''
          : 'не записан'
  const marks = [summary, current ? 'сейчас' : ''].filter((each) => each !== '')

  /** Другая запись закрывает открытую в этом же приёме: набрано в ней — сначала спросить (Р-91). */
  function edit(record: Intake) {
    const show = () => edits.open(record.id, {}, records.map((each) => each.id))
    const typed = records.some((each) => {
      const saved = intakeInput(each)
      return differs(saved, withDraft(saved, edits.get(each.id) ?? {}))
    })
    if (typed) askToLeave(show)
    else show()
  }

  return (
    <section className="block meal">
      <h2 className="fold__head">
        <button type="button" className="fold__btn" aria-expanded={open} onClick={onToggle}>
          {MEAL_NAMES[meal]}
        </button>
        {marks.length > 0 && <span className="fold__summary">· {marks.join(' · ')}</span>}
      </h2>

      {records.length > 0 && (
        <ul className="plain meal__records">
          {records.map((record) => {
            const draft = edits.get(record.id)
            return draft ? (
              <RecordEditor
                key={record.id}
                record={record}
                draft={draft}
                onDraft={(next) => edits.change(record.id, () => next)}
                dish={dishes.get(record.dishId)}
                places={places}
                save={save}
                onDone={() => edits.close(record.id)}
              />
            ) : (
              <RecordRow
                key={record.id}
                record={record}
                dish={dishes.get(record.dishId)}
                places={places}
                onEdit={() => edit(record)}
              />
            )
          })}
        </ul>
      )}

      <MealTemplates meal={meal} day={day} records={records} templates={templates} dishes={dishes} save={save} onNote={onNote} />
      <Repeat meal={meal} day={day} records={records} intake={intake} dishes={dishes} save={save} onNote={onNote} />
      {records.length > 0 && (
        <SaveTemplate kind={meal} records={records} templates={templates} dishes={dishes} save={save} onNote={onNote} />
      )}
      {records.length > 0 && <ClearMeal meal={meal} day={day} intake={intake} dishes={dishes} save={save} onNote={onNote} />}
      {records.length === 0 && (skip || skippable) && (
        <MealSkip meal={meal} day={day} skip={skip} skips={skips} save={save} onNote={onNote} />
      )}

      {open && (
        <DishPicker
          meal={meal}
          day={day}
          today={today}
          records={records}
          live={live}
          categories={categories}
          intake={intake}
          dishes={dishes}
          norms={norms}
          kcalNorm={kcalNorm}
          save={save}
          onNote={onNote}
        />
      )}
    </section>
  )
}

function RecordRow({
  record,
  dish,
  places,
  onEdit,
}: {
  record: Intake
  dish: Dish | undefined
  places: readonly Place[]
  onEdit: () => void
}) {
  const amount = amountText(record)
  const rating = ratingText(record)
  const place = placeText(record, places)
  return (
    <li className="tblock">
      <button type="button" className="plain-btn tblock__main" aria-label={`Поправить: ${dish?.name ?? 'блюдо'}`} onClick={onEdit}>
        {dish?.name ?? 'Блюдо удалено'}
        {amount && <span className="muted"> · {amount}</span>}
        {record.at && <span className="muted"> · {record.at}</span>}
        {rating && <span className="muted"> · {rating}</span>}
        {place && <span className="muted"> · {place}</span>}
        {record.note && <span className="tblock__note muted"> {record.note}</span>}
      </button>
    </li>
  )
}

/**
 * Правка записи: приём, порции шагом ½ или граммы, время, оценка, место
 * и заметка — всё по желанию (Р-14, Р-18, Р-65, Р-70). Нетронутые поля —
 * из записи, какая она сейчас: прибавленная тапом порция видна сразу (Р-86).
 */
function RecordEditor({
  record,
  draft,
  onDraft,
  dish,
  places,
  save,
  onDone,
}: {
  record: Intake
  draft: Draft<IntakeInput>
  onDraft: (draft: Draft<IntakeInput>) => void
  dish: Dish | undefined
  places: readonly Place[]
  save: Save
  onDone: () => void
}) {
  const saved = intakeInput(record)
  const input = withDraft(saved, draft)
  const setInput = (next: IntakeInput) => onDraft(draftOf(saved, next))
  const [problem, setProblem] = useState('')
  useUnsaved(differs(saved, input))
  // Набранное в «Где» — отбор подсказок. Место, что уже стояло в записи или
  // поставлено тапом, отбором не считается: сменить его — тоже один тап.
  const [typedPlace, setTypedPlace] = useState('')
  const hints = placeHints(places, { id: record.id, date: record.date, meal: input.meal }, typedPlace)

  async function submit() {
    let refused = ''
    const done = await save(async () => {
      refused = await writeIntakeEdit(record.id, draft)
    })
    setProblem(refused)
    if (done && !refused) onDone()
  }

  async function remove() {
    // По сохранённой записи, а не по полям формы: пропадёт то, что в базе (Р-75).
    const question = removeQuestion(record, dish?.name)
    if (question !== null && !window.confirm(question)) return
    if (await save(() => db.remove('intake', record.id))) onDone()
  }

  return (
    <li>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <p className="lead">{dish?.name ?? 'Блюдо удалено'}</p>
        <label className="field">
          <span>Приём</span>
          <select
            name="intake-meal"
            value={input.meal}
            onChange={(event) => setInput({ ...input, meal: event.target.value as Meal })}
          >
            {MEALS.map((meal) => (
              <option key={meal} value={meal}>
                {MEAL_NAMES[meal]}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>Порции</span>
          <div className="row">
            <button
              type="button"
              className="icon-btn"
              aria-label="Меньше на половину"
              onClick={() => setInput({ ...input, portions: stepPortions(input.portions, -1) })}
            >
              −
            </button>
            <input
              name="intake-portions"
              inputMode="decimal"
              aria-label="Порции"
              value={input.portions}
              onChange={(event) => setInput({ ...input, portions: event.target.value })}
            />
            <button
              type="button"
              className="icon-btn"
              aria-label="Больше на половину"
              onClick={() => setInput({ ...input, portions: stepPortions(input.portions, 1) })}
            >
              +
            </button>
          </div>
        </div>
        <label className="field">
          <span>Граммы — если взвешено; главнее порций</span>
          <input
            name="intake-grams"
            inputMode="decimal"
            value={input.grams}
            onChange={(event) => setInput({ ...input, grams: event.target.value })}
          />
        </label>
        <label className="field">
          <span>Время — по желанию</span>
          <input
            name="intake-at"
            type="time"
            value={input.at}
            onChange={(event) => setInput({ ...input, at: event.target.value })}
          />
        </label>
        {/* Оценка этого раза (Р-65): тап по звезде ставит, по выбранной — снимает. */}
        <div className="field">
          <span>Оценка — по желанию</span>
          <Stars rating={input.rating} onTap={(star) => setInput({ ...input, rating: tapStar(input.rating, star) })} />
        </div>
        {/* Место этого раза (Р-70): вписать или поставить прежнее тапом. */}
        <label className="field">
          <span>Где — по желанию</span>
          <input
            name="intake-place"
            autoComplete="off"
            value={input.place}
            onChange={(event) => {
              setTypedPlace(event.target.value)
              setInput({ ...input, place: event.target.value })
            }}
          />
        </label>
        {hints.length > 0 && (
          <div className="chips place-hints" role="group" aria-label="Прежние места">
            {hints.map((name) => {
              const chosen = sameName(name, input.place)
              return (
                <button
                  key={name}
                  type="button"
                  className={chosen ? 'chip chip--on' : 'chip'}
                  aria-pressed={chosen}
                  onClick={() => {
                    setTypedPlace('')
                    setInput({ ...input, place: name })
                  }}
                >
                  {name}
                </button>
              )
            })}
          </div>
        )}
        <label className="field">
          <span>Заметка</span>
          <input
            name="intake-note"
            value={input.note}
            placeholder="изжога, без сахара"
            onChange={(event) => setInput({ ...input, note: event.target.value })}
          />
        </label>
        {problem && <p className="error">{problem}</p>}
        <div className="form__actions">
          <button type="button" className="btn" onClick={onDone}>
            Отмена
          </button>
          <button type="submit" className="btn btn--primary">
            Сохранить
          </button>
        </div>
        {/* Своей строкой, как у блюда на «Блюдах»: три кнопки в ряд на узкий телефон не входят. */}
        <div className="cat__remove">
          <button type="button" className="btn btn--danger" onClick={() => void remove()}>
            Удалить
          </button>
        </div>
      </form>
    </li>
  )
}

/**
 * «Как вчера» (Р-08): копия последнего такого же приёма до этого дня, без
 * дублей — одним тапом. Было не вчера — на кнопке дата. Повторять нечего —
 * кнопки нет.
 */
function Repeat({
  meal,
  day,
  records,
  intake,
  dishes,
  save,
  onNote,
}: {
  meal: Meal
  day: DateStr
  records: Intake[]
  intake: Intake[]
  dishes: ReadonlyMap<string, Dish>
  save: Save
  onNote: (text: string) => void
}) {
  // Двойной тап не пишет приём дважды: второй успевает раньше, чем экран
  // перечитает базу (Я-49 «FamilyCore»). Так же — у шаблонов и «Как обычно?».
  const { busy, once } = useOnce()
  const previous = previousMeal(intake, meal, day)
  const items = previous ? repeatItems(previous.records, records) : []
  if (!previous || items.length === 0) return null

  const when = previous.date === addDays(day, -1) ? 'вчера' : formatDate(previous.date)
  const names = items.map((item) => dishes.get(item.dishId)?.name ?? 'блюдо').join(', ')

  async function apply() {
    const made = items.map((item): Intake => ({ id: ulid(), updatedAt: nowIso(), date: day, meal, ...item }))
    if (await save(() => db.putMany('intake', made))) onNote(`${MEAL_NAMES[meal]} — как ${when}: ${names}`)
  }

  return (
    <button type="button" className="link-btn meal__repeat" disabled={busy} onClick={() => void once(apply)}>
      Как {when}: {names}
    </button>
  )
}

/**
 * «Очистить» приём: случайно записанное — разом, а не по одному блюду.
 * С подтверждением, как удаление на «Блюдах»; блюда и шаблоны не трогаются.
 */
function ClearMeal({
  meal,
  day,
  intake,
  dishes,
  save,
  onNote,
}: {
  meal: Meal
  day: DateStr
  intake: Intake[]
  dishes: ReadonlyMap<string, Dish>
  save: Save
  onNote: (text: string) => void
}) {
  const removed = clearMeal(intake, day, meal)
  if (removed.length === 0) return null

  const what = `${MEAL_NAMES[meal].toLowerCase()} за ${formatDateLong(day)}`
  const count = `${removed.length} ${plural(removed.length, FORMS.dish)}`

  async function apply() {
    if (!window.confirm(`Очистить ${what}: ${count}? Блюда в справочнике и шаблоны останутся.`)) return
    if (await save(() => db.putMany('intake', removed))) {
      onNote(`${MEAL_NAMES[meal]} за ${formatDateLong(day)} очищен: ${count} — ${dishNames(removed, dishes)}`)
    }
  }

  return (
    <button type="button" className="link-btn meal__save" onClick={() => void apply()}>
      Очистить
    </button>
  )
}

/** Итог у заголовка приёма с отметкой: «не было — не успел». */
function skipSummary(skip: Skip): string {
  return skip.reason ? `не было — ${skip.reason}` : 'не было'
}

/** Записать отметку «Не было» (Р-59). true — прошло. */
async function writeSkip(save: Save, date: DateStr, meal: Meal, reason: string): Promise<boolean> {
  return save(() => db.put('skips', createSkip(date, meal, reason, ulid(), nowIso())))
}

/** Строка после отметки: «Вчера, ужин — не было: не успел». */
function skippedNote(what: string, reason: string): string {
  return reason.trim() ? `${what} — не было: ${reason.trim()}` : `${what} — не было`
}

/**
 * «Не было» у пустого основного приёма (Р-59) — в том числе задним числом;
 * здесь же снимается. Причина — по желанию: «Готово» и без неё. Записанная
 * в приём еда снимает отметку сама.
 */
function MealSkip({
  meal,
  day,
  skip,
  skips,
  save,
  onNote,
}: {
  meal: Meal
  day: DateStr
  skip: Skip | undefined
  skips: Skip[]
  save: Save
  onNote: (text: string) => void
}) {
  const [asking, setAsking] = useState(false)
  const what = `${MEAL_NAMES[meal]} за ${formatDateLong(day)}`

  if (skip) {
    const lift = async () => {
      if (await save(() => db.putMany('skips', clearSkip(skips, day, meal)))) onNote(`${what} — отметка «Не было» снята`)
    }
    return (
      <button type="button" className="link-btn meal__save" onClick={() => void lift()}>
        Снять «Не было»
      </button>
    )
  }

  if (!asking) {
    return (
      <button type="button" className="link-btn meal__save" onClick={() => setAsking(true)}>
        Не было
      </button>
    )
  }

  return (
    <SkipForm
      onCancel={() => setAsking(false)}
      onDone={async (reason) => {
        if (await writeSkip(save, day, meal, reason)) {
          setAsking(false)
          onNote(skippedNote(what, reason))
        }
      }}
    />
  )
}

/** Причина «Не было» — по желанию (Р-59): «Готово» и с пустым полем. */
function SkipForm({ onDone, onCancel }: { onDone: (reason: string) => Promise<void>; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  useUnsaved(differs('', reason))
  return (
    <form
      className="form skip-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void onDone(reason)
      }}
    >
      <label className="field">
        <span>Причина — по желанию</span>
        <input
          name="skip-reason"
          value={reason}
          placeholder="не успел, плохо себя чувствовал"
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <div className="form__actions">
        <button type="button" className="btn" onClick={onCancel}>
          Отмена
        </button>
        <button type="submit" className="btn btn--primary">
          Готово
        </button>
      </div>
    </form>
  )
}

/**
 * «Как обычно?» (Р-29) — наверху сегодняшнего дня: вчерашние основные приёмы
 * без записей и сегодняшние до текущего. Одним тапом — шаблон или обычные
 * блюда приёма; «Не было» с причиной по желанию — приём больше не
 * спрашивается, и отметку видят все устройства и отчёты (Р-59). Снятые
 * в «Основных приёмах» не спрашиваются. Сворачивается (Р-31): у заголовка —
 * сколько приёмов ждут; каждый день начинается развёрнутым, свёрнутый
 * остаётся свёрнутым до конца дня (Р-32). Ждут два приёма или больше —
 * «Записать все»: каждому то, что на его кнопке (Р-80). День удержан
 * набранным (Р-94) — вместо «сегодня» и «вчера» даты: сегодня уже другое.
 */
function Usual({
  day,
  today,
  current,
  mains,
  data,
  dishes,
  save,
  onNote,
}: {
  /** День экрана: о нём и о вчерашнем до него спрашивает блок. */
  day: DateStr
  /** Настоящее сегодня. */
  today: DateStr
  current: Meal
  mains: readonly Meal[]
  data: Data
  dishes: ReadonlyMap<string, Dish>
  save: Save
  onNote: (text: string) => void
}) {
  // Строка, у которой открыта причина «Не было», — ключ `skipKey`.
  const [asking, setAsking] = useState<string | null>(null)
  const { busy, once } = useOnce()

  const skipped = skippedKeys(data.skips, data.intake)
  const rows = unansweredMeals(data.intake, day, current, skipped, mains).flatMap((row) => {
    const offer = usualOffer(row.meal, row.date, data.templates, data.intake, dishes)
    return offer ? [{ ...row, offer }] : []
  })
  if (rows.length === 0) return null

  const dayName = (date: DateStr) => (day !== today ? formatDateLong(date) : date === today ? 'Сегодня' : 'Вчера')
  const when = (row: Unanswered) => `${dayName(row.date)}, ${MEAL_NAMES[row.meal].toLowerCase()}`

  /**
   * Один приём или все разом — одной записью в базу. Пуст ли приём, сверяется
   * с базой, а не с экраном: он перечитывает её позже, и тап, успевший
   * в этот промежуток, записал бы приём второй раз (Р-80).
   */
  async function accept(chosen: readonly (Unanswered & { offer: Offer })[]) {
    await save(async () => {
      const known = await db.getByIndex('intake', 'date', { from: addDays(day, -1), to: day })
      const left = chosen.filter((row) => !known.some((record) => record.date === row.date && record.meal === row.meal))
      if (left.length === 0) return
      const made = left.flatMap((row) =>
        intakeFrom(
          row.offer.items.map((item) => ({ ...item, meal: row.meal })),
          row.date,
        ),
      )
      await db.putMany('intake', made)
      onNote(left.map((row) => `${when(row)} — ${offerText(row.offer, row.meal, dishes)}`).join('; '))
    })
  }

  // Пока у приёма вписывают причину «Не было», «Записать все» нет: она записала бы и его.
  const skipping = rows.some((row) => skipKey(row.date, row.meal) === asking)

  /** «Не было» у другого приёма закрывает открытую причину — сначала спросить (Р-91). */
  function ask(key: string) {
    if (asking === null) setAsking(key)
    else askToLeave(() => setAsking(key))
  }

  async function skip(row: Unanswered, reason: string) {
    if (await writeSkip(save, row.date, row.meal, reason)) {
      setAsking(null)
      onNote(skippedNote(when(row), reason))
    }
  }

  return (
    <Fold id={usualFoldId(day)} title="Как обычно?" summary={waitingText(rows.length)}>
      <ul className="plain">
        {rows.map((row) => {
          const key = skipKey(row.date, row.meal)
          return (
            <li key={key} className="usual__row">
              <p className="usual__what">{when(row)} — не записан</p>
              {asking === key ? (
                <SkipForm onCancel={() => setAsking(null)} onDone={(reason) => skip(row, reason)} />
              ) : (
                <div className="row row--wrap">
                  <button
                    type="button"
                    className="btn btn--primary usual__yes"
                    disabled={busy}
                    onClick={() => void once(() => accept([row]))}
                  >
                    {offerText(row.offer, row.meal, dishes)}
                  </button>
                  <button type="button" className="btn" onClick={() => ask(key)}>
                    Не было
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {rows.length > 1 && !skipping && (
        <button type="button" className="btn usual__all" disabled={busy} onClick={() => void once(() => accept(rows))}>
          Записать все {rows.length}
        </button>
      )}
    </Fold>
  )
}

/** Названия блюд через запятую — для кнопок и строки после записи. */
function dishNames(items: readonly { dishId: string }[], dishes: ReadonlyMap<string, Dish>): string {
  return items.map((item) => dishes.get(item.dishId)?.name ?? 'блюдо').join(', ')
}

/**
 * Шаблоны этого приёма (Р-08, Р-28): кнопка — что поставит, без дублей.
 * Ставить нечего — кнопки нет, как у «как вчера».
 */
function MealTemplates({
  meal,
  day,
  records,
  templates,
  dishes,
  save,
  onNote,
}: {
  meal: Meal
  day: DateStr
  records: Intake[]
  templates: Template[]
  dishes: ReadonlyMap<string, Dish>
  save: Save
  onNote: (text: string) => void
}) {
  const { busy, once } = useOnce()
  const offers = templatesOf(templates, meal).flatMap((template) => {
    const { add } = applyTemplate(template, records, [meal], dishes)
    return add.length > 0 ? [{ template, add }] : []
  })

  async function apply(template: Template, add: PlacedItem[]) {
    if (await save(() => db.putMany('intake', intakeFrom(add, day)))) {
      onNote(`${MEAL_NAMES[meal]} — «${template.name}»: ${dishNames(add, dishes)}`)
    }
  }

  return offers.map(({ template, add }) => (
    <button
      key={template.id}
      type="button"
      className="link-btn meal__repeat"
      disabled={busy}
      onClick={() => void once(() => apply(template, add))}
    >
      «{template.name}»: {dishNames(add, dishes)}
    </button>
  ))
}

/**
 * Шаблоны дня (Р-28) — над приёмами. На сегодня пишут только начавшиеся
 * приёмы: утром шаблон не записывает несъеденный ужин; остальное — позже.
 * На прошлый день — целиком.
 */
function DayTemplates({
  day,
  records,
  templates,
  dishes,
  allowed,
  save,
  onNote,
}: {
  day: DateStr
  records: Intake[]
  templates: Template[]
  dishes: ReadonlyMap<string, Dish>
  allowed: Meal[]
  save: Save
  onNote: (text: string) => void
}) {
  const { busy, once } = useOnce()
  const offers = templatesOf(templates, 'day').flatMap((template) => {
    const applied = applyTemplate(template, records, allowed, dishes)
    return applied.add.length > 0 ? [{ template, ...applied }] : []
  })
  if (offers.length === 0) return null

  const mealList = (meals: readonly Meal[]) => meals.map((meal) => MEAL_NAMES[meal].toLowerCase()).join(', ')
  const mealsOf = (add: readonly PlacedItem[]) => MEALS.filter((meal) => add.some((item) => item.meal === meal))

  async function apply(template: Template, add: PlacedItem[], later: Meal[]) {
    if (await save(() => db.putMany('intake', intakeFrom(add, day)))) {
      const written = `«${template.name}»: ${add.length} ${plural(add.length, FORMS.dish)} — ${mealList(mealsOf(add))}`
      onNote(later.length > 0 ? `${written} · на потом: ${mealList(later)}` : written)
    }
  }

  return (
    <div className="day-templates">
      {offers.map(({ template, add, later }) => (
        <button
          key={template.id}
          type="button"
          className="link-btn meal__repeat"
          disabled={busy}
          onClick={() => void once(() => apply(template, add, later))}
        >
          День по шаблону «{template.name}»: {mealList(mealsOf(add))}
        </button>
      ))}
    </div>
  )
}

/**
 * «Сохранить как шаблон» (Р-28): из записанного приёма или всего дня.
 * Название того же вида уже занято — сохранение заменяет состав того шаблона.
 */
function SaveTemplate({
  kind,
  records,
  templates,
  dishes,
  save,
  onNote,
}: {
  kind: TemplateKind
  records: Intake[]
  templates: Template[]
  dishes: ReadonlyMap<string, Dish>
  save: Save
  onNote: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(() => defaultTemplateName(kind))
  // Название в миг открытия: после записи в поле остаётся прежнее, и набранным оно не считается (Р-91).
  const [start, setStart] = useState(name)
  useUnsaved(open && differs(start, name))
  // Двойной тап по «Сохранить» не заводит второй такой же шаблон.
  const { busy, once } = useOnce()
  const label = kind === 'day' ? 'Сохранить день как шаблон' : 'Сохранить как шаблон'

  if (!open) {
    return (
      <button
        type="button"
        className="link-btn meal__save"
        onClick={() => {
          setStart(name)
          setOpen(true)
        }}
      >
        {label}
      </button>
    )
  }

  const check = checkTemplateName(templates, name, kind)
  const items = itemsFromRecords(records, kind === 'day')

  async function submit() {
    if (!check.ok && check.problem !== 'same-kind') return
    const record = check.ok ? createTemplate(templates, name, kind, items) : replaceItems(check.existing, items)
    if (await save(() => db.put('templates', record))) {
      const what = kind === 'day' ? `${items.length} ${plural(items.length, FORMS.dish)}` : dishNames(items, dishes)
      onNote(`${check.ok ? 'Шаблон сохранён' : 'Состав шаблона заменён'} — «${record.name}»: ${what}`)
      setOpen(false)
    }
  }

  const replacing = !check.ok && check.problem === 'same-kind'

  return (
    <form
      className="form template-save"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void once(submit)
      }}
    >
      <label className="field">
        <span>{label} — название</span>
        <input name="template-name" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      {!check.ok && (
        <p className={replacing ? 'muted' : 'error'}>
          {NAME_PROBLEM_TEXT[check.problem]}
          {replacing && ' — его состав заменится записанным'}
        </p>
      )}
      <div className="form__actions">
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          Отмена
        </button>
        <button type="submit" className="btn btn--primary" disabled={busy || (!check.ok && !replacing)}>
          {replacing ? 'Заменить состав' : 'Сохранить'}
        </button>
      </div>
    </form>
  )
}

/**
 * Выбор блюда в приёме (Р-26): «Частые» сверху, дальше все блюда по
 * категориям, свёрнутыми; тап — запись. Много блюд — поиск над списком,
 * найденное под названиями категорий, и видно, сколько найдено из скольких.
 */
function DishPicker({
  meal,
  day,
  today,
  records,
  live,
  categories,
  intake,
  dishes,
  norms,
  kcalNorm,
  save,
  onNote,
}: {
  meal: Meal
  day: DateStr
  /** Настоящее сегодня: показанный день бывает и прошлым (Р-74). */
  today: DateStr
  records: Intake[]
  live: Dish[]
  categories: Category[]
  intake: Intake[]
  dishes: ReadonlyMap<string, Dish>
  norms: Norm[]
  kcalNorm: KcalRules | null
  save: Save
  onNote: (text: string) => void
}) {
  const [query, setQuery] = useState('')
  // Название нового блюда держит день после полуночи (Р-94). Записали найденное — поиск своё
  // отработал: текст в поле остаётся, но держать нечего.
  const [spent, setSpent] = useState('')
  useHoldsDay(query !== spent && newDishOffer(query, [...dishes.values()]) !== null)
  // Только «Завести и записать»: кнопки блюд не гаснут — повторный тап
  // прибавляет порцию, а быстрые тапы ждут друг друга в `writeTap`.
  const { busy, once } = useOnce()
  const present = new Set(records.map((record) => record.dishId))
  const key = normName(query)
  const sections = pickSections(live, categories, intake, meal, day)
  const frequent = frequentDishes(live, intake, meal, day)

  const chips = (list: readonly Dish[]) => <DishChips dishes={list} present={present} onTap={(dish) => void tap(dish)} />

  async function tap(dish: Dish) {
    await save(async () => {
      const { before, result } = await writeTap(day, meal, dish.id)
      if ('blocked' in result) {
        onNote(`«${dish.name}» здесь уже записано в граммах — поправьте ту запись`)
        return
      }
      setSpent(query)
      const amount = amountText(result.record)
      // Задетые нормы — по записям до тапа. Этот день — из базы: экран при
      // быстрых тапах отстаёт и прошлого тапа ещё не знает.
      const known = [...intake.filter((record) => record.date !== day), ...before]
      const touches = touchedNorms(norms, known, dishes, result.record, today).map(touchText)
      // Калории дня — уже с этой записью: прибавленная порция заменяет прежнюю.
      const after = [...before.filter((record) => record.id !== result.record.id), result.record]
      const kcal = kcalNorm ? [kcalNumberText(kcalNorm, sumKcal(after, dishes), day < today)] : []
      onNote([`${MEAL_NAMES[meal]}: ${dish.name}${amount ? ` — ${amount}` : ''}`, ...kcal, ...touches].join(' · '))
    })
  }

  // Блюда с таким названием нет — оно заводится отсюда и сразу записывается (Р-36, Р-84).
  async function addAndTap(offer: NonNullable<NewDishOffer>) {
    const dish =
      offer.kind === 'restore'
        ? { ...offer.dish, archived: false }
        : createDishFromSearch([...dishes.values()], offer.name, ulid())
    const record: Intake = { id: ulid(), updatedAt: nowIso(), date: day, meal, dishId: dish.id }
    const done = await save(async () => {
      await db.put('dishes', dish)
      await db.put('intake', record)
    })
    if (!done) return
    setQuery('')
    onNote(
      `${MEAL_NAMES[meal]}: ${dish.name} — ${offer.kind === 'restore' ? 'возвращено из архива' : 'новое блюдо без категории; категория, порция и калории — на «Блюдах»'}`,
    )
  }

  return (
    <div className="meal__pick">
      {/* Поиск — при любом числе блюд: он же вход «Завести и записать» (Р-37). */}
      <input
        className="search"
        type="search"
        name={`pick-${meal}`}
        placeholder="Найти блюдо"
        aria-label={`Найти блюдо для приёма «${MEAL_NAMES[meal]}»`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {key ? (
        <PickFound
          query={query}
          sections={sections}
          all={[...dishes.values()]}
          present={present}
          busy={busy}
          onTap={(dish) => void tap(dish)}
          onAdd={(offer) => void once(() => addAndTap(offer))}
        />
      ) : (
        <>
          {frequent.length > 0 && (
            <div className="pick__frequent">
              <h3 className="pick__label">Частые</h3>
              {chips(frequent)}
            </div>
          )}
          {/* Что свёрнуто — одно на все приёмы: категория та же. */}
          {sections.map((section) => (
            <Fold
              key={section.id ?? 'loose'}
              id={`pick:${section.id ?? 'loose'}`}
              title={section.name}
              summary={section.dishes.length}
              sub
              folded
            >
              {chips(section.dishes)}
            </Fold>
          ))}
        </>
      )}
    </div>
  )
}

/**
 * Нормы недели просматриваемого дня (Р-25): вся неделя, а не дни до него —
 * запись задним числом отвечает на вопрос недели целиком. Без цвета (Р-23).
 * Норм нет — блока нет.
 */
function NormsBlock({ day, today, data, dishes }: { day: DateStr; today: DateStr; data: Data; dishes: ReadonlyMap<string, Dish> }) {
  const norms = activeNorms(data.norms)
  if (norms.length === 0) return null
  const index = indexDays(data.intake, dishes)

  return (
    <Fold id="today:norms" title="Нормы недели" summary={`${norms.length} ${plural(norms.length, FORMS.norm)}`} folded>
      <p className="muted">{formatPeriod(weekPeriod(day))}</p>
      <table className="stats norms-today">
        <tbody>
          {norms.map((norm) => (
            <tr key={norm.id}>
              <td>{norm.name}</td>
              <td className="num">{normCheckText(norm, checkWeek(norm, index, day, today))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Link to={weekRoute(day, today)}>Неделя целиком</Link>
    </Fold>
  )
}

/**
 * Итог дня (Р-01, Р-18): порции по группам и категориям, калории с основанием.
 * Группа из одной одноимённой категории — одной строкой. Блюда без категории
 * названы отдельно: итог не прячет записи молча.
 */
function DaySummaryBlock({ records, dishes, data }: { records: Intake[]; dishes: ReadonlyMap<string, Dish>; data: Data }) {
  const summary = summarize(records, dishes, data.categories)
  if (summary.records === 0) return null
  const kcal = kcalText(summary.kcal)

  return (
    <Fold id="today:summary" title="Итог дня" summary={portions(summary.portions)}>
      <div className="day-sum">
        <p className="lead">
          {portions(summary.portions)} в {summary.records} {plural(summary.records, ['записи', 'записях', 'записях'])}
        </p>
        {kcal && <p className="muted">{kcal}</p>}
        {/* Нормы калорий ещё нет — поставить её здесь; есть — кнопка в блоке «Калории» (Р-78). */}
        <KcalNormEditor records={data.meals} offer />
        <table className="stats">
          <tbody>
            {summary.groups.flatMap((group) => {
              const single = group.categories.length === 1 && (group.name === null || group.name === group.categories[0]?.name)
              if (single) {
                const only = group.categories[0] as CategoryLine
                return [
                  <tr key={only.id}>
                    <td>{only.name}</td>
                    <td className="num">{formatNumber(only.portions)}</td>
                  </tr>,
                ]
              }
              return [
                <tr key={`group:${group.name}`} className="stats__group">
                  <td>{group.name}</td>
                  <td className="num">{formatNumber(group.portions)}</td>
                </tr>,
                ...group.categories.map((line) => (
                  <tr key={line.id}>
                    <td className="stats__sub">{line.name}</td>
                    <td className="num muted">{formatNumber(line.portions)}</td>
                  </tr>
                )),
              ]
            })}
            {summary.looseRecords > 0 && (
              <tr>
                <td>Без категории</td>
                <td className="num">{formatNumber(summary.loose)}</td>
              </tr>
            )}
          </tbody>
        </table>
        {summary.assumed > 0 && (
          <p className="muted">
            В граммах без веса порции — посчитано по одной порции: {summary.assumed}{' '}
            {plural(summary.assumed, FORMS.record)}.
          </p>
        )}
      </div>
    </Fold>
  )
}
