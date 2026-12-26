import { useEffect, useRef, useState } from 'react'
import { db } from '../app/core.ts'
import type { StoreRecord } from '../app/model.ts'
import {
  chosenParts,
  FILL_PARTS,
  fillBatch,
  fillGaps,
  fillGapsText,
  fillRequest,
  type FillPart,
} from '../modules/food/fill.ts'
import { FORMS } from '../modules/food/labels.ts'
import type { Food } from '../modules/food/useFood.ts'
import { fillPrompt, planFill } from '../registry.ts'
import { plural, today } from '../shared/core/dates.ts'
import { countsText, planTotal, type ImportPlan } from '../shared/core/importing.ts'
import { ImportRecords, ImportSummary } from '../shared/screens/ImportRecords.tsx'
import { copyText } from '../shared/ui/deliver.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { differs } from '../shared/ui/leave.ts'
import { useFold } from '../shared/ui/useFold.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'

const FOLD_ID = 'dishes:fill'

/**
 * «Заполнить с ИИ» на вкладке «Блюда» (Р-79): список блюд, которым чего-то
 * не хватает, — в буфер, ответ ИИ — в поле, дальше обычная сводка импорта.
 * Текст носит человек: само приложение ИИ не зовёт. Кого спросить и какими
 * словами — `modules/food/fill.ts`; хватает всем и всего — блока нет.
 *
 * `start` — пришли по ссылке за этой частью (Р-90): блок развёрнут, на виду,
 * и выбрана она одна; уже заполнена у всех — первое, чего не хватает.
 */
export function FillDishes({ data, start }: { data: Food['data']; start: FillPart | null }) {
  /** Что дописать; null — человек ещё не выбирал. */
  const [picked, setPicked] = useState<FillPart[] | null>(() => start && [start])
  // Пришли по ссылке, а блок ещё не раскрылся. Дольше держать нельзя: `reveal` не дал бы его свернуть.
  // Не хватать нечему — раскрывать нечего, и позже, с новым блюдом, блок сам не выскочит.
  const [arriving, setArriving] = useState(() => start !== null && fillGaps(data).length > 0)
  const { folded, known } = useFold(FOLD_ID, true)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!arriving || !known || folded) return
    // Ссылка стояла внизу длинного экрана: сначала — к началу, а не помещается блок с заголовком — к нему.
    window.scrollTo(0, 0)
    box.current?.closest('section')?.scrollIntoView({ block: 'nearest' })
    setArriving(false)
  }, [arriving, known, folded])
  const [copied, setCopied] = useState('')
  const [text, setText] = useState('')
  /** Текст, терять в котором нечего: сводка оказалась пустой или от неё отказались (Р-91). */
  const [spent, setSpent] = useState('')
  // Номер разбора — ключ сводки: тот же текст разбирается заново по свежей базе.
  const [source, setSource] = useState<{ text: string; round: number } | null>(null)
  const [note, setNote] = useState('')

  // Блюдо изменилось после «Разобрать» — новый разбор (Р-86): сводка пишет блюда целиком, и старая стёрла
  // бы правку. Слушается сама база, а не `data`: та перечитывается позже, и «Загрузить» успели бы нажать.
  // Свою же загрузку это не портит: она доводит начатое, а `applied` убирает и пересобранную сводку того же
  // ответа. Свои категории не в счёт: здесь их пишет только загрузка, и писать ей ещё блюда.
  useEffect(
    () =>
      db.onChange(({ store, origin }) => {
        if (store !== 'dishes' && (store !== 'categories' || origin === 'local')) return
        setSource((was) => was && { ...was, round: was.round + 1 })
      }),
    [],
  )

  const gaps = fillGaps(data)
  // Блока нет — и поля не видно: спрашивать не о чем.
  useUnsaved(gaps.length > 0 && differs('', text) && differs(spent, text))
  // Блок ушёл с последним дописанным блюдом, а что вышло — сказать надо.
  if (gaps.length === 0) return note ? <p className="muted">{note}</p> : null

  const parts = chosenParts(picked, gaps)
  const { dishes, rest } = fillBatch(data, parts)
  const prompt = fillPrompt(fillRequest(dishes, parts, data.categories), today())

  function toggle(part: FillPart) {
    setCopied('')
    setPicked(parts.includes(part) ? parts.filter((each) => each !== part) : [...parts, part])
  }

  async function copy() {
    setNote('')
    setCopied(
      (await copyText(prompt))
        ? 'Скопировано — вставьте в беседу с ИИ, а его ответ — в поле ниже.'
        : 'Скопировать не вышло — откройте текст ниже и выделите его вручную.',
    )
  }

  /**
   * Пока писалось, могли разобрать другой ответ: его и его сводку не трогаем. Тот ли это ответ, видно
   * по тексту, а не по `round`: его сдвигает и сама загрузка.
   */
  function applied(plan: ImportPlan<StoreRecord>, of: string) {
    setNote(`Дописано: ${countsText(plan.changed ?? [])}.`)
    setSource((was) => (was?.text === of ? null : was))
    setText((was) => (was === of ? '' : was))
    setCopied('')
  }

  return (
    <Fold id={FOLD_ID} title="Заполнить с ИИ" summary={fillGapsText(gaps)} folded reveal={arriving}>
      <div className="import fill-block" ref={box}>
        <p className="muted">
          Приложение собирает список блюд и чего у каждого не хватает, вы вставляете его в беседу с ИИ, а ответ — сюда.
          Дописывается только пустое; калории, состав и рецепты — оценка.
        </p>
        <div className="chips fill-parts" role="group" aria-label="Что дописать">
          {FILL_PARTS.filter(({ part }) => gaps.some((gap) => gap.part === part)).map(({ part, label }) => (
            <button
              key={part}
              type="button"
              className={parts.includes(part) ? 'chip chip--on' : 'chip'}
              aria-pressed={parts.includes(part)}
              onClick={() => toggle(part)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="muted">
          {dishes.length === 0
            ? 'Отметьте, что дописать.'
            : `В списке ${dishes.length} ${plural(dishes.length, FORMS.dish)}${rest > 0 ? `, ещё ${rest} — следующим заходом` : ''}. Первыми — те, что ели чаще.`}
        </p>
        <div className="row row--wrap">
          <button type="button" className="btn" disabled={dishes.length === 0} onClick={() => void copy()}>
            Скопировать для ИИ
          </button>
        </div>
        {copied && <p className="muted">{copied}</p>}
        {dishes.length > 0 && (
          <Fold id="dishes:fill:prompt" title="Показать текст" sub folded>
            <pre className="prompt">{prompt}</pre>
          </Fold>
        )}

        {db.demo ? (
          // Своих слов нет: в демо экран ядра говорит, что импорта здесь нет, и больше ничего (Я-44 «FamilyCore»).
          <ImportRecords planImport={planFill} importPrompt={() => prompt} intro={null} onChanged={async () => {}} />
        ) : (
          <>
            <textarea
              className="import__text"
              name="fill-answer"
              rows={3}
              value={text}
              placeholder="Вставьте сюда ответ ИИ"
              aria-label="Ответ ИИ"
              onChange={(event) => setText(event.target.value)}
            />
            <div className="row row--wrap">
              <button
                type="button"
                className="btn"
                disabled={!text.trim()}
                onClick={() => {
                  setNote('')
                  setSpent('')
                  setSource((was) => ({ text, round: (was?.round ?? 0) + 1 }))
                }}
              >
                Разобрать
              </button>
            </div>
            {source && (
              <ImportSummary
                key={source.round}
                text={source.text}
                planImport={planFill}
                onApplied={(plan) => applied(plan, source.text)}
                // Сводка пересобирается и сама, когда меняются блюда: стала непустой — терять снова есть что.
                onPlan={(plan) => setSpent(planTotal(plan) === 0 && plan.issues.length === 0 ? source.text : '')}
                onCancel={() => {
                  setSpent(source.text)
                  setSource(null)
                }}
              />
            )}
          </>
        )}
        {note && <p className="muted">{note}</p>}
      </div>
    </Fold>
  )
}
