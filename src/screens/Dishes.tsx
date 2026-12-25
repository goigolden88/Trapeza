import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import { plural } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import type { Category, Dish, Template } from '../app/model.ts'
import {
  activeCategories,
  activeDishes,
  archivedCategories,
  archivedDishes,
  createCategory,
  createDish,
  dishesOf,
  dishGroups,
  dishMoveNote,
  intakeUsing,
  moveCategory,
  removeCategoryPlan,
  removeDishPlan,
  restoreCategory,
  sortCategories,
} from '../modules/food/catalog.ts'
import { FILL_PARAM, fillPartOf } from '../modules/food/fill.ts'
import {
  dishAsWritten,
  dishDraft,
  dishFacts,
  dishInput,
  draftOf,
  emptyIngredient,
  ingredientsSummary,
  nameProblemText,
  readDish,
  withDraft,
  type DishInput,
  type Draft,
  type IngredientInput,
} from '../modules/food/forms.ts'
import {
  AISLE_NAMES,
  aisleOf,
  AISLES,
  DEFAULT_AISLE,
  NOT_AT_HOME,
  UNIT_NAMES,
  unitOf,
  UNITS,
} from '../modules/food/ingredients.ts'
import { FORMS, MEAL_NAMES, MEALS } from '../modules/food/labels.ts'
import { cleanName, nameProblem, normName } from '../modules/food/names.ts'
import { dishRatingLong, dishRatings, dishRatingShort, type DishRating } from '../modules/food/rating.ts'
import { RECIPE_TEMPLATE, recipePrompt } from '../modules/food/recipe.ts'
import {
  checkTemplateName,
  kindOf,
  moveTemplate,
  NAME_PROBLEM_TEXT,
  renameTemplate,
  templatesOf,
  templateText,
  type TemplateKind,
} from '../modules/food/templates.ts'
import { useFood, writeDishEdit, writePlan, type Food } from '../modules/food/useFood.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { askToLeave, differs } from '../shared/ui/leave.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'
import { Cafe } from './Cafe.tsx'
import { FillDishes } from './FillDishes.tsx'
import { useForms, type Forms } from './useForms.ts'

type Data = Food['data']

/** Открытая карточка блюда: что набрано и в какой категории её видели — '' без категории. */
type Card = { draft: Draft<DishInput>; place: string }

const placeOfDish = (dish: Dish) => dish.categoryId ?? ''

/** Открытое блюдо ушло в другую категорию — её блок раскрывается, иначе карточка пропала бы с глаз. */
function hasArrived(cards: Forms<Card>, dishes: readonly Dish[]): boolean {
  return dishes.some((dish) => {
    const card = cards.get(dish.id)
    return card !== undefined && card.place !== placeOfDish(dish)
  })
}

/** Набрано ли в открытой карточке блюда то, чего в базе ещё нет (Р-91). */
function isTyped(cards: Forms<Card>, dish: Dish): boolean {
  const card = cards.get(dish.id)
  if (card === undefined) return false
  const saved = dishInput(dish)
  return differs(dishAsWritten(saved), dishAsWritten(withDraft(saved, card.draft)))
}

/** Сохранение с ошибкой на экране. true — прошло. */
type Save = (action: () => Promise<unknown>) => Promise<boolean>

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

function count(n: number, forms: [string, string, string]): string {
  return `${n} ${plural(n, forms)}`
}

/** Вкладка «Блюд» (Р-64): `?v=` в адресе; без параметра — блюда. */
type View = 'dishes' | 'templates' | 'categories' | 'cafe'

const VIEWS: readonly { view: View; label: string }[] = [
  { view: 'dishes', label: 'Блюда' },
  { view: 'templates', label: 'Шаблоны' },
  { view: 'categories', label: 'Категории' },
  { view: 'cafe', label: 'Кафе' },
]

function viewOf(param: string | null): View {
  return VIEWS.find((each) => each.view === param)?.view ?? 'dishes'
}

/** Переключатель «Блюда · Шаблоны · Категории · Кафе» — тем же видом, что «Неделя / Месяц» (Р-61, Р-64, Р-70). */
function ViewToggle({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  return (
    <div className="chips dish-views" role="group" aria-label="Блюда, шаблоны, категории или кафе">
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
 * Экран «Блюда»: справочник блюд и категорий (Р-02, Р-12).
 *
 * Четыре вкладки (Р-64, Р-70): «Блюда» — справочник читается как оглавление,
 * когда в нём одно — блюда; шаблоны и правка категорий нужны редко и стоят на
 * своих вкладках; «Кафе» — места, что в них брать и запись на месте (Р-84), `Cafe.tsx`. Вкладка —
 * `?v=` в адресе: «Назад» и обновление её держат.
 *
 * Блюда — по категориям, свёрнутыми блоками, категории — под заголовками
 * своих групп (Р-15). Заголовок группы не сворачивается: иначе до блюда два
 * тапа вместо одного. Поиск показывает найденное плоским списком и называет,
 * сколько найдено из скольких (Р-01).
 */
export function Dishes() {
  const food = useFood()
  const [params, setParams] = useSearchParams()
  const view = viewOf(params.get('v'))
  const [error, setError] = useState('')
  // `?q=` — поиск с порога: «Покупки» ведут к блюду без состава одним тапом (Р-67).
  const [query, setQuery] = useState(() => params.get('q') ?? '')
  const cards = useForms<Card>()
  const { data } = food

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

  const dishes = activeDishes(data.dishes)
  const known = new Set(sortCategories(data.categories).map((each) => each.id))
  const loose = dishes.filter((dish) => !dish.categoryId || !known.has(dish.categoryId))

  // О карточках говорит экран, а не форма (Р-91): набранное живёт в `cards`, а карточку прячут свёрнутая
  // категория и поиск. На других вкладках карточки не видно — и вопроса о ней там нет.
  useUnsaved(view === 'dishes' && dishes.some((dish) => isTyped(cards, dish)))

  // Новая запись в истории: «Назад» возвращает на прежнюю вкладку.
  const show = (next: View) => setParams(next === 'dishes' ? {} : { v: next })

  return (
    <>
      <header className="screen-head">
        <h1>Блюда</h1>
        <ViewToggle view={view} onChange={show} />
        {food.status === 'ready' && (
          <p className="muted">
            {count(dishes.length, FORMS.dish)} · {count(activeCategories(data.categories).length, FORMS.category)}
          </p>
        )}
      </header>

      {food.status === 'failed' && <p className="error">Блюда не прочитались: {food.error}</p>}
      {error && <p className="error">{error}</p>}

      {food.status === 'ready' && view === 'templates' && (
        <section className="block">
          <Templates data={data} save={save} />
        </section>
      )}

      {food.status === 'ready' && view === 'categories' && (
        <>
          <section className="block">
            <Categories data={data} save={save} />
          </section>
          <ArchivedCategories data={data} save={save} />
        </>
      )}

      {food.status === 'ready' && view === 'cafe' && <Cafe data={data} save={save} />}

      {food.status === 'ready' && view === 'dishes' && (
        <>
          {dishes.length > 0 && (
            <input
              className="search"
              type="search"
              name="dish-search"
              placeholder="Найти блюдо"
              aria-label="Найти блюдо"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}

          <NewDish data={data} save={save} />
          {/* `?fill=` — прямо к «Заполнить с ИИ»: из «Что приготовить» и «Покупок» (Р-90). */}
          <FillDishes data={data} start={fillPartOf(params.get(FILL_PARAM))} />

          {dishes.length === 0 ? (
            <section className="stub block">
              <p>Блюд пока нет. Заведите первое выше или загрузите список целиком:</p>
              <p className="muted">
                <Link to="/settings">«Настройки»</Link> → «Экспорт и импорт» → «Импорт записей» — там же промпт,
                чтобы ИИ собрал список из ваших заметок или таблицы.
              </p>
            </section>
          ) : normName(query) ? (
            <Found dishes={dishes} data={data} query={query} cards={cards} save={save} />
          ) : (
            <>
              {dishGroups(data.categories, dishes).map((group) => (
                <section key={group.name ?? ''} className="dish-group">
                  <h2 className="dish-group__title">{group.name ?? 'Без группы'}</h2>
                  {group.categories.map(({ category, dishes: own }) => (
                    <Fold
                      key={category.id}
                      id={`dishes:cat:${category.id}`}
                      title={category.archived ? `${category.name} (в архиве)` : category.name}
                      summary={own.length}
                      folded
                      reveal={hasArrived(cards, own)}
                    >
                      <DishList dishes={own} data={data} cards={cards} save={save} />
                    </Fold>
                  ))}
                </section>
              ))}
              {loose.length > 0 && (
                <Fold id="dishes:loose" title="Без категории" summary={loose.length} folded reveal={hasArrived(cards, loose)}>
                  <DishList dishes={loose} data={data} cards={cards} save={save} />
                </Fold>
              )}
            </>
          )}

          {/* Архив раскрывается только по запросу из адреса, а не на каждую букву поиска. */}
          <ArchivedDishes data={data} save={save} query={params.get('q') ?? ''} />
        </>
      )}
    </>
  )
}

/** Найденное поиском: без учёта регистра, «ё» и лишних пробелов — как у названий (Р-12). */
function Found({
  dishes,
  data,
  query,
  cards,
  save,
}: {
  dishes: Dish[]
  data: Data
  query: string
  cards: Forms<Card>
  save: Save
}) {
  const key = normName(query)
  const found = dishes.filter((dish) => normName(dish.name).includes(key))
  return (
    <section className="block">
      <p className="muted">
        Найдено {found.length} из {count(dishes.length, FORMS.dishOf)}
      </p>
      <DishList dishes={found} data={data} cards={cards} save={save} />
    </section>
  )
}

// ─── Блюда ─────────────────────────────────────────────────────────────────

function CategorySelect({
  value,
  categories,
  onChange,
}: {
  value: string
  categories: Category[]
  onChange: (value: string) => void
}) {
  return (
    <label className="field">
      <span>Категория</span>
      <select name="dish-category" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">без категории</option>
        {activeCategories(categories).map((category) => (
          <option key={category.id} value={category.id}>
            {category.name}
          </option>
        ))}
      </select>
    </label>
  )
}

function NewDish({ data, save }: { data: Data; save: Save }) {
  const [input, setInput] = useState<DishInput>(dishInput())
  const [problem, setProblem] = useState('')
  // Категория не в счёт: после «Добавить» она остаётся выбранной — для следующего блюда.
  useUnsaved(differs(dishAsWritten(dishInput()), dishAsWritten({ ...input, categoryId: '' })))

  async function submit() {
    const read = readDish(input, data.dishes, data.categories)
    if ('problem' in read) {
      setProblem(read.problem)
      return
    }
    setProblem('')
    const { name, ...fields } = read.changes
    const dish = createDish(data.dishes, name, ulid(), fields)
    if (await save(() => db.put('dishes', dish))) setInput({ ...dishInput(), categoryId: input.categoryId })
  }

  return (
    <Fold id="dishes:new" title="Новое блюдо" folded>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <DishFields input={input} categories={data.categories} onChange={setInput} where="new" />
        {problem && <p className="error">{problem}</p>}
        <div className="form__actions">
          <button type="submit" className="btn btn--primary" disabled={!input.name.trim()}>
            Добавить
          </button>
        </div>
      </form>
    </Fold>
  )
}

/**
 * Поля блюда. noValidate у формы: пределы проверяет `readDish` и называет
 * причину; браузер перехватил бы её своей подсказкой.
 */
function DishFields({
  input,
  categories,
  onChange,
  where,
}: {
  input: DishInput
  categories: Category[]
  onChange: (input: DishInput) => void
  /** Новое блюдо или правка: у их блоков «Рецепт» и «Состав» своя свёрнутость. */
  where: 'new' | 'edit'
}) {
  const number = (key: 'portionGrams' | 'kcal100' | 'kcalPortion', label: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        name={`dish-${key}`}
        inputMode="decimal"
        value={input[key]}
        onChange={(event) => onChange({ ...input, [key]: event.target.value })}
      />
    </label>
  )

  return (
    <>
      <label className="field">
        <span>Название</span>
        <input name="dish-name" value={input.name} onChange={(event) => onChange({ ...input, name: event.target.value })} />
      </label>
      <CategorySelect
        value={input.categoryId}
        categories={categories}
        onChange={(categoryId) => onChange({ ...input, categoryId })}
      />
      {number('portionGrams', 'Порция, г')}
      {number('kcal100', 'Ккал на 100 г')}
      {number('kcalPortion', 'Ккал на порцию — если граммы не подходят')}
      <RecipeField input={input} onChange={onChange} where={where} />
      <IngredientsField input={input} onChange={onChange} where={where} />
    </>
  )
}

/**
 * Состав на одну порцию (Р-66) — рядом с рецептом, как он: часть блюда,
 * своего экрана нет. Правкой руками чинят то, что угадал ИИ, и заполняют
 * новые блюда без него. Флажок «Не готовится дома» прячет строки, но не
 * стирает: снят — они на месте. Разбор и отказы — `readIngredientRows`.
 */
function IngredientsField({
  input,
  onChange,
  where,
}: {
  input: DishInput
  onChange: (input: DishInput) => void
  where: 'new' | 'edit'
}) {
  const rows = input.ingredients
  const setRows = (ingredients: IngredientInput[]) => onChange({ ...input, ingredients })
  const setRow = (index: number, patch: Partial<IngredientInput>) =>
    setRows(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)))

  return (
    <Fold id={`dishes:${where}:ingredients`} title="Состав — на одну порцию" summary={ingredientsSummary(input)} sub folded>
      <label className="check">
        <input
          type="checkbox"
          name="dish-not-at-home"
          checked={input.notAtHome}
          onChange={(event) => onChange({ ...input, notAtHome: event.target.checked })}
        />
        {NOT_AT_HOME}
      </label>
      {input.notAtHome ? (
        <p className="muted">{NOT_AT_HOME_NOTE}</p>
      ) : (
        <>
          <p className="muted">{INGREDIENTS_NOTE}</p>
          {rows.length > 0 && (
            <ol className="ingredient-rows">
              {rows.map((row, index) => (
                <li key={index} className="ingredient-row">
                  <div className="ingredient-row__head">
                    <span className="muted">Строка {index + 1}</span>
                    <button
                      type="button"
                      className="link-btn ingredient-row__remove"
                      aria-label={`Убрать строку ${index + 1}${row.product.trim() ? `: ${row.product.trim()}` : ''}`}
                      onClick={() => setRows(rows.filter((_, at) => at !== index))}
                    >
                      Убрать
                    </button>
                  </div>
                  <label className="field">
                    <span>Продукт</span>
                    <input
                      name="ingredient-product"
                      value={row.product}
                      onChange={(event) => setRow(index, { product: event.target.value })}
                    />
                  </label>
                  <div className="ingredient-row__line">
                    <label className="field">
                      <span>Сколько</span>
                      <input
                        name="ingredient-amount"
                        inputMode="decimal"
                        value={row.amount}
                        onChange={(event) => setRow(index, { amount: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>Единица</span>
                      <select
                        name="ingredient-unit"
                        value={row.unit}
                        onChange={(event) => setRow(index, { unit: unitOf(event.target.value) ?? '' })}
                      >
                        <option value="">—</option>
                        {UNITS.map((unit) => (
                          <option key={unit} value={unit}>
                            {UNIT_NAMES[unit]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Отдел</span>
                      <select
                        name="ingredient-aisle"
                        value={row.aisle}
                        title={AISLE_NAMES[row.aisle]}
                        onChange={(event) => setRow(index, { aisle: aisleOf(event.target.value) ?? DEFAULT_AISLE })}
                      >
                        {AISLES.map((aisle) => (
                          <option key={aisle} value={aisle}>
                            {AISLE_NAMES[aisle]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <div className="form__actions">
            <button type="button" className="btn" onClick={() => setRows([...rows, emptyIngredient()])}>
              + продукт
            </button>
          </div>
        </>
      )}
    </Fold>
  )
}

/** Подсказки блока «Состав» — словами, без чисел (CLAUDE.md, «Правила интерфейса»). */
const INGREDIENTS_NOTE =
  'Сколько продукта уходит на одну порцию. Без количества — «по вкусу». Из состава «Покупки» считают список.'
const NOT_AT_HOME_NOTE = 'Кафе, фастфуд, доставка: строки состава спрятаны, в «Покупки» блюдо не входит.'

/**
 * Рецепт — текст по заготовке (Р-39). Своего экрана у него нет: он часть
 * блюда и правится там же, где порция и калорийность (Р-36). Пустое поле
 * заполняется заготовкой по кнопке, рядом — промпт для ИИ; калорийность
 * из рецепта не считается, оценку из ответа переносят в поле выше руками.
 */
function RecipeField({
  input,
  onChange,
  where,
}: {
  input: DishInput
  onChange: (input: DishInput) => void
  where: 'new' | 'edit'
}) {
  const [copied, setCopied] = useState('')
  const prompt = recipePrompt(input.name)

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied('Промпт скопирован — вставь его в чат с ИИ; ответ вставь в поле выше.')
    } catch {
      setCopied('Скопировать не вышло — открой промпт ниже и выдели его вручную.')
    }
  }

  return (
    <Fold id={`dishes:${where}:recipe`} title="Рецепт" sub folded>
      <label className="field">
        <span>Как готовить — свободным текстом</span>
        <textarea
          name="dish-recipe"
          rows={10}
          value={input.recipe}
          onChange={(event) => onChange({ ...input, recipe: event.target.value })}
        />
      </label>
      <div className="form__actions">
        {!input.recipe.trim() && (
          <button type="button" className="btn" onClick={() => onChange({ ...input, recipe: RECIPE_TEMPLATE })}>
            Заготовка
          </button>
        )}
        <button type="button" className="btn" onClick={() => void copy()}>
          Скопировать промпт
        </button>
      </div>
      {copied && <p className="muted">{copied}</p>}
      <Fold id={`dishes:${where}:recipe:prompt`} title="Показать промпт" sub folded>
        <pre className="prompt">{prompt}</pre>
      </Fold>
    </Fold>
  )
}

function DishList({ dishes, data, cards, save }: { dishes: Dish[]; data: Data; cards: Forms<Card>; save: Save }) {
  const ids = dishes.map((dish) => dish.id)
  const ratings = dishRatings(data.intake, data.dishes)

  /** Другое блюдо закрывает открытое в этом же списке: набрано в нём — сначала спросить (Р-91). */
  function open(dish: Dish) {
    const show = () => cards.open(dish.id, { draft: {}, place: placeOfDish(dish) }, ids)
    if (dishes.some((each) => isTyped(cards, each))) askToLeave(show)
    else show()
  }

  return (
    <ul className="plain">
      {dishes.map((dish) => (
        <DishRow
          key={dish.id}
          dish={dish}
          data={data}
          rating={ratings.get(dish.id)}
          cards={cards}
          save={save}
          onOpen={() => open(dish)}
        />
      ))}
    </ul>
  )
}

function DishRow({
  dish,
  data,
  rating,
  cards,
  save,
  onOpen,
}: {
  dish: Dish
  data: Data
  /** средняя оценка блюда; нет оценок — нет (Р-65) */
  rating: DishRating | undefined
  cards: Forms<Card>
  save: Save
  onOpen: () => void
}) {
  const facts = dishFacts(dish)
  const card = cards.get(dish.id)
  const { id } = dish
  const place = placeOfDish(dish)
  const close = () => cards.close(id)
  // Тап по названию — не «Отмена»: задеть заголовок легко (Р-91).
  const tapName = () => {
    if (!card) onOpen()
    else if (isTyped(cards, dish)) askToLeave(close)
    else close()
  }

  // Карточка на виду — категория снова сворачивается тапом, как обычно.
  const arrived = card !== undefined && card.place !== place
  const { change } = cards
  useEffect(() => {
    if (arrived) change(id, (was) => ({ ...was, place }))
  }, [arrived, change, id, place])

  return (
    <li className="cat">
      <div className="cat__head">
        <button type="button" className="plain-btn cat__name" aria-expanded={card !== undefined} onClick={tapName}>
          {dish.name}
          {facts ? <span className="muted"> · {facts}</span> : <span className="muted"> · ккал не известны</span>}
          {/* Рецепт виден по списку, а не только внутри формы (Р-39). */}
          {dish.recipe && <span className="muted"> · рецепт</span>}
          {/* Состав — и пустой: «не готовится дома» тоже заполнено (Р-66). */}
          {dish.ingredients !== undefined && <span className="muted"> · состав</span>}
          {rating && <span className="muted"> · {dishRatingShort(rating)}</span>}
        </button>
      </div>
      {card && (
        <DishEditor
          dish={dish}
          draft={card.draft}
          onDraft={(draft) => change(id, (was) => ({ ...was, draft }))}
          data={data}
          rating={rating}
          save={save}
          onDone={close}
        />
      )}
    </li>
  )
}

/**
 * Карточка блюда. Нетронутые поля — из блюда, какое оно сейчас: ответ ИИ или
 * правка с другого устройства видны сразу и сохранением не стираются (Р-86).
 */
function DishEditor({
  dish,
  draft,
  onDraft,
  data,
  rating,
  save,
  onDone,
}: {
  dish: Dish
  draft: Draft<DishInput>
  onDraft: (draft: Draft<DishInput>) => void
  data: Data
  rating: DishRating | undefined
  save: Save
  onDone: () => void
}) {
  const [problem, setProblem] = useState('')
  const input = withDraft(dishInput(dish), draft)

  async function submit(archive: boolean) {
    let refused = ''
    const done = await save(async () => {
      refused = await writeDishEdit(dish.id, draft, archive)
    })
    setProblem(refused)
    if (done && !refused) onDone()
  }

  return (
    <div className="cat__body">
      {/* Число с основанием (Р-01): по скольким записям из всех записей блюда. */}
      {rating && <p className="muted">{dishRatingLong(rating)}</p>}
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit(false)
        }}
      >
        <DishFields
          input={input}
          categories={data.categories}
          onChange={(next) => onDraft(dishDraft(dish, next))}
          where="edit"
        />
        {problem && <p className="error">{problem}</p>}
        <div className="form__actions">
          {/* Набранное в архив уходит вместе с блюдом, а не пропадает (Р-86). */}
          <button type="button" className="btn" onClick={() => void submit(true)}>
            В архив
          </button>
          <button type="submit" className="btn btn--primary">
            Сохранить
          </button>
        </div>
      </form>
      <RemoveDish dish={dish} data={data} save={save} onDone={onDone} />
    </div>
  )
}

/**
 * Удаление блюда: без записей — после подтверждения, с записями или
 * в шаблонах — только переносом в другое блюдо (Р-12). Чего у того нет,
 * оно берёт у удаляемого (Р-73).
 */
function RemoveDish({ dish, data, save, onDone }: { dish: Dish; data: Data; save: Save; onDone: () => void }) {
  const [moving, setMoving] = useState<string | null>(null)
  const used = intakeUsing(data.intake, dish.id)
  const needsMove = removeDishPlan(data, dish.id, null) === null
  const targets = activeDishes(data.dishes).filter((each) => each.id !== dish.id)
  // Что станет с выбранным блюдом — до удаления: вернуть рецепт с экрана нельзя (Р-73).
  const note = moving ? dishMoveNote(data, dish.id, moving) : ''

  async function remove(moveTo: string | null) {
    if (needsMove && moveTo === null) {
      setMoving('')
      return
    }
    if (!needsMove && !window.confirm(`Удалить «${dish.name}»? Записей с ним нет.`)) return
    const plan = removeDishPlan(data, dish.id, moveTo)
    // Карточка закрывается: заведут такое же блюдо снова — id тот же, и набранное до удаления всплыло бы.
    if (plan && (await save(() => writePlan(plan)))) onDone()
  }

  return (
    <div className="cat__remove">
      <button type="button" className="btn btn--danger" onClick={() => void remove(null)}>
        Удалить
      </button>
      {moving !== null && (
        <div className="form">
          <p>
            С «{dish.name}» {count(used, FORMS.record)}
            {used === 0 ? ' и он стоит в шаблонах' : ''}. Удалить можно, только перенеся их в другое блюдо — так же
            сливаются два одинаковых.
          </p>
          <label className="field">
            <span>Куда перенести записи</span>
            <select name="dish-move-target" value={moving} onChange={(event) => setMoving(event.target.value)}>
              <option value="">— выберите блюдо —</option>
              {targets.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
          {note && <p>{note}</p>}
          <div className="form__actions">
            <button type="button" className="btn" onClick={() => setMoving(null)}>
              Отмена
            </button>
            <button type="button" className="btn btn--danger" disabled={!moving} onClick={() => void remove(moving)}>
              Перенести и удалить
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Категории ─────────────────────────────────────────────────────────────

// ─── Шаблоны ───────────────────────────────────────────────────────────────

/** Виды шаблонов в порядке блока: дня, затем по приёмам. */
const TEMPLATE_KINDS: readonly TemplateKind[] = ['day', ...MEALS]

/**
 * Шаблоны приёмов и дня (Р-28): состав, переименование, удаление, порядок
 * стрелками внутри вида. Заводятся и меняют состав на «Сегодня» — из
 * записанного, отдельной формы состава нет.
 */
function Templates({ data, save }: { data: Data; save: Save }) {
  const [open, setOpen] = useState<string | null>(null)
  const dishes = new Map(data.dishes.map((dish) => [dish.id, dish]))
  const groups = TEMPLATE_KINDS.map((kind) => ({ kind, list: templatesOf(data.templates, kind) })).filter(
    (group) => group.list.length > 0,
  )

  if (groups.length === 0) {
    return (
      <p className="muted">
        Шаблонов пока нет. Заводятся на «Сегодня» из записанного: «Сохранить как шаблон» — у приёма, «Сохранить день
        как шаблон» — под приёмами.
      </p>
    )
  }

  return (
    <>
      <p className="muted">
        Состав меняется на «Сегодня»: сохраните записанный приём или день под тем же названием — «Заменить состав».
      </p>
      {groups.map(({ kind, list }) => (
        <div key={kind}>
          <h3 className="pick__label">{kind === 'day' ? 'Шаблоны дня' : MEAL_NAMES[kind]}</h3>
          <ul className="plain">
            {list.map((template, index) => (
              <TemplateRow
                key={template.id}
                template={template}
                text={templateText(template, dishes)}
                data={data}
                save={save}
                first={index === 0}
                last={index === list.length - 1}
                open={open === template.id}
                onToggle={() => setOpen(open === template.id ? null : template.id)}
              />
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}

function TemplateRow({
  template,
  text,
  data,
  save,
  first,
  last,
  open,
  onToggle,
}: {
  template: Template
  text: string
  data: Data
  save: Save
  first: boolean
  last: boolean
  open: boolean
  onToggle: () => void
}) {
  // Только тронутое: строка живёт и закрытой, а название меняется и без неё — с другого телефона (Р-91).
  const [typed, setTyped] = useState<string | null>(null)
  const name = typed ?? template.name
  const [problem, setProblem] = useState('')
  useUnsaved(differs(template.name, name))

  function move(step: -1 | 1) {
    void save(() => db.putMany('templates', moveTemplate(data.templates, template.id, step)))
  }

  async function rename() {
    const check = checkTemplateName(data.templates, name, kindOf(template), template.id)
    if (!check.ok) {
      setProblem(NAME_PROBLEM_TEXT[check.problem])
      return
    }
    setProblem('')
    if (await save(() => db.put('templates', renameTemplate(template, name)))) setTyped(null)
  }

  function remove() {
    if (!window.confirm(`Удалить шаблон «${template.name}»? Записанное по нему остаётся.`)) return
    void save(() => db.remove('templates', template.id))
  }

  return (
    <li className="cat">
      <div className="cat__head">
        <button type="button" className="plain-btn cat__name" aria-expanded={open} onClick={onToggle}>
          {template.name}
          <span className="muted"> · {text}</span>
        </button>
        <button type="button" className="icon-btn" aria-label={`${template.name} — выше`} disabled={first} onClick={() => move(-1)}>
          ↑
        </button>
        <button type="button" className="icon-btn" aria-label={`${template.name} — ниже`} disabled={last} onClick={() => move(1)}>
          ↓
        </button>
      </div>

      {open && (
        <div className="cat__body">
          <form
            className="form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              void rename()
            }}
          >
            <label className="field">
              <span>Название</span>
              <input name="template-rename" value={name} onChange={(event) => setTyped(event.target.value)} />
            </label>
            {problem && <p className="error">{problem}</p>}
            <div className="form__actions">
              <button type="button" className="btn btn--danger" onClick={remove}>
                Удалить
              </button>
              <button type="submit" className="btn btn--primary">
                Сохранить
              </button>
            </div>
          </form>
        </div>
      )}
    </li>
  )
}

function Categories({ data, save }: { data: Data; save: Save }) {
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  const [problem, setProblem] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const list = activeCategories(data.categories)
  useUnsaved(differs({}, { name, group }))

  async function add() {
    const found = nameProblem(data.categories, name)
    if (found) {
      setProblem(nameProblemText(found, 'Категория'))
      return
    }
    setProblem('')
    const category = createCategory(data.categories, name, ulid(), group)
    if (await save(() => db.put('categories', category))) {
      setName('')
      setGroup('')
    }
  }

  return (
    <>
      <p className="muted">
        Порядок категорий — порядок в итогах дня и в выборе блюда в приёме. Группа собирает категории в сводках и на вкладке «Блюда»: «Супы
        обычные» и «Супы особые» — в «Супы».
      </p>
      <ul className="plain">
        {list.map((category, index) => (
          <CategoryRow
            key={category.id}
            category={category}
            data={data}
            save={save}
            first={index === 0}
            last={index === list.length - 1}
            open={open === category.id}
            onToggle={() => setOpen(open === category.id ? null : category.id)}
          />
        ))}
      </ul>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <label className="field">
          <span>Новая категория</span>
          <input name="category-name" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="field">
          <span>Группа — по желанию</span>
          <input name="category-group" value={group} onChange={(event) => setGroup(event.target.value)} />
        </label>
        {problem && <p className="error">{problem}</p>}
        <div className="form__actions">
          <button type="submit" className="btn" disabled={!name.trim()}>
            Добавить категорию
          </button>
        </div>
      </form>
    </>
  )
}

function CategoryRow({
  category,
  data,
  save,
  first,
  last,
  open,
  onToggle,
}: {
  category: Category
  data: Data
  save: Save
  first: boolean
  last: boolean
  open: boolean
  onToggle: () => void
}) {
  // Только тронутое — как у шаблона: записанное чистится и меняется без этой строки (Р-91).
  const saved = { name: category.name, group: category.group ?? '' }
  const [draft, setDraft] = useState<Draft<typeof saved>>({})
  const input = withDraft(saved, draft)
  const { name, group } = input
  const setInput = (next: typeof saved) => setDraft(draftOf(saved, next))
  const [problem, setProblem] = useState('')
  useUnsaved(differs(saved, input))
  const own = dishesOf(data.dishes, category.id).length

  function move(step: -1 | 1) {
    void save(() => db.putMany('categories', moveCategory(data.categories, category.id, step)))
  }

  async function submit() {
    const found = nameProblem(data.categories, name, category.id)
    if (found) {
      setProblem(nameProblemText(found, 'Категория'))
      return
    }
    setProblem('')
    const next: Category = { ...category, name: cleanName(name) }
    if (cleanName(group)) next.group = cleanName(group)
    else delete next.group
    if (await save(() => db.put('categories', next))) setDraft({})
  }

  return (
    <li className="cat">
      <div className="cat__head">
        <button type="button" className="plain-btn cat__name" aria-expanded={open} onClick={onToggle}>
          {category.name}
          <span className="muted">
            {category.group ? ` · ${category.group}` : ''} · {count(own, FORMS.dish)}
          </span>
        </button>
        <button type="button" className="icon-btn" aria-label={`${category.name} — выше`} disabled={first} onClick={() => move(-1)}>
          ↑
        </button>
        <button type="button" className="icon-btn" aria-label={`${category.name} — ниже`} disabled={last} onClick={() => move(1)}>
          ↓
        </button>
      </div>

      {open && (
        <div className="cat__body">
          <form
            className="form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <label className="field">
              <span>Название</span>
              <input name="category-rename" value={name} onChange={(event) => setInput({ ...input, name: event.target.value })} />
            </label>
            <label className="field">
              <span>Группа</span>
              <input name="category-regroup" value={group} onChange={(event) => setInput({ ...input, group: event.target.value })} />
            </label>
            {problem && <p className="error">{problem}</p>}
            <div className="form__actions">
              <button
                type="button"
                className="btn"
                onClick={() => void save(() => db.put('categories', { ...category, archived: true }))}
              >
                В архив
              </button>
              <button type="submit" className="btn btn--primary">
                Сохранить
              </button>
            </div>
          </form>
          <RemoveCategory category={category} data={data} save={save} />
        </div>
      )}
    </li>
  )
}

/** Удаление категории: пустую — после подтверждения, с блюдами или в нормах — только переносом (Р-12, Р-13). */
function RemoveCategory({ category, data, save }: { category: Category; data: Data; save: Save }) {
  const [moving, setMoving] = useState<string | null>(null)
  const own = dishesOf(data.dishes, category.id).length
  const needsMove = removeCategoryPlan(data, category.id, null) === null
  const targets = activeCategories(data.categories).filter((each) => each.id !== category.id)

  function remove(moveTo: string | null) {
    if (needsMove && moveTo === null) {
      setMoving('')
      return
    }
    if (!needsMove && !window.confirm(`Удалить категорию «${category.name}»? Блюд в ней нет.`)) return
    const plan = removeCategoryPlan(data, category.id, moveTo)
    if (plan) void save(() => writePlan(plan))
  }

  return (
    <div className="cat__remove">
      <button type="button" className="btn btn--danger" onClick={() => remove(null)}>
        Удалить
      </button>
      {moving !== null && (
        <div className="form">
          <p>
            В «{category.name}» {count(own, FORMS.dish)}
            {own === 0 ? ', и она стоит в нормах' : ''}. Удалить можно, только перенеся их в другую категорию — так же
            сливаются две одинаковые.
          </p>
          <label className="field">
            <span>Куда перенести блюда</span>
            <select name="category-move-target" value={moving} onChange={(event) => setMoving(event.target.value)}>
              <option value="">— выберите категорию —</option>
              {targets.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
          <div className="form__actions">
            <button type="button" className="btn" onClick={() => setMoving(null)}>
              Отмена
            </button>
            <button type="button" className="btn btn--danger" disabled={!moving} onClick={() => remove(moving)}>
              Перенести и удалить
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Архив ─────────────────────────────────────────────────────────────────

const ARCHIVE_NOTE = 'Архивное не предлагается при записи, но остаётся в истории и итогах.'

/** Архивные блюда — внизу вкладки «Блюда» (Р-64). */
function ArchivedDishes({ data, save, query }: { data: Data; save: Save; query: string }) {
  const dishes = archivedDishes(data.dishes)
  if (dishes.length === 0) return null
  // Поиск нашёл блюдо в архиве — архив раскрывается: блюдо без состава из
  // «Покупок» может быть и там (Р-67).
  const key = normName(query)
  const found = key !== '' && dishes.some((dish) => normName(dish.name).includes(key))

  return (
    <Fold id="dishes:archive" title="Архив" summary={dishes.length} folded reveal={found}>
      <p className="muted">{ARCHIVE_NOTE}</p>
      <ul className="plain">
        {dishes.map((dish) => (
          <li key={dish.id} className="cat__head">
            <span className="cat__name">{dish.name}</span>
            <button type="button" className="btn" onClick={() => void save(() => db.put('dishes', { ...dish, archived: false }))}>
              Вернуть
            </button>
          </li>
        ))}
      </ul>
    </Fold>
  )
}

/** Архивные категории — внизу вкладки «Категории» (Р-64). */
function ArchivedCategories({ data, save }: { data: Data; save: Save }) {
  const categories = archivedCategories(data.categories)
  if (categories.length === 0) return null

  return (
    <Fold id="dishes:archive:categories" title="Архив" summary={categories.length} folded>
      <p className="muted">{ARCHIVE_NOTE}</p>
      <ul className="plain">
        {categories.map((category) => (
          <li key={category.id} className="cat__head">
            <span className="cat__name">{category.name}</span>
            <button
              type="button"
              className="btn"
              onClick={() => void save(() => db.put('categories', restoreCategory(data.categories, category)))}
            >
              Вернуть
            </button>
          </li>
        ))}
      </ul>
    </Fold>
  )
}
