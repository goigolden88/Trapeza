import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Dish, Intake } from '../app/model.ts'
import { nowIso, today, type DateStr } from '../shared/core/dates.ts'
import { KCAL_FIELD_NAMES, kcalGap, readKcal, type KcalField } from '../modules/food/kcal.ts'
import { kcalJudge, kcalSpanRule, kcalSpanText, type KcalSpan } from '../modules/food/kcalDays.ts'
import {
  createKcalNorm,
  kcalBasisText,
  kcalInput,
  kcalNormOn,
  kcalNumberText,
  kcalProgress,
  kcalRulesText,
  kcalStateText,
  kcalUnknown,
  readKcalNorm,
  type KcalInput,
  type KcalRules,
} from '../modules/food/kcalNorm.ts'
import { useSharedSettings, type Food } from '../modules/food/useFood.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { differs } from '../shared/ui/leave.ts'
import { useOnce } from '../shared/ui/once.ts'
import { useToday } from '../shared/ui/useToday.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'

type Records = Food['data']['meals']

/**
 * Норма калорий на день (Р-78): блок «Калории» на «Сегодня», форма и раздел
 * «Настроек». Число ставит человек: приложение его не предлагает, советов
 * не даёт, а исход говорит словами и числом, без цвета (Р-23).
 */

/**
 * Блок «Калории» над приёмами — у дня, на который норма есть. Число — у
 * заголовка, видно и у свёрнутого; под ним — сколько осталось или исход,
 * полоска хода и основание (Р-01). Чего приложение не знает — названо, и число
 * вписывается тут же (Р-79).
 */
export function KcalBlock({
  day,
  today,
  rules,
  records,
  data,
  dishes,
}: {
  day: DateStr
  today: DateStr
  /** Норма, действующая в этот день. */
  rules: KcalRules
  /** Живые записи дня. */
  records: Intake[]
  data: Food['data']
  dishes: ReadonlyMap<string, Dish>
}) {
  // Тот же судья, что у «Недели», среза и текста для ИИ (Р-83).
  const judged = kcalJudge(data, dishes, today)(day).day
  const { sum, past } = judged
  const state = kcalStateText(rules, judged)
  const basis = kcalBasisText(sum)
  const unknown = kcalUnknown(records, dishes)

  return (
    <Fold id="today:kcal" title="Калории" summary={<b className="kcal__number">{kcalNumberText(rules, sum, past)}</b>}>
      <div className="kcal">
        {state && <p className="kcal__state">{state}</p>}
        {sum.counted > 0 && (
          // Ход словами уже сказан строкой выше: полоска — для глаз.
          <div className="kcal__bar" aria-hidden="true">
            <div className="kcal__fill" style={{ width: `${kcalProgress(rules, sum) * 100}%` }} />
          </div>
        )}
        {basis && <p className="kcal__basis muted">{basis}</p>}
        {(unknown.dishes.length > 0 || unknown.lost > 0) && (
          <div className="kcal__unknown">
            <span className="muted">Калории не известны:</span>
            {unknown.dishes.map((dish) => {
              const field = kcalGap(records, dish)
              // Поле в ключе: вписали на 100 г, а не хватает и порции — следующее поле пустое.
              return <KcalGap key={`${dish.id} ${field}`} dish={dish} field={field} />
            })}
            {unknown.lost > 0 && <span className="muted">удалённое блюдо</span>}
          </div>
        )}
        <KcalNormEditor records={data.meals} />
      </div>
    </Fold>
  )
}

/**
 * Блюдо без калорий: название ведёт на «Блюда», рядом — поле, чтобы вписать
 * число, не уходя (Р-79). Сохранилось — база перечитается, и строка уйдёт сама.
 */
function KcalGap({ dish, field }: { dish: Dish; field: KcalField }) {
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  useUnsaved(differs('', text))
  const { busy, once } = useOnce()
  const label = KCAL_FIELD_NAMES[field]

  async function submit() {
    const read = readKcal(text)
    if ('problem' in read) {
      setProblem(read.problem)
      return
    }
    setProblem('')
    try {
      // Блюдо — из базы, а не с экрана: правка с другого устройства могла прийти только что.
      const fresh = (await db.get('dishes', dish.id)) ?? dish
      await db.put('dishes', { ...fresh, [field]: read.kcal })
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'Неизвестная ошибка')
    }
  }

  return (
    <form
      className="kcal__gap"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void once(submit)
      }}
    >
      <Link className="kcal__dish" to={{ pathname: '/dishes', search: `?q=${encodeURIComponent(dish.name)}` }}>
        {dish.name}
      </Link>
      <div className="kcal__gap-line">
        <label className="field">
          <span>{label}</span>
          <input
            name="kcal-gap"
            inputMode="decimal"
            autoComplete="off"
            aria-label={`${dish.name}: ${label}`}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <button type="submit" className="btn" aria-label={`Сохранить калорийность: ${dish.name}`} disabled={busy}>
          Сохранить
        </button>
      </div>
      {problem && <p className="error">{problem}</p>}
    </form>
  )
}

/** Форма нормы по тапу: открыта — `form`, сохранена — `saved`. Кнопка — своя у каждого места. */
function useNormForm(records: Records) {
  const now = useToday()
  const [open, setOpen] = useState(false)
  /** Что записано: норма действует с сегодняшнего дня, и на прошлом дне иначе не видно ничего. */
  const [saved, setSaved] = useState('')
  const current = kcalNormOn(records, now)

  return {
    current,
    show: () => {
      setSaved('')
      setOpen(true)
    },
    saved: saved && <p className="kcal__saved muted">{saved}</p>,
    form: open && (
      <KcalNormForm
        current={current}
        onCancel={() => setOpen(false)}
        onDone={(rules) => {
          const text = kcalRulesText(rules)
          setSaved(text ? `С сегодняшнего дня — ${text}.` : 'С сегодняшнего дня нормы нет.')
          setOpen(false)
        }}
      />
    ),
  }
}

/**
 * Кнопка и форма нормы на своём месте: в блоке, в «Итоге дня» и в «Настройках».
 * `offer` — только предложить: норма уже есть — кнопки нет, она в блоке.
 */
export function KcalNormEditor({ records, offer = false }: { records: Records; offer?: boolean }) {
  const { current, show, saved, form } = useNormForm(records)
  if (form) return form

  return (
    <>
      {saved}
      {!(offer && current) && (
        <button type="button" className="link-btn meal__save" onClick={show}>
          {current ? 'Поменять норму калорий' : 'Поставить норму калорий'}
        </button>
      )}
    </>
  )
}

/** Первая строка «Норм» на «Неделе» (Р-83): сколько дней в норме и правило; тап — форма. */
export function KcalNormRow({ span, records }: { span: KcalSpan; records: Records }) {
  const { show, saved, form } = useNormForm(records)
  if (form) return <li>{form}</li>

  return (
    <li className="norm norm--kcal">
      <div className="norm__head">
        <button type="button" className="plain-btn tblock__main" aria-label="Поправить норму калорий" onClick={show}>
          Калории: {kcalSpanText(span)}
        </button>
      </div>
      <p className="muted">{kcalSpanRule(span)}</p>
      {saved}
    </li>
  )
}

/** Одно число или оба. «Снять» — у действующей: прошлые дни остаются при своей норме. */
function KcalNormForm({
  current,
  onDone,
  onCancel,
}: {
  current: KcalRules | null
  onDone: (rules: KcalRules) => void
  onCancel: () => void
}) {
  // С тем, с чем открылась: после записи форма закрывается (Р-91).
  const [start] = useState<KcalInput>(() => kcalInput(current))
  const [input, setInput] = useState(start)
  useUnsaved(differs(start, input))
  const [problem, setProblem] = useState('')
  const { busy, once } = useOnce()

  async function write(rules: KcalRules) {
    try {
      // День — в миг записи: форму могли открыть до полуночи.
      await db.put('meals', createKcalNorm(rules, today(), nowIso()))
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'Неизвестная ошибка')
      return
    }
    onDone(rules)
  }

  async function submit() {
    const read = readKcalNorm(input)
    if ('problem' in read) setProblem(read.problem)
    else await write(read.rules)
  }

  return (
    <form
      className="form kcal__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void once(submit)
      }}
    >
      <p className="muted">Одно число или оба, в ккал на день. Действует с сегодняшнего дня; прошлые дни — при своей норме.</p>
      <label className="field">
        <span>Не меньше, ккал</span>
        <input
          name="kcal-min"
          inputMode="numeric"
          autoComplete="off"
          value={input.min}
          onChange={(event) => setInput({ ...input, min: event.target.value })}
        />
      </label>
      <label className="field">
        <span>Не больше, ккал</span>
        <input
          name="kcal-max"
          inputMode="numeric"
          autoComplete="off"
          value={input.max}
          onChange={(event) => setInput({ ...input, max: event.target.value })}
        />
      </label>
      {problem && <p className="error">{problem}</p>}
      <div className="form__actions">
        <button type="button" className="btn" onClick={onCancel}>
          Отмена
        </button>
        <button type="submit" className="btn btn--primary" disabled={busy}>
          Сохранить
        </button>
      </div>
      {/* Своей строкой, как «Удалить» у записи: три кнопки в ряд на узкий телефон не входят. */}
      {current && (
        <div className="cat__remove">
          <button type="button" className="btn" disabled={busy} onClick={() => void once(() => write({}))}>
            Снять норму
          </button>
        </div>
      )}
    </form>
  )
}

/** Раздел «Настроек» рядом с «Основными приёмами». */
export function KcalNormSettings() {
  const { records, error } = useSharedSettings()
  const now = useToday()
  const rules = records === null ? null : kcalNormOn(records, now)

  return (
    <Fold
      id="settings:kcal"
      title="Норма калорий"
      summary={records === null ? undefined : rules ? kcalRulesText(rules) : 'не поставлена'}
      folded
    >
      {records && (
        <>
          <p className="muted">
            Сколько калорий в день — не меньше, не больше или и то и другое. Норма есть — на «Сегодня» над
            приёмами видно, сколько набрано и выполнена ли она. Число — ваше. Общая для всех устройств.
          </p>
          <KcalNormEditor records={records} />
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Fold>
  )
}
