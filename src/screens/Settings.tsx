import { useCallback, useEffect, useRef, useState } from 'react'
import { CHANGES } from '../changes.ts'
import { db } from '../app/core.ts'
import { days, nowIso, today } from '../shared/core/dates.ts'
import { SCHEMA_VERSION, SYNCED_STORES } from '../app/model.ts'
import type { Meal, RecordKind, SyncedStore } from '../app/model.ts'
import { MEAL_NAMES } from '../modules/food/labels.ts'
import { MAIN_MEALS, mainMealsText, readMainMeals, withMainMeal } from '../modules/food/skips.ts'
import { useSharedSettings } from '../modules/food/useFood.ts'
import { config } from '../app/config.ts'
import { importPrompt, KIND_ORDER, KINDS, markdownExport, planImport } from '../registry.ts'
import { reminders } from '../notify.ts'
import { SILENT_AFTER } from '../shared/notify.ts'
import { backupNote, backupSummary } from '../shared/ui/backup.ts'
import { DemoSettings } from '../shared/ui/Demo.tsx'
import { canShareFiles, deliver, type Via } from '../shared/ui/deliver.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { InstallNote } from '../shared/ui/Install.tsx'
import { NearbySetting } from '../shared/ui/Nearby.tsx'
import { ReminderSettings } from '../shared/ui/ReminderSettings.tsx'
import { ReportBug } from '../shared/ui/Report.tsx'
import { SyncSettings } from '../shared/ui/SyncSettings.tsx'
import { useSyncStatus } from '../shared/ui/useSync.ts'
import { isEmptyBase } from '../shared/screens/firstRun.ts'
import { ImportRecords } from '../shared/screens/ImportRecords.tsx'
import { RecentlyDeleted } from '../shared/screens/RecentlyDeleted.tsx'
import { deletedRows } from '../deleted.ts'
import { KcalNormSettings } from './KcalNorm.tsx'
import { exportSpan, monthChoices, monthTitle, yearChoices } from './period.ts'
import { useRecordDates } from './useRecordDates.ts'
import { ChangeList } from '../shared/screens/WhatsNew.tsx'

const LABELS: Record<SyncedStore, string> = {
  categories: 'Категории',
  dishes: 'Блюда',
  templates: 'Шаблоны приёмов',
  norms: 'Нормы недели',
  intake: 'Записи еды',
  meals: 'Основные приёмы и норма калорий',
  skips: 'Отметки «Не было»',
}

type Row = { store: SyncedStore; live: number; total: number }

type State =
  | { status: 'loading' }
  | { status: 'ready'; rows: Row[] }
  | { status: 'failed'; message: string }

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/**
 * Настройки разделами, как в «Дневниках». Разделы свёрнуты, пока их
 * не открыли: в настройки заходят за чем-то одним, и экран читается как
 * оглавление. Итог у заголовка говорит, стоит ли разворачивать, — отсутствие
 * копии видно и у свёрнутого.
 *
 * Разделы: «Синхронизация» — первой, «Экспорт и импорт» — копия файлом
 * импорт записей и markdown за период (Р-34), «Основные приёмы» (Р-59),
 * «Норма калорий» (Р-78), «Напоминания» (Р-30, Р-77), «Рядом» (Р-87), «Недавно
 * удалённое» (Я-54 «FamilyCore»), «Демо-данные» (Я-44 «FamilyCore») и «О приложении».
 * В демо «Синхронизации» нет — её прячет ядро; «Рядом» — тоже нет.
 */
export function Settings() {
  const [state, setState] = useState<State>({ status: 'loading' })

  const load = useCallback(async () => {
    try {
      await db.ready()
      const rows: Row[] = []
      for (const store of SYNCED_STORES) {
        rows.push({
          store,
          live: await db.count(store),
          total: await db.count(store, { includeDeleted: true }),
        })
      }
      setState({ status: 'ready', rows })
    } catch (error) {
      setState({ status: 'failed', message: describe(error) })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <>
      <header className="screen-head">
        <h1>Настройки</h1>
      </header>

      <SyncSettings onChanged={load} />

      <DataTransfer onChanged={load} />

      <MainMealsSettings />

      <KcalNormSettings />

      <ReminderSettings reminders={reminders} about={REMINDER_ABOUT} />

      {/* В демо соседей не видно и им ничего не говорится — выключать нечего. */}
      {!db.demo && (
        <Fold id="settings:nearby" title="Рядом" folded>
          <NearbySetting />
          <p className="muted">
            Галочка — только для этого устройства. Соседи видят от «Трапезы» один повод — «приёмы без записи»: сколько
            и за какой день, без блюд и калорий.
          </p>
        </Fold>
      )}

      <RecentlyDeleted rows={deletedRows} />

      <DemoSettings />

      <About state={state} />
    </>
  )
}

// ─── Основные приёмы (Р-59) ────────────────────────────────────────────────

/**
 * Какие приёмы у человека обычно бывают — галочками, хотя бы один. Не
 * настройка устройства, а синхронизируемая запись: её видят второе
 * устройство и срез для «Тотального Учёта».
 */
function MainMealsSettings() {
  // null — запись ещё читается: галочки не мигают умолчанием.
  const { records, error: failed } = useSharedSettings()
  const [error, setError] = useState('')

  const mains = records === null ? null : readMainMeals(records)

  async function toggle(meal: Meal, on: boolean) {
    if (records === null) return
    const next = withMainMeal(records, meal, on, nowIso())
    if (next === null) return
    setError('')
    try {
      await db.put('meals', next)
    } catch (failure) {
      setError(describe(failure))
    }
  }

  return (
    <Fold id="settings:meals" title="Основные приёмы" summary={mains ? mainMealsText(mains) : undefined} folded>
      {mains && (
        <>
          <p className="muted">
            Какие приёмы у вас обычно бывают. Снятый не спрашивается в «Как обычно?», не напоминается и не
            считается пропуском — ни здесь, ни в «Тотальном Учёте»; записать в него еду можно как раньше.
            Хотя бы один остаётся. Общая для всех устройств.
          </p>
          {MAIN_MEALS.map((meal) => {
            const on = mains.includes(meal)
            return (
              <label key={meal} className="check">
                <input
                  type="checkbox"
                  name="main-meal"
                  value={meal}
                  checked={on}
                  // Последний не снимается: хоть один приём спрашивается.
                  disabled={on && mains.length === 1}
                  onChange={(event) => void toggle(meal, event.target.checked)}
                />
                <span>{MEAL_NAMES[meal]}</span>
              </label>
            )
          })}
        </>
      )}
      {(error || failed) && <p className="error">{error || failed}</p>}
    </Fold>
  )
}

// ─── Напоминания (Р-30, Р-77) — раздел ядра; о чём напоминает — своё ───────

const REMINDER_ABOUT =
  'Напомнит, если сегодня ничего не записано или вчера не записан основной приём — завтрак, обед ' +
  'или ужин, кроме снятых в «Основных приёмах». Приём, отмеченный «Не было», пропуском не считается. ' +
  `Нет ни записи, ни отметки — зовёт ${days(SILENT_AFTER)} подряд и замолкает, пока не появится запись.`

/**
 * Версия, сборка и что лежит в базе. Сюда смотрят, когда что-то не так,
 * и когда проверяют, доехало ли обновление.
 */
function About({ state }: { state: State }) {
  const [persistent, setPersistent] = useState<boolean | null | undefined>(undefined)

  useEffect(() => {
    void db.persisted().then(setPersistent)
  }, [])

  // Дата сборки — в итоге у заголовка: по ней проверяют, доехало ли
  // обновление, и разворачивать ради этого раздел незачем.
  const built = new Date(__BUILD_TIME__)
  const short = built.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })

  return (
    <Fold id="settings:about" title="О приложении" summary={`сборка ${short}`} folded>
      <dl className="facts">
        <dt>Версия схемы</dt>
        <dd>{SCHEMA_VERSION}</dd>
        <dt>Сборка</dt>
        <dd>{built.toLocaleString('ru-RU')}</dd>
        {persistent !== undefined && (
          <>
            {/* Не копия: данные те же и там же. Вопрос один — вправе ли
                браузер стереть их сам, никого не спросив. */}
            <dt>Очистка браузером</dt>
            <dd>
              {persistent === true
                ? 'не грозит — стереть данные можно только самому'
                : persistent === false
                  ? 'возможна при нехватке места'
                  : 'браузер не сообщает'}
            </dd>
          </>
        )}
      </dl>

      {/* Сюда за установкой возвращаются, когда приветствие закрыто. */}
      <h3 className="unit__name">Установка</h3>
      <InstallNote
        empty={
          state.status !== 'ready' ||
          isEmptyBase(Object.fromEntries(state.rows.map((row) => [row.store, row.live])), config.stores)
        }
      />

      {/* Весь список изменений (Р-65 «Делу Время»): блок на главном экране закрыли, а спросить
          «что тогда поменялось» можно и потом. */}
      <Fold id="settings:about:changes" title="Что нового" sub folded>
        <ChangeList changes={CHANGES} />
      </Fold>

      {/* Отзыв доходит до кода, а не теряется в переписке (Р-66 «Делу Время»). */}
      <Fold id="settings:about:report" title="Сообщить об ошибке" sub folded>
        <ReportBug />
      </Fold>

      {state.status === 'loading' && <p className="muted">Открываю базу…</p>}

      {state.status === 'failed' && <p className="error">База не открылась: {state.message}</p>}

      {state.status === 'ready' && (
        <table className="stats">
          <tbody>
            {state.rows.map((row) => (
              <tr key={row.store}>
                <td>{LABELS[row.store]}</td>
                <td className="num">{row.live}</td>
                <td className="num muted">
                  {row.total > row.live ? `+${row.total - row.live} удал.` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Fold>
  )
}

/**
 * Ручной перенос файлом. Запасной путь на случай отвалившейся синхронизации,
 * единственный — у того, кто её не заводил, и способ забрать всё с собой
 * при отказе от приложения.
 */
function DataTransfer({ onChanged }: { onChanged: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const sync = useSyncStatus()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [lastSaved, setLastSaved] = useState<string | null | undefined>(undefined)
  const [sharable] = useState(canShareFiles)
  /** Что выгружать в markdown: разделы — все, период — всё время (Р-34; их Р-79). */
  const [kinds, setKinds] = useState<RecordKind[]>([...KIND_ORDER])
  const [span, setSpan] = useState('')
  const months = monthChoices(useRecordDates(), today())

  // Дата последней выгрузки лежит в настройках: они не синхронизируются,
  // и это правильно — «когда я забирал копию» у каждого устройства своё.
  useEffect(() => {
    void db.settings.get<string>(LAST_EXPORT).then((value) => setLastSaved(value ?? null))
  }, [])

  async function save(via: Via) {
    setBusy(true)
    setNote('')
    setError('')
    try {
      const snapshot = await db.exportAll()
      const sent = await deliver(via, `trapeza-${today()}.json`, JSON.stringify(snapshot, null, 2), 'application/json')
      if (!sent) return
      // Браузер не сообщает, дошёл ли файл до диска: диалог мог быть отменён.
      // Отметка означает «выгрузку запускали», а не «копия точно есть».
      const at = new Date().toISOString()
      await db.settings.set(LAST_EXPORT, at)
      setLastSaved(at)
      setNote(via === 'share' ? 'Копия отправлена' : 'Файл сохранён')
    } catch (failure) {
      setError(describe(failure))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Markdown — для чтения глазами и на случай отказа от приложения (их Р-63):
   * записи остаются текстом, который открывается где угодно. Отметку
   * о выгрузке не ставит — из markdown не восстановиться.
   */
  async function saveMarkdown(via: Via) {
    setBusy(true)
    setNote('')
    setError('')
    try {
      const snapshot = await db.exportAll()
      const text = markdownExport(snapshot.data, today(), { kinds, span: exportSpan(span) })
      if (!(await deliver(via, `trapeza-${today()}.md`, text, 'text/markdown'))) return
      setNote(
        `Markdown ${via === 'share' ? 'отправлен' : 'сохранён'}. Он для чтения: обратно в приложение загружается только копия.`,
      )
    } catch (failure) {
      setError(describe(failure))
    } finally {
      setBusy(false)
    }
  }

  async function open(file: File) {
    setBusy(true)
    setNote('')
    setError('')
    try {
      const snapshot = db.parseSnapshot(await file.text())
      const applied = await db.importAll(snapshot)
      await onChanged()
      setNote(
        applied === 0
          ? 'Ничего не изменилось: в файле нет записей новее здешних'
          : `Загружено записей: ${applied}`,
      )
    } catch (failure) {
      setError(describe(failure))
    } finally {
      setBusy(false)
      // Одинаковый файл должен открываться повторно — без сброса
      // второй выбор того же файла не даёт события.
      if (input.current) input.current.value = ''
    }
  }

  const summary = lastSaved === undefined ? undefined : backupSummary(lastSaved, sync, today())

  return (
    <Fold
      id="settings:transfer"
      title="Экспорт и импорт"
      summary={
        summary && (summary.tone === 'error' ? <span className="error">{summary.text}</span> : summary.text)
      }
      folded
    >
      <Fold id="settings:transfer:copy" title="Копия всех данных" sub>
        <div className="row row--wrap">
          <button type="button" className="btn" onClick={() => void save('file')} disabled={busy}>
            Сохранить в файл
          </button>
          {/* На телефоне файл уходит сразу в мессенджер или на диск, а не
              ищется потом в «Загрузках». Не умеет браузер — кнопки нет. */}
          {sharable && (
            <button type="button" className="btn" onClick={() => void save('share')} disabled={busy}>
              Поделиться
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => input.current?.click()}
            disabled={busy}
          >
            Восстановить из копии
          </button>
        </div>

        <LastExport at={lastSaved} />

        <p className="muted">
          Восстановление не стирает то, что уже есть: записи сливаются по времени правки,
          побеждает более поздняя.
        </p>
      </Fold>

      {/* Читать без приложения (их Р-63): в одну сторону, не копия. */}
      <Fold id="settings:transfer:markdown" title="Markdown для чтения" sub folded>
        <p className="muted">
          Записи еды одним файлом: месяцы, дни и приёмы с блюдами, порциями, временем, оценкой, местом и
          заметками. Период — ниже, по умолчанию всё время. Открывается где угодно; обратно в приложение не загружается — для
          этого копия.
        </p>
        {/* Разделы на выбор — только когда видов записей больше одного (Р-34). */}
        {KIND_ORDER.length > 1 && (
          <div className="chips" role="group" aria-label="Разделы markdown">
            {KIND_ORDER.map((kind) => (
              <button
                key={kind}
                type="button"
                className={kinds.includes(kind) ? 'chip chip--on' : 'chip'}
                aria-pressed={kinds.includes(kind)}
                onClick={() => setKinds(kinds.includes(kind) ? kinds.filter((each) => each !== kind) : [...kinds, kind])}
              >
                {KINDS[kind].label}
              </button>
            ))}
          </div>
        )}
        <label className="field">
          <span>Период</span>
          <select name="md-period" value={span} onChange={(event) => setSpan(event.target.value)}>
            <option value="">За всё время</option>
            {yearChoices(months).map((year) => (
              <option key={`y:${year}`} value={`y:${year}`}>
                {year} год
              </option>
            ))}
            {months.map((month) => (
              <option key={`m:${month}`} value={`m:${month}`}>
                {monthTitle(month)}
              </option>
            ))}
          </select>
        </label>
        <div className="row row--wrap">
          <button
            type="button"
            className="btn"
            onClick={() => void saveMarkdown('file')}
            disabled={busy || kinds.length === 0}
          >
            Сохранить markdown
          </button>
          {sharable && (
            <button
              type="button"
              className="btn"
              onClick={() => void saveMarkdown('share')}
              disabled={busy || kinds.length === 0}
            >
              Поделиться markdown
            </button>
          )}
        </div>
      </Fold>

      <Fold id="settings:transfer:import" title="Импорт записей" sub folded>
        <ImportRecords
          planImport={planImport}
          importPrompt={importPrompt}
          intro={
            <>
              <p className="muted">Блюда, категории и записи еды из таблиц, заметок и других сервисов.</p>
              {/* Р-21: у записей id случайные, и одна история на двух устройствах до обмена раздвоится. */}
              <p className="muted">
                Записи еды загружай на одном устройстве — остальные получат их синхронизацией. Блюда и
                категории можно на любом: одноимённые сольются.
              </p>
            </>
          }
          onChanged={onChanged}
        />
      </Fold>

      {/* .txt — копия, отправленная через «Поделиться» (см. deliver). */}
      <input
        ref={input}
        type="file"
        accept="application/json,.json,text/plain,.txt"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void open(file)
        }}
      />

      {note && <p className="muted">{note}</p>}
      {error && <p className="error">{error}</p>}
    </Fold>
  )
}

const LAST_EXPORT = 'lastExportAt'

/**
 * Где лежит копия данных и стоит ли об этом беспокоиться.
 *
 * Само правило — в `ui/backup.ts`: оно неочевидное и зависит от того,
 * проходила ли синхронизация хоть раз, а такое должно проверяться
 * тестами, а не глазами.
 */
function LastExport({ at }: { at: string | null | undefined }) {
  const sync = useSyncStatus()

  // undefined — настройки ещё читаются. Мигать тревогой на полсекунды
  // при каждом открытии экрана незачем.
  if (at === undefined) return null

  const note = backupNote(at, sync, today())
  return <p className={note.tone}>{note.text}</p>
}
