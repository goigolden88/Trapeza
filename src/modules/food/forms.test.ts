import { describe, expect, it } from 'vitest'
import type { Aisle, Category, Dish, Ingredient, Intake } from '../../app/model.ts'
import { differs } from '../../shared/ui/leave.ts'
import {
  amountText,
  applyDish,
  dishAsWritten,
  dishDraft,
  dishFacts,
  dishInput,
  draftOf,
  editDish,
  editIntake,
  emptyIngredient,
  ingredientsSummary,
  intakeInput,
  readDish,
  readIngredientRows,
  readIntake,
  removeQuestion,
  stepPortions,
  withDraft,
  type DishInput,
  type Draft,
  type IngredientInput,
  type IntakeInput,
} from './forms.ts'
import { UNIT_LIST } from './ingredients.ts'
import { RECIPE_TEMPLATE } from './recipe.ts'

const at = '2026-09-16T10:00:00.000Z'
const soups: Category = { id: 'cat:супы', updatedAt: at, name: 'Супы', order: 0 }
const gone: Category = { id: 'cat:первое', updatedAt: at, name: 'Первое', order: 1, deleted: true }
const borsch: Dish = { id: 'dish:борщ', updatedAt: at, name: 'Борщ', categoryId: soups.id, portionGrams: 300, kcal100: 49.5 }
const kissel: Dish = { id: 'dish:кисель', updatedAt: at, name: 'Кисель', archived: true }

describe('форма блюда', () => {
  it('поля блюда строками, дробные — с запятой; нового — пустые', () => {
    expect(dishInput(borsch)).toEqual({
      name: 'Борщ',
      categoryId: 'cat:супы',
      portionGrams: '300',
      kcal100: '49,5',
      kcalPortion: '',
      recipe: '',
      ingredients: [],
      notAtHome: false,
    })
    expect(dishInput().name).toBe('')
  })

  it('разбор: запятая, пробелы, пустое поле снимает свойство', () => {
    const read = readDish(
      {
        name: '  Щи  ',
        categoryId: 'cat:супы',
        portionGrams: ' 350 ',
        kcal100: '32,5',
        kcalPortion: '',
        recipe: '',
        ingredients: [],
        notAtHome: false,
      },
      [borsch],
      [soups],
    )
    expect(read).toEqual({
      changes: {
        name: 'Щи',
        categoryId: 'cat:супы',
        portionGrams: 350,
        kcal100: 32.5,
        kcalPortion: undefined,
        recipe: undefined,
        ingredients: undefined,
      },
    })
  })

  it('название: пустое, занятое, в архиве; своё прежнее не мешает', () => {
    const input = { ...dishInput(), name: 'борщ' }
    expect(readDish({ ...input, name: ' ' }, [borsch], [])).toEqual({ problem: 'Нужно название' })
    expect(readDish(input, [borsch], [])).toEqual({ problem: 'Блюдо с таким названием уже есть' })
    expect(readDish({ ...input, name: 'Кисель' }, [kissel], [])).toMatchObject({
      problem: expect.stringContaining('в архиве'),
    })
    expect(readDish(input, [borsch], [], borsch.id)).toHaveProperty('changes')
  })

  it('кривые числа и удалённая категория — отказ с причиной', () => {
    const input = { ...dishInput(), name: 'Щи' }
    expect(readDish({ ...input, portionGrams: '0' }, [], [])).toEqual({ problem: 'Порция — число больше нуля' })
    expect(readDish({ ...input, kcal100: 'много' }, [], [])).toEqual({ problem: 'Ккал на 100 г — число не меньше нуля' })
    expect(readDish({ ...input, kcalPortion: '-1' }, [], [])).toEqual({
      problem: 'Ккал на порцию — число не меньше нуля',
    })
    expect(readDish({ ...input, categoryId: gone.id }, [], [gone])).toHaveProperty('problem')
  })

  it('правка снимает поля, а не оставляет undefined', () => {
    const next = applyDish(borsch, {
      name: 'Борщ красный',
      categoryId: undefined,
      portionGrams: 250,
      kcal100: undefined,
      kcalPortion: 60,
      recipe: undefined,
      ingredients: undefined,
    })
    expect(next).toEqual({ id: 'dish:борщ', updatedAt: at, name: 'Борщ красный', portionGrams: 250, kcalPortion: 60 })
    expect(Object.keys(next)).not.toContain('categoryId')
  })

  it('рецепт: написанное сохраняется, пустая заготовка — нет — Р-39', () => {
    const input = { ...dishInput(), name: 'Борщ' }
    const written = readDish({ ...input, recipe: `${RECIPE_TEMPLATE.replace('Порций:', 'Порций: 6')}` }, [], [])
    expect(written).toHaveProperty('changes.recipe', expect.stringContaining('Порций: 6'))
    expect(readDish({ ...input, recipe: RECIPE_TEMPLATE }, [], [])).toHaveProperty('changes.recipe', undefined)
    const cleared = applyDish(
      { ...borsch, recipe: 'Порций: 6' },
      {
        name: 'Борщ',
        categoryId: undefined,
        portionGrams: undefined,
        kcal100: undefined,
        kcalPortion: undefined,
        recipe: undefined,
        ingredients: undefined,
      },
    )
    expect(Object.keys(cleared)).not.toContain('recipe')
  })

  it('правка остальных полей состав не теряет: форма возвращает его как был (Р-66)', () => {
    const ingredients: Ingredient[] = [
      { product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' },
      { product: 'Сметана', amount: 0.5, unit: 'pcs', aisle: 'dairy' },
      { product: 'Соль' },
    ]
    for (const list of [ingredients, []]) {
      const dish = { ...borsch, ingredients: list }
      const read = readDish({ ...dishInput(dish), portionGrams: '250' }, [dish], [soups], dish.id)
      if (!('changes' in read)) throw new Error(read.problem)
      const next = applyDish(dish, read.changes)
      expect(next.portionGrams).toBe(250)
      expect(next.ingredients).toEqual(list)
    }
  })

  it('форма снимает состав: ни одной строки — поля нет, «не заполнен»', () => {
    const dish = { ...borsch, ingredients: [{ product: 'Свёкла' }] }
    const read = readDish({ ...dishInput(dish), ingredients: [] }, [dish], [soups], dish.id)
    if (!('changes' in read)) throw new Error(read.problem)
    expect(Object.keys(applyDish(dish, read.changes))).not.toContain('ingredients')
  })

  it('строка свойств', () => {
    expect(dishFacts(borsch)).toBe('порция 300 г · 49,5 ккал/100 г')
    expect(dishFacts(kissel)).toBe('')
  })
})

describe('правка блюда поверх свежей записи — Р-86', () => {
  const beet: Ingredient = { product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' }
  const salt: Ingredient = { product: 'Соль' }
  const empty: Dish = { id: 'dish:борщ', updatedAt: at, name: 'Борщ' }
  /** Что вышло: форма открыта на `opened`, набрано `typed`, в базе уже `fresh`. */
  const edited = (opened: Dish, typed: Partial<DishInput>, fresh: Dish) =>
    editDish(dishDraft(opened, { ...dishInput(opened), ...typed }), fresh, [fresh, kissel], [soups])
  const dishOf = (edit: ReturnType<typeof edited>) => {
    if ('problem' in edit) throw new Error(edit.problem)
    return edit.dish
  }

  it('нетронутое — из свежей записи, тронутое — из формы', () => {
    const fresh: Dish = { ...empty, categoryId: soups.id, kcal100: 50, recipe: 'Порций: 6', ingredients: [beet, salt] }
    expect(dishOf(edited(empty, { portionGrams: '300' }, fresh))).toEqual({ ...fresh, portionGrams: 300 })
    const draft = dishDraft(empty, { ...dishInput(empty), portionGrams: '300' })
    expect(withDraft(dishInput(fresh), draft)).toMatchObject({ portionGrams: '300', kcal100: '50', recipe: 'Порций: 6' })
  })

  it('одно поле и там, и здесь — остаётся набранное', () => {
    expect(dishOf(edited(empty, { kcal100: '40' }, { ...empty, kcal100: 500 })).kcal100).toBe(40)
  })

  it('стёртое нарочно снято — и то, что появилось уже при открытой форме', () => {
    const full: Dish = { ...borsch, recipe: 'Порций: 6' }
    const next = dishOf(edited(full, { recipe: '', kcal100: '' }, { ...full, portionGrams: 250 }))
    expect(next).toEqual({ id: borsch.id, updatedAt: at, name: 'Борщ', categoryId: soups.id, portionGrams: 250 })
    expect(Object.keys(next)).not.toContain('recipe')
    // Форма открыта пустой, калории пришли, на экране — они; стёрли их.
    const fresh: Dish = { ...empty, kcal100: 500 }
    const draft = dishDraft(fresh, { ...withDraft(dishInput(fresh), {}), kcal100: '' })
    expect(draft).toEqual({ kcal100: '' })
    expect(dishOf(editDish(draft, fresh, [fresh], []))).toEqual(empty)
  })

  it('вернули полю прежнее — оно снова не тронуто', () => {
    const typed = dishDraft(empty, { ...dishInput(empty), kcal100: '4' })
    expect(typed).toEqual({ kcal100: '4' })
    expect(dishDraft(empty, { ...withDraft(dishInput(empty), typed), kcal100: '' })).toEqual({})
  })

  it('состав с флажком — одно поле: тронут любой — пишется весь состав из формы', () => {
    const opened: Dish = { ...empty, ingredients: [beet] }
    const fresh: Dish = { ...empty, ingredients: [beet, salt] }
    expect(dishDraft(opened, { ...dishInput(opened), notAtHome: true })).toEqual({
      ingredients: dishInput(opened).ingredients,
      notAtHome: true,
    })
    expect(dishOf(edited(opened, { notAtHome: true }, fresh)).ingredients).toEqual([])
    const row = { ...emptyIngredient(), product: 'Капуста' }
    expect(dishOf(edited(opened, { ingredients: [row] }, { ...empty, ingredients: [] })).ingredients).toEqual([
      { product: 'Капуста' },
    ])
    expect(dishOf(edited(opened, { ingredients: [] }, fresh))).toEqual(empty)
    expect(dishOf(edited(opened, { portionGrams: '300' }, fresh)).ingredients).toEqual([beet, salt])
  })

  it('без изменений — то же самое блюдо, писать нечего', () => {
    // Ключи состава — в порядке файла с сервера, а не формы.
    const fresh: Dish = { ...borsch, ingredients: [{ aisle: 'produce', amount: 100, product: 'Свёкла', unit: 'g' }] }
    expect(dishOf(edited(empty, {}, fresh))).toBe(fresh)
    expect(dishOf(edited(fresh, { portionGrams: ' 300,0 ' }, fresh))).toBe(fresh)
    expect(dishOf(edited(fresh, { ingredients: [...dishInput(fresh).ingredients, emptyIngredient()] }, fresh))).toBe(fresh)
  })

  it('отказы прежние: занятое название и кривое число', () => {
    expect(edited(borsch, { name: 'Кисель' }, borsch)).toHaveProperty('problem', expect.stringContaining('в архиве'))
    expect(edited(borsch, { portionGrams: 'много' }, borsch)).toEqual({ problem: 'Порция — число больше нуля' })
  })
})

describe('блюдо в том виде, в каком запишется, — Р-91', () => {
  const beet: Ingredient = { product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' }
  const saved: Dish = { ...borsch, recipe: 'Порций: 6', ingredients: [beet] }
  /** Есть ли что терять в карточке этого блюда. */
  const lost = (dish: Dish | undefined, typed: Partial<DishInput>) =>
    differs(dishAsWritten(dishInput(dish)), dishAsWritten({ ...dishInput(dish), ...typed }))

  it('нетронутая форма и то, что запишется так же, — терять нечего', () => {
    expect(lost(saved, {})).toBe(false)
    expect(lost(saved, { ingredients: [...dishInput(saved).ingredients, emptyIngredient()] })).toBe(false)
    expect(lost(undefined, { ingredients: [{ ...emptyIngredient(), aisle: 'produce' }] })).toBe(false)
    expect(lost(undefined, { recipe: RECIPE_TEMPLATE })).toBe(false)
    expect(lost(saved, { recipe: 'Порций: 6\n\n' })).toBe(false)
    expect(lost(saved, { name: ' Борщ  ', portionGrams: '300,0', kcal100: '49.5' })).toBe(false)
    expect(lost(saved, { ingredients: [{ product: 'Свёкла ', amount: '100.0', unit: 'g', aisle: 'produce' }] })).toBe(false)
  })

  it('набранное — и начатое, и кривое — терять есть что', () => {
    expect(lost(saved, { portionGrams: '250' })).toBe(true)
    expect(lost(saved, { portionGrams: 'много' })).toBe(true)
    expect(lost(saved, { portionGrams: '' })).toBe(true)
    expect(lost(saved, { categoryId: '' })).toBe(true)
    expect(lost(saved, { recipe: `${RECIPE_TEMPLATE}Без уксуса` })).toBe(true)
    expect(lost(saved, { ingredients: [] })).toBe(true)
    expect(lost(saved, { notAtHome: true })).toBe(true)
    expect(lost(undefined, { ingredients: [{ ...emptyIngredient(), amount: '5' }] })).toBe(true)
    expect(lost(undefined, { ingredients: [{ ...emptyIngredient(), product: 'Соль' }] })).toBe(true)
  })
})

describe('состав в форме блюда — Р-66', () => {
  const row = (product: string, amount = '', unit: IngredientInput['unit'] = '', aisle: Aisle = 'other'): IngredientInput => ({
    product,
    amount,
    unit,
    aisle,
  })

  it('строки состава в форму: число с запятой, без единицы и отдела — пусто и «Прочее»', () => {
    const input = dishInput({
      ...borsch,
      ingredients: [{ product: 'Сметана', amount: 0.5, unit: 'pcs', aisle: 'dairy' }, { product: 'Соль' }],
    })
    expect(input.ingredients).toEqual([row('Сметана', '0,5', 'pcs', 'dairy'), row('Соль')])
    expect(input.notAtHome).toBe(false)
    expect(dishInput({ ...borsch, ingredients: [] }).notAtHome).toBe(true)
    expect(emptyIngredient()).toEqual(row(''))
  })

  it('разбор: порядок как ввели, пустые строки отбрасываются, запятая в числе', () => {
    const read = readIngredientRows(
      [row(' Свёкла ', '100', 'g', 'produce'), row('   ', '5', 'g'), row('Сметана', '0,5', 'pcs', 'dairy'), row('Соль')],
      false,
    )
    expect(read).toEqual({
      ingredients: [
        { product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' },
        { product: 'Сметана', amount: 0.5, unit: 'pcs', aisle: 'dairy' },
        { product: 'Соль' },
      ],
    })
  })

  it('единица без количества не пишется; «Прочее» — как отдел не указан', () => {
    expect(readIngredientRows([row('Укроп', '', 'g', 'other')], false)).toEqual({ ingredients: [{ product: 'Укроп' }] })
  })

  it('ни одной строки и флажок снят — поле снимается', () => {
    expect(readIngredientRows([], false)).toEqual({ ingredients: undefined })
    expect(readIngredientRows([row(''), row('  ')], false)).toEqual({ ingredients: undefined })
  })

  it('флажок «Не готовится дома» — пустой состав, строки не читаются и не мешают', () => {
    expect(readIngredientRows([row('Свёкла', 'много', 'g')], true)).toEqual({ ingredients: [] })
    expect(readIngredientRows([], true)).toEqual({ ingredients: [] })
  })

  it('кривое количество и количество без единицы — отказ с номером строки, как в форме', () => {
    for (const amount of ['0', '-1', 'много']) {
      expect(readIngredientRows([row(''), row('Свёкла', amount, 'g')], false)).toEqual({
        problem: 'Состав, строка 2: количество — число больше нуля',
      })
    }
    expect(readIngredientRows([row('Свёкла', '100')], false)).toEqual({
      problem: `Состав, строка 1: количество без единицы — выберите из ${UNIT_LIST}`,
    })
  })

  it('отказ состава — отказ всей формы', () => {
    const input = { ...dishInput(), name: 'Щи', ingredients: [row('Капуста', '0', 'g')] }
    expect(readDish(input, [], [])).toEqual({ problem: 'Состав, строка 1: количество — число больше нуля' })
    expect(readDish({ ...input, notAtHome: true }, [], [])).toHaveProperty('changes.ingredients', [])
  })

  it('сводка блока: число продуктов, «не заполнен», «не готовится дома»', () => {
    expect(ingredientsSummary({ ingredients: [row('Свёкла'), row(' '), row('Соль')], notAtHome: false })).toBe('2 продукта')
    expect(ingredientsSummary({ ingredients: [row('')], notAtHome: false })).toBe('не заполнен')
    expect(ingredientsSummary({ ingredients: [row('Свёкла')], notAtHome: true })).toBe('не готовится дома')
  })
})

describe('правка записи — Р-18', () => {
  const record: Intake = { id: 'i1', updatedAt: at, date: '2026-02-03', meal: 'lunch', dishId: 'dish:борщ' }

  it('поля строками: порций без поля — одна', () => {
    expect(intakeInput({ ...record, portions: 1.5, at: '14:00' })).toEqual({
      meal: 'lunch',
      portions: '1,5',
      grams: '',
      at: '14:00',
      note: '',
      place: '',
    })
    expect(intakeInput(record).portions).toBe('1')
  })

  it('шаг ½ вверх и вниз, не меньше половины; кривое — от одной', () => {
    expect(stepPortions('1', 1)).toBe('1,5')
    expect(stepPortions('1,5', -1)).toBe('1')
    expect(stepPortions('0,5', -1)).toBe('0,5')
    expect(stepPortions('0,3', 1)).toBe('0,8')
    expect(stepPortions('много', 1)).toBe('1,5')
  })

  it('одна порция и пустые поля снимаются; время приводится; заметка без пробелов', () => {
    const read = readIntake(
      { meal: 'dinner', portions: '1', grams: '', at: '9:05', note: '  в кафе ', rating: undefined, place: '' },
      { ...record, portions: 2, grams: 300, note: 'старое' },
      [],
    )
    expect(read).toEqual({ record: { ...record, meal: 'dinner', at: '09:05', note: 'в кафе' } })
  })

  it('оценка — Р-65: в форму идёт законная, кривая — как нет', () => {
    expect(intakeInput({ ...record, rating: 4 }).rating).toBe(4)
    expect(intakeInput(record).rating).toBeUndefined()
    expect(intakeInput({ ...record, rating: 7 }).rating).toBeUndefined()
    expect(intakeInput({ ...record, rating: 2.5 }).rating).toBeUndefined()
    expect(intakeInput({ ...record, rating: '5' as unknown as number }).rating).toBeUndefined()
  })

  it('оценка — поставить, сменить, снять', () => {
    const put = readIntake({ ...intakeInput(record), rating: 3 }, record, [])
    expect(put).toEqual({ record: { ...record, rating: 3 } })
    const rated = { ...record, rating: 3 }
    expect(readIntake({ ...intakeInput(rated), rating: 5 }, rated, [])).toEqual({ record: { ...record, rating: 5 } })
    const cleared = readIntake({ ...intakeInput(rated), rating: undefined }, rated, [])
    expect(cleared).toEqual({ record })
    expect('record' in cleared && 'rating' in cleared.record).toBe(false)
  })

  it('оценка — кривая в записи снимается при сохранении, кривая в форме — отказ', () => {
    const odd = { ...record, rating: 9 }
    const read = readIntake(intakeInput(odd), odd, [])
    expect('record' in read && 'rating' in read.record).toBe(false)
    const input = intakeInput(record)
    for (const rating of [0, 6, 3.5, Number.NaN]) {
      expect(readIntake({ ...input, rating }, record, [])).toEqual({ problem: 'Оценка — от 1 до 5 звёзд' })
    }
  })

  it('место — Р-70: поставить, поправить, стереть; лишние пробелы убираются', () => {
    const put = readIntake({ ...intakeInput(record), place: '  Кофейня  у дома ' }, record, [])
    expect(put).toEqual({ record: { ...record, place: 'Кофейня у дома' } })
    const there = { ...record, place: 'Кофейня у дома' }
    expect(intakeInput(there).place).toBe('Кофейня у дома')
    expect(readIntake({ ...intakeInput(there), place: 'Столовая' }, there, [])).toEqual({ record: { ...record, place: 'Столовая' } })
    for (const place of ['', '   ']) {
      const cleared = readIntake({ ...intakeInput(there), place }, there, [])
      expect(cleared).toEqual({ record })
      expect('record' in cleared && 'place' in cleared.record).toBe(false)
    }
  })

  it('место — кривое в записи: поле пустое, сохранение его снимает', () => {
    for (const place of [7, null, '', '  ']) {
      const odd = { ...record, place: place as unknown as string }
      expect(intakeInput(odd).place).toBe('')
      const read = readIntake(intakeInput(odd), odd, [])
      expect('record' in read && 'place' in read.record).toBe(false)
    }
  })

  it('кривые поля и то же блюдо в приёме, куда переезжает запись, — отказ', () => {
    const input = intakeInput(record)
    expect(readIntake({ ...input, portions: '0' }, record, [])).toEqual({ problem: 'Порции — число больше нуля' })
    expect(readIntake({ ...input, grams: '-5' }, record, [])).toEqual({ problem: 'Граммы — число больше нуля' })
    expect(readIntake({ ...input, at: '25:00' }, record, [])).toEqual({ problem: 'Время — ЧЧ:ММ' })
    const twin = { ...record, id: 'i2', meal: 'dinner' as const }
    expect(readIntake({ ...input, meal: 'dinner' }, record, [record, twin])).toHaveProperty('problem')
    expect(readIntake({ ...input, meal: 'dinner' }, record, [record, { ...twin, deleted: true }])).toHaveProperty('record')
  })

  it('двойник в приёме — Р-75: приём прежний — сохраняется всё; переезд к двойнику — отказ', () => {
    const twin = { ...record, id: 'i2' }
    const input = { ...intakeInput(record), grams: '250', rating: 4, place: 'Столовая', note: 'горячий' }
    expect(readIntake(input, record, [record, twin])).toEqual({
      record: { ...record, grams: 250, rating: 4, place: 'Столовая', note: 'горячий' },
    })
    expect(readIntake({ ...intakeInput(twin), portions: '2' }, twin, [record, twin])).toEqual({ record: { ...twin, portions: 2 } })
    // Уехать от двойника можно; туда, где это блюдо стоит, — нет.
    expect(readIntake({ ...input, meal: 'dinner' }, record, [record, twin])).toHaveProperty('record.meal', 'dinner')
    const there = { ...record, id: 'i3', meal: 'dinner' as const }
    expect(readIntake({ ...input, meal: 'dinner' }, record, [record, twin, there])).toEqual({
      problem: 'В этом приёме это блюдо уже записано — поправьте порции там',
    })
  })

  it('правка поверх свежей записи — Р-86: нетронутое — из неё, тронутое — из формы, стёртое снято', () => {
    // Форма открыта на одной порции; тем временем тап прибавил вторую, а с другого устройства пришла заметка.
    const opened = { ...record, at: '14:00', place: 'Столовая' }
    const draft = draftOf(intakeInput(opened), { ...intakeInput(opened), rating: 4, place: '' })
    expect(draft).toEqual({ rating: 4, place: '' })
    const fresh = { ...opened, portions: 2, note: 'горячий' }
    expect(withDraft(intakeInput(fresh), draft)).toMatchObject({ portions: '2', note: 'горячий', rating: 4, place: '' })
    const edit = editIntake(draft, fresh, [fresh])
    expect(edit).toEqual({ record: { ...record, at: '14:00', portions: 2, note: 'горячий', rating: 4 } })
    expect('record' in edit && 'place' in edit.record).toBe(false)
  })

  it('правка — одно поле и там, и здесь: остаётся набранное; снятая оценка снята — Р-86', () => {
    const rated = { ...record, rating: 3 }
    const draft = draftOf(intakeInput(rated), { ...intakeInput(rated), portions: '1,5', rating: undefined })
    const fresh = { ...rated, rating: 5, portions: 2 }
    expect(editIntake(draft, fresh, [fresh])).toEqual({ record: { ...record, portions: 1.5 } })
  })

  it('правка без изменений — та же самая запись, писать нечего; двойник и кривое — отказ — Р-86', () => {
    const fresh = { ...record, portions: 2 }
    const saved = (draft: Draft<IntakeInput>, others: Intake[] = []) => editIntake(draft, fresh, others)
    const kept = saved({})
    expect('record' in kept && kept.record).toBe(fresh)
    // Набрано иначе, а значит то же: «2,0» — те же две порции.
    const samePortions = saved({ portions: '2,0' })
    expect('record' in samePortions && samePortions.record).toBe(fresh)
    expect(saved({ portions: '0' })).toEqual({ problem: 'Порции — число больше нуля' })
    expect(saved({ meal: 'dinner' }, [{ ...record, id: 'i2', meal: 'dinner' }])).toHaveProperty('problem')
  })

  it('вопрос перед удалением — Р-75: названо то, что пропадёт; нечему — вопроса нет', () => {
    const ask = (fields: Partial<Intake>) => removeQuestion({ ...record, ...fields }, 'Борщ')
    expect(ask({})).toBeNull()
    expect(ask({ portions: 2, at: '14:00' })).toBeNull()
    expect(ask({ grams: 250 })).toBeNull()
    expect(ask({ rating: 4 })).toBe('Удалить «Борщ»? Пропадёт оценка.')
    expect(ask({ place: 'Столовая' })).toBe('Удалить «Борщ»? Пропадёт место.')
    expect(ask({ note: 'горячий' })).toBe('Удалить «Борщ»? Пропадёт заметка.')
    expect(ask({ rating: 4, note: 'горячий' })).toBe('Удалить «Борщ»? Пропадут оценка и заметка.')
    expect(ask({ rating: 4, place: 'Столовая', note: 'горячий' })).toBe('Удалить «Борщ»? Пропадут оценка, место и заметка.')
    // Кривое и пустое на экране не видно — терять нечего.
    expect(ask({ rating: 9, place: '  ', note: ' ' })).toBeNull()
    expect(removeQuestion({ ...record, rating: 4 }, undefined)).toBe('Удалить запись? Пропадёт оценка.')
  })

  it('порция словами', () => {
    expect(amountText(record)).toBe('')
    expect(amountText({ ...record, portions: 2 })).toBe('2 порции')
    expect(amountText({ ...record, portions: 0.5 })).toBe('0,5 порции')
    expect(amountText({ ...record, portions: 5, grams: 250 })).toBe('250 г')
  })
})
