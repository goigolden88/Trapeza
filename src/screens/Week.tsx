import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import {
  addDays,
  days as daysText,
  formatDateLong,
  formatPeriod,
  monthOf,
  nowIso,
  plural,
  weekStart,
  type DateStr,
} from '../shared/core/dates.ts'
import type { Edited } from '../shared/core/edited.ts'
import { ulid } from '../shared/core/id.ts'
import type { FieldNames } from '../shared/ui/edited.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import { useOnce } from '../shared/ui/once.ts'
import type { Category, Norm, Skip } from '../app/model.ts'
import { activeCategories, sortCategories } from '../modules/food/catalog.ts'
import {
  FORMS,
  formatNumber,
  MEAL_NAMES,
  MEALS,
  normCheckText,
  normHistoryText,
  normRuleText,
  portions,
  WEEK_HELD,
  WEEKDAYS_SHORT,
} from '../modules/food/labels.ts'
import { viewedDay } from '../modules/food/day.ts'
import { kcalDayText, kcalJudge, kcalSpan, type JudgedDay, type KcalSpan } from '../modules/food/kcalDays.ts'
import { kcalBasisText } from '../modules/food/kcalNorm.ts'
import {
  activeNorms,
  applyNorm,
  checkWeek,
  createNorm,
  indexDays,
  moveNorm,
  MAX_LIMIT_DAYS,
  MIN_LIMIT_DAYS,
  MIN_NORM_DAYS,
  NORM_BARS_WEEKS,
  normHistory,
  normInput,
  readNorm,
  WEEK_DAYS,
  type DayIndex,
  type NormInput,
} from '../modules/food/norms.ts'
import { periodSkips, skipLineText } from '../modules/food/skips.ts'
import { useFood, type Food } from '../modules/food/useFood.ts'
import { dayHref, loggedText, viewedWeek, weekKcalText, weekSummary, type WeekSummary } from '../modules/food/week.ts'
import { weekdayDishes, weekdayLineText, weekdayWindowText, type Weekdays } from '../modules/food/weekdays.ts'
import { BarChart, MiniBars } from '../shared/ui/BarChart.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { askToLeave, differs } from '../shared/ui/leave.ts'
import { useToday } from '../shared/ui/useToday.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'
import { Card } from './card.ts'
import { useHeldDay } from './heldDay.ts'
import { KcalNormRow } from './KcalNorm.tsx'
import { Month, ViewToggle } from './Month.tsx'

type Data = Food['data']

/** Сохранение с ошибкой на экране. true — прошло. */
type Save = (action: () => Promise<unknown>) => Promise<boolean>

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/**
 * «Неделя» (Р-25): отвечает ли неделя нормам (Р-01, Р-13) — и из чего она
 * была. Нормы здесь же и заводятся.
 *
 * Любая неделя — `?w=` с любым её днём; без параметра — текущая, в будущее
 * не листается. Отклик без цвета (Р-23), неделя в счёт истории — по ясному
 * исходу (Р-24). Переключатель «Неделя / Месяц» — итог месяца (Р-61, Р-72),
 * `Month.tsx`.
 *
 * Наступил понедельник, а в форме нормы набрано, — экран остаётся на прошлой
 * неделе, пока не запишут, не сотрут или не закроют форму (Р-94).
 */
export function Week() {
  const today = useToday()
  const [params, setParams] = useSearchParams()
  const current = weekStart(today)
  const held = useHeldDay(current)
  const asked = params.get('w')
  /** Неделя, на которой экран стоял бы без набранного. */
  const due = viewedWeek(asked, today)
  // Выбранная руками неделя — как в адресе: от полуночи она не меняется.
  const monday = asked !== null && viewedDay(asked, today) === asked ? due : held.day
  const isCurrent = monday === current
  const food = useFood()

  // «Месяц» (Р-61) — `?m=`; неделя остаётся в адресе, куда вернуться.
  if (params.has('m')) return <Month today={today} food={food} />

  // Текущая — без параметра, как сегодняшний день на «Сегодня».
  const show = (day: DateStr) => {
    const next = viewedWeek(day, today)
    const go = () => setParams(next === current ? {} : { w: next })
    if (next !== current || held.day === current) return go()
    // С удержанной недели адрес может и не смениться — маршруты о набранном не спросят.
    askToLeave(() => {
      held.release()
      if (asked !== null) go()
    })
  }
  const toMonth = () => setParams(isCurrent ? { m: monthOf(today) } : { w: monday, m: monthOf(today) })

  return (
    <>
      <header className="screen-head">
        <h1>Неделя</h1>
        <ViewToggle month={false} onWeek={() => undefined} onMonth={toMonth} />
        <div className="day-nav">
          <button type="button" className="icon-btn" aria-label="Предыдущая неделя" onClick={() => show(addDays(monday, -7))}>
            ‹
          </button>
          {/* Календарь — любой день недели ведёт к ней. */}
          <input
            type="date"
            name="week"
            className="day-nav__date"
            aria-label="Выбрать неделю"
            max={today}
            value={monday}
            onChange={(event) => {
              if (event.target.value) show(event.target.value)
            }}
          />
          <button
            type="button"
            className="icon-btn"
            aria-label="Следующая неделя"
            disabled={isCurrent}
            onClick={() => show(addDays(monday, 7))}
          >
            ›
          </button>
        </div>
        <p className="muted">
          {formatPeriod({ from: monday, to: addDays(monday, WEEK_DAYS - 1) })}
          {isCurrent && ' · идёт'}
        </p>
        {monday !== due && <p>{WEEK_HELD}</p>}
        {!isCurrent && (
          <button type="button" className="link-btn" onClick={() => show(today)}>
            К текущей неделе
          </button>
        )}
      </header>

      {food.status === 'failed' && <p className="error">Записи не прочитались: {food.error}</p>}
      {/* Набранное внутри держит неделю после полуночи (Р-94). */}
      {food.status === 'ready' && (
        <Card cards={held.inside}>
          <WeekBody key={monday} monday={monday} today={today} data={food.data} />
        </Card>
      )}
    </>
  )
}

function WeekBody({ monday, today, data }: { monday: DateStr; today: DateStr; data: Data }) {
  const [error, setError] = useState('')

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
  const summary = weekSummary(data.intake, dishes, data.categories, monday, today)
  const index = indexDays(data.intake, dishes)
  const skips = periodSkips(data.skips, data.intake, summary.period)
  const weekdays = weekdayDishes(data.intake, dishes, monday, today)
  // Норма калорий (Р-83): ни в одном дне недели не было — строк о ней нет.
  const judge = kcalJudge(data, dishes, today)
  const kcal = kcalSpan(judge, summary.period, today)

  return (
    <>
      {error && <p className="error">{error}</p>}
      <p className="lead">{loggedText(summary)}</p>
      <SkipsBlock skips={skips} />
      <NormsBlock monday={monday} today={today} data={data} index={index} kcal={kcal} save={save} />
      {summary.records > 0 && (
        <>
          <DaysBlock summary={summary} />
          <CompositionBlock summary={summary} />
          <MealsBlock summary={summary} />
        </>
      )}
      {/* Окно — восемь недель: пустая неделя блока не прячет. */}
      <WeekdaysBlock weekdays={weekdays} />
      {summary.records > 0 && (
        <KcalBlock
          summary={summary}
          days={kcal === null ? [] : summary.days.filter((day) => !day.future).map((day) => judge(day.date))}
        />
      )}
    </>
  )
}

/**
 * Приёмы, отмеченные «Не было» (Р-59): число и под ним — день, приём,
 * причина. Не пропуск — и ккал недели без поправок: съедено то, что записано.
 * Тап — день на «Сегодня». Отметок нет — строки нет.
 */
function SkipsBlock({ skips }: { skips: Skip[] }) {
  if (skips.length === 0) return null
  return (
    <div className="week-skips">
      <p>Приёмов не было: {skips.length}</p>
      <ul className="plain">
        {skips.map((skip) => (
          <li key={skip.id}>
            <a className="muted" href={dayHref(skip.date)}>
              {skipLineText(skip)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ─── Нормы ─────────────────────────────────────────────────────────────────

function NormsBlock({
  monday,
  today,
  data,
  index,
  kcal,
  save,
}: {
  monday: DateStr
  today: DateStr
  data: Data
  index: DayIndex
  /** Дни недели в норме калорий; нормы не было — null. */
  kcal: KcalSpan | null
  save: Save
}) {
  /** Открытая форма: норма на минуту открытия или новая. */
  const [editing, setEditing] = useState<Norm | 'new' | null>(null)
  const opened = editing === 'new' ? null : editing
  const norms = activeNorms(data.norms)
  // Норму удалили в другом окне, а её форма открыта, — форма остаётся на своём месте и спросит (Р-93).
  const rows = opened && !norms.some((norm) => norm.id === opened.id) ? activeNorms([...norms, opened]) : norms
  const names = new Map(data.categories.map((category) => [category.id, category.name]))
  const count = norms.length + (kcal === null ? 0 : 1)

  /** Форма на блок одна: другая норма закрывает открытую — сначала спросить (Р-91). */
  function edit(which: Norm | 'new') {
    if (editing === null) setEditing(which)
    else askToLeave(() => setEditing(which))
  }

  return (
    <Fold id="week:norms" title="Нормы" summary={`${count} ${plural(count, FORMS.norm)}`}>
      {rows.length === 0 && editing !== 'new' && (
        <p className="muted">
          {kcal === null ? 'Норм пока нет' : 'Норм по категориям пока нет'}. Норма — сколько дней в неделю бывает
          набор категорий: «сладкое — не больше четырёх дней», «овощи — не меньше пяти».
        </p>
      )}
      <ul className="plain">
        <KcalNormRow span={kcal} records={data.meals} />
        {rows.map((norm) =>
          opened?.id === norm.id ? (
            <li key={norm.id}>
              <NormEditor norm={opened} data={data} today={today} save={save} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <NormRow
              key={norm.id}
              norm={norm}
              monday={monday}
              today={today}
              index={index}
              names={names}
              first={norm === norms[0]}
              last={norm === norms[norms.length - 1]}
              onMove={(step) => void save(() => db.putMany('norms', moveNorm(data.norms, norm.id, step)))}
              onEdit={() => edit(norm)}
            />
          ),
        )}
      </ul>
      {editing === 'new' ? (
        <NormEditor data={data} today={today} save={save} onDone={() => setEditing(null)} />
      ) : (
        <button type="button" className="btn" onClick={() => edit('new')}>
          Новая норма
        </button>
      )}
    </Fold>
  )
}

function NormRow({
  norm,
  monday,
  today,
  index,
  names,
  first,
  last,
  onMove,
  onEdit,
}: {
  norm: Norm
  monday: DateStr
  today: DateStr
  index: DayIndex
  names: ReadonlyMap<string, string>
  first: boolean
  last: boolean
  /** Ручной порядок (Р-27): тот же — в «Нормах недели» на «Сегодня». */
  onMove: (step: -1 | 1) => void
  onEdit: () => void
}) {
  const check = checkWeek(norm, index, monday, today)
  const history = normHistory(norm, index, monday, today)
  const bars = history.weeks.slice(-NORM_BARS_WEEKS)
  const categories = norm.categoryIds.map((id) => names.get(id) ?? 'категория удалена').join(', ')

  return (
    <li className="norm">
      <div className="norm__head">
        <button type="button" className="plain-btn tblock__main" aria-label={`Поправить норму: ${norm.name}`} onClick={onEdit}>
          {norm.name}: {normCheckText(norm, check)}
        </button>
        <button type="button" className="icon-btn" aria-label={`${norm.name} — выше`} disabled={first} onClick={() => onMove(-1)}>
          ↑
        </button>
        <button type="button" className="icon-btn" aria-label={`${norm.name} — ниже`} disabled={last} onClick={() => onMove(1)}>
          ↓
        </button>
      </div>
      <p className="muted">
        {normRuleText(norm)} · {categories}
      </p>
      <div className="norm__history">
        <p className="muted">{normHistoryText(history)}</p>
        {bars.length > 0 && (
          <MiniBars
            values={bars.map((each) => each.days)}
            titles={bars.map((each) => `${formatPeriod(each.week)}: ${daysText(each.days)}`)}
          />
        )}
      </div>
    </li>
  )
}

/** Категории — по порядку: снятая и возвращённая галочка встаёт в конец списка, а норма та же. */
function sorted(input: NormInput): NormInput {
  return { ...input, categoryIds: [...input.categoryIds].sort() }
}

/** Поля нормы в ответе «пока форма была открыта, изменили и это: …» (Я-68 «FamilyCore»). */
const NORM_FIELDS: FieldNames<Norm> = {
  name: 'название',
  categoryIds: 'категории',
  minDays: '«не меньше»',
  maxDays: '«не больше»',
  since: '«с какого дня»',
}

/** «Не меньше» и «не больше» — из одной формы: иначе вышло бы «не меньше 5, не больше 3». */
const NORM_TOGETHER = [['minDays', 'maxDays']] as const

/**
 * Форма нормы (Р-24, Р-25): название, категории по группам, правила, день начала.
 * Правка пишет только изменённое — поверх нормы, какая лежит в базе сейчас (Р-93).
 */
function NormEditor({
  norm,
  data,
  today,
  save,
  onDone,
}: {
  /** Норма на минуту открытия; нет — форма новой. */
  norm?: Norm
  data: Data
  today: DateStr
  save: Save
  onDone: () => void
}) {
  // С чем форму открыли — запись и поля: не живая норма, иначе прежнее в полях сойдёт за правку.
  const [opened, setOpened] = useState(norm)
  const [start, setStart] = useState<NormInput>(() => normInput(norm))
  const [input, setInput] = useState(start)
  const dirty = differs(sorted(start), sorted(input))
  useUnsaved(dirty)
  const [problem, setProblem] = useState('')
  /** Норму тем временем изменили или удалили — что сказать человеку. */
  const [result, setResult] = useState<Edited<Norm> | null>(null)
  // Двойной тап по «Сохранить» не заводит вторую такую же норму (Я-49 «FamilyCore»).
  const { busy, once } = useOnce()
  // Категория в архиве видна, только если уже стоит в норме.
  const shown = sortCategories(data.categories).filter(
    (category) => !category.archived || input.categoryIds.includes(category.id),
  )
  const groups = groupsOf(shown)

  /** `revive` — человек ответил «вернуть»: норму удалили, пока форма была открыта. */
  async function submit(revive = false) {
    setResult(null)
    const read = readNorm(input, data.categories, today)
    if ('problem' in read) {
      setProblem(read.problem)
      return
    }
    setProblem('')
    if (!opened) {
      const record = createNorm(data.norms, read.changes, ulid(), nowIso())
      if (await save(() => db.put('norms', record))) onDone()
      return
    }
    // Та же сборка из нетронутых полей: порядок категорий и пробелы за правку не сойдут.
    const clean = readNorm(start, data.categories, today)
    await save(async () => {
      const saved = await db.putEdited('norms', opened, applyNorm(opened, read.changes, opened.updatedAt), {
        untouched: 'problem' in clean ? undefined : applyNorm(opened, clean.changes, opened.updatedAt),
        together: NORM_TOGETHER,
        revive,
      })
      if (saved.kind === 'saved') return onDone()
      if (saved.kind === 'over') {
        // Записано, а форма остаётся с ответом: открытое теперь — с этой правкой.
        setOpened(saved.opened)
        setStart(input)
      }
      setResult(saved)
    })
  }

  async function remove(norm: Norm) {
    if (!window.confirm(`Удалить норму «${norm.name}»? Записи еды останутся.`)) return
    if (await save(() => db.remove('norms', norm.id))) onDone()
  }

  function toggle(id: string, on: boolean) {
    const rest = input.categoryIds.filter((each) => each !== id)
    setInput({ ...input, categoryIds: on ? [...rest, id] : rest })
  }

  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void once(() => submit())
      }}
    >
      <label className="field">
        <span>Название</span>
        <input
          name="norm-name"
          value={input.name}
          placeholder="Сладкое"
          onChange={(event) => setInput({ ...input, name: event.target.value })}
        />
      </label>
      <fieldset className="field norm__categories">
        <legend>Категории — день с записью любой из них в счёте</legend>
        {activeCategories(data.categories).length === 0 && (
          <p className="muted">Категорий нет — заведите их: «Блюда» → «Категории».</p>
        )}
        {groups.map((group) => (
          <div key={group.key}>
            {group.name !== null && <p className="norm__group">{group.name}</p>}
            {group.categories.map((category) => (
              <label key={category.id} className="check">
                <input
                  type="checkbox"
                  name="norm-category"
                  value={category.id}
                  checked={input.categoryIds.includes(category.id)}
                  onChange={(event) => toggle(category.id, event.target.checked)}
                />
                <span>{category.archived ? `${category.name} (в архиве)` : category.name}</span>
              </label>
            ))}
          </div>
        ))}
      </fieldset>
      <label className="field">
        <span>
          Не меньше дней в неделю — от {MIN_NORM_DAYS} до {WEEK_DAYS}, по желанию
        </span>
        <input
          name="norm-min"
          inputMode="numeric"
          value={input.minDays}
          onChange={(event) => setInput({ ...input, minDays: event.target.value })}
        />
      </label>
      <label className="field">
        <span>
          Не больше дней в неделю — от {MIN_LIMIT_DAYS} до {MAX_LIMIT_DAYS}, по желанию
        </span>
        <input
          name="norm-max"
          inputMode="numeric"
          value={input.maxDays}
          onChange={(event) => setInput({ ...input, maxDays: event.target.value })}
        />
      </label>
      <label className="field">
        <span>С какого дня судить — пусто: вся история</span>
        <input
          name="norm-since"
          type="date"
          max={today}
          value={input.since}
          onChange={(event) => setInput({ ...input, since: event.target.value })}
        />
      </label>
      {problem && <p className="error">{problem}</p>}
      <EditedNote
        result={result}
        names={NORM_FIELDS}
        onRevive={() => void once(() => submit(true))}
        // «Понятно» закрывает форму, если после ответа ничего не дописали.
        onClose={() => (result?.kind === 'over' && dirty ? setResult(null) : onDone())}
      />
      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="submit" className="btn btn--primary" disabled={busy}>
          Сохранить
        </button>
      </div>
      {/* Своей строкой, как у записи (Р-75): три кнопки в ряд на узкий телефон не входят. */}
      {norm && (
        <div className="cat__remove">
          <button type="button" className="btn btn--danger" onClick={() => void remove(norm)}>
            Удалить
          </button>
        </div>
      )}
    </form>
  )
}

/** Категории по группам в порядке первой категории; без группы — каждая сама. */
function groupsOf(categories: readonly Category[]): { key: string; name: string | null; categories: Category[] }[] {
  const groups: { key: string; name: string | null; categories: Category[] }[] = []
  for (const category of categories) {
    const name = category.group ?? null
    const group = name === null ? undefined : groups.find((each) => each.name === name)
    if (group) group.categories.push(category)
    else groups.push({ key: name ?? category.id, name, categories: [category] })
  }
  return groups
}

// ─── Итоги недели ──────────────────────────────────────────────────────────

/** Подпись дня: «пн 16». */
function dayLabel(date: DateStr, index: number): string {
  return `${WEEKDAYS_SHORT[index] ?? ''} ${Number(date.slice(8))}`
}

/** Порции по дням столбиками; тап — день на «Сегодня». Дни без записей подписаны. */
function DaysBlock({ summary }: { summary: WeekSummary }) {
  const items = summary.days.map((day, index) => ({
    value: day.records > 0 ? day.portions : null,
    label: dayLabel(day.date, index),
    title:
      day.records > 0
        ? `${formatDateLong(day.date)}: ${portions(day.portions)} в ${day.records} ${plural(day.records, ['записи', 'записях', 'записях'])}`
        : `${formatDateLong(day.date)}: ${day.future ? 'ещё не наступил' : 'записей нет'}`,
    href: day.future ? undefined : dayHref(day.date),
    muted: day.records === 0,
  }))

  return (
    <Fold id="week:days" title="По дням" summary={portions(summary.portions)}>
      <BarChart items={items} label="Порции по дням недели" tickText={formatNumber} peakText={formatNumber} />
    </Fold>
  )
}

/** Состав недели (Р-25): группы и категории — порции и в скольких днях. */
function CompositionBlock({ summary }: { summary: WeekSummary }) {
  return (
    <Fold id="week:composition" title="Состав" summary={`${summary.groups.length} ${plural(summary.groups.length, ['группа', 'группы', 'групп'])}`}>
      <table className="stats">
        <thead>
          <tr>
            <th />
            <th className="num">порций</th>
            <th className="num">дней</th>
          </tr>
        </thead>
        <tbody>
          {summary.groups.flatMap((group) => {
            const only = group.categories[0]
            const single = group.categories.length === 1 && only && (group.name === null || group.name === only.name)
            if (single) {
              return [
                <tr key={only.id}>
                  <td>{only.name}</td>
                  <td className="num">{formatNumber(only.portions)}</td>
                  <td className="num">{only.days}</td>
                </tr>,
              ]
            }
            return [
              <tr key={`group:${group.name}`} className="stats__group">
                <td>{group.name}</td>
                <td className="num">{formatNumber(group.portions)}</td>
                <td className="num">{group.days}</td>
              </tr>,
              ...group.categories.map((line) => (
                <tr key={line.id}>
                  <td className="stats__sub">{line.name}</td>
                  <td className="num muted">{formatNumber(line.portions)}</td>
                  <td className="num muted">{line.days}</td>
                </tr>
              )),
            ]
          })}
          {summary.looseRecords > 0 && (
            <tr>
              <td>Без категории</td>
              <td className="num">{formatNumber(summary.loose)}</td>
              <td className="num" />
            </tr>
          )}
        </tbody>
      </table>
      {summary.assumed > 0 && (
        <p className="muted">
          В граммах без веса порции — посчитано по одной порции: {summary.assumed} {plural(summary.assumed, FORMS.record)}.
        </p>
      )}
    </Fold>
  )
}

/** Приёмы по дням: сколько блюд в каждом приёме. Будущих дней нет. */
function MealsBlock({ summary }: { summary: WeekSummary }) {
  return (
    <Fold id="week:meals" title="Приёмы по дням" summary={loggedText(summary).toLowerCase()} folded>
      <table className="stats week-meals">
        <thead>
          <tr>
            <th />
            {MEALS.map((meal) => (
              <th key={meal} className="num">
                {MEAL_NAMES[meal]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {summary.days.map((day, index) =>
            day.future ? null : (
              <tr key={day.date}>
                <td>
                  <a href={dayHref(day.date)}>{dayLabel(day.date, index)}</a>
                </td>
                {MEALS.map((meal) => (
                  <td key={meal} className={day.meals[meal] > 0 ? 'num' : 'num muted'}>
                    {day.meals[meal] > 0 ? day.meals[meal] : '—'}
                  </td>
                ))}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </Fold>
  )
}

/**
 * По дням недели (Р-63): что свойственно каждому дню за несколько полных
 * недель, с основанием. Мало данных — так и сказано, строка не прячется.
 */
function WeekdaysBlock({ weekdays }: { weekdays: Weekdays }) {
  return (
    <Fold id="week:weekdays" title="По дням недели" summary={weekdayWindowText()} folded>
      <p className="muted">{formatPeriod(weekdays.window)}</p>
      <ul className="plain week-weekdays">
        {weekdays.lines.map((line) => (
          <li key={line.weekday}>
            <b>{WEEKDAYS_SHORT[line.weekday]}</b>: {weekdayLineText(line)}
          </li>
        ))}
      </ul>
    </Fold>
  )
}

/**
 * Калории в среднем за день учёта, с основанием (Р-01). Норма калорий на
 * неделе была — под средним дни строками (Р-83): число, исход, основание;
 * тап — день на «Сегодня». Без цвета (Р-23).
 */
function KcalBlock({ summary, days }: { summary: WeekSummary; days: JudgedDay[] }) {
  const text = weekKcalText(summary.kcal, summary.logged)
  if (!text) return null
  return (
    <Fold id="week:kcal" title="Калории" summary={`по ${summary.kcal.counted} из ${summary.kcal.total} ${plural(summary.kcal.total, ['записи', 'записей', 'записей'])}`} folded>
      <p>{text.charAt(0).toUpperCase() + text.slice(1)}</p>
      {days.length > 0 && (
        <ul className="plain week-kcal">
          {days.map((each, index) => {
            const basis = kcalBasisText(each.day.sum)
            return (
              <li key={each.date}>
                <a href={dayHref(each.date)}>
                  <span>
                    <span className="week-kcal__day">{WEEKDAYS_SHORT[index]}</span> {kcalDayText(each)}
                  </span>{' '}
                  {basis && <span className="muted">{basis}</span>}
                </a>
              </li>
            )
          })}
        </ul>
      )}
      <p className="muted">Калории справочные: считаются только у блюд, где калорийность известна.</p>
    </Fold>
  )
}
