import { describe, expect, it } from 'vitest'
import type { Category, Dish, Intake } from '../../app/model.ts'
import { importCategories, importDishes, importIntake, mealOf, timeOf, type FoodData } from './import.ts'

const now = '2026-09-16T10:00:00.000Z'
const at = '2026-09-01T10:00:00.000Z'

function context() {
  let next = 0
  return { newId: () => `n${++next}`, now }
}

function base(fields: Partial<FoodData> = {}): FoodData {
  return { categories: [], dishes: [], intake: [], ...fields }
}

const soups: Category = { id: 'cat:супы', updatedAt: at, name: 'Супы', order: 0 }
const borsch: Dish = { id: 'dish:борщ', updatedAt: at, name: 'Борщ', categoryId: soups.id }

describe('раздел categories', () => {
  it('заводит по порядку файла с группой; уже имеющиеся и повтор в файле — пропуск', () => {
    const plan = importCategories(
      [{ name: 'Каши', group: 'Крупы' }, { name: 'супы' }, { name: ' Салаты ' }, { name: 'КАШИ' }],
      base({ categories: [soups] }),
      context(),
    )
    expect(plan.writes.categories).toEqual([
      { id: 'cat:каши', updatedAt: now, name: 'Каши', order: 1, group: 'Крупы' },
      { id: 'cat:салаты', updatedAt: now, name: 'Салаты', order: 2 },
    ])
    expect(plan.skipped).toBe(2)
    expect(plan.issues).toEqual([])
    expect(plan.added).toEqual([{ count: 2, forms: ['категория', 'категории', 'категорий'] }])
  })

  it('без названия и кривая группа — в отчёт', () => {
    const plan = importCategories([{ group: 'Крупы' }, { name: 'Каши', group: 5 }, 'Супы'], base(), context())
    expect(plan.issues.map((issue) => issue.reason)).toEqual([
      'не объект с полями',
      'нет названия ("name")',
      'группа «5» — не текст',
    ])
    expect(plan.writes.categories).toEqual([])
  })

  it('надгробие с тем же названием оживает с тем же id', () => {
    const plan = importCategories([{ name: 'Супы' }], base({ categories: [{ ...soups, deleted: true }] }), context())
    expect(plan.writes.categories?.[0]?.id).toBe('cat:супы')
  })
})

describe('раздел dishes', () => {
  it('блюдо с числами и категорией; недостающая категория заводится один раз', () => {
    const plan = importDishes(
      [
        { name: 'Щи', category: 'Супы', portionGrams: '300', kcal100: '45,5' },
        { name: 'Сырок', category: 'Сладости', kcalPortion: 150 },
        { name: 'Пастила', category: 'сладости' },
        { name: 'борщ', category: 'Супы' },
      ],
      base({ categories: [soups], dishes: [borsch] }),
      context(),
    )
    expect(plan.issues).toEqual([])
    expect(plan.skipped).toBe(1)
    expect(plan.writes.categories?.map((each) => each.id)).toEqual(['cat:сладости'])
    expect(plan.writes.dishes).toEqual([
      { id: 'dish:щи', updatedAt: now, name: 'Щи', categoryId: 'cat:супы', portionGrams: 300, kcal100: 45.5 },
      { id: 'dish:сырок', updatedAt: now, name: 'Сырок', categoryId: 'cat:сладости', kcalPortion: 150 },
      { id: 'dish:пастила', updatedAt: now, name: 'Пастила', categoryId: 'cat:сладости' },
    ])
  })

  it('кривые числа — в отчёт, и категория ради кривого блюда не заводится', () => {
    const plan = importDishes(
      [
        { name: 'Щи', category: 'Первое', portionGrams: 0 },
        { name: 'Каша', kcal100: -5 },
        { name: 'Чай', kcalPortion: 'много' },
        { category: 'Супы' },
      ],
      base(),
      context(),
    )
    expect(plan.issues.map((issue) => `${issue.title}: ${issue.reason}`)).toEqual([
      'Щи: порция «0» — не граммы больше нуля',
      'Каша: ккал на 100 г «-5» — не число',
      'Чай: ккал на порцию «много» — не число',
      'блюдо 4: нет названия ("name")',
    ])
    expect(plan.writes.categories).toEqual([])
    expect(plan.writes.dishes).toEqual([])
  })

  it('новое блюдо заводится сразу с рецептом и составом; пустая заготовка — не рецепт', () => {
    const plan = importDishes(
      [
        {
          name: 'Гречка',
          recipe: 'Порций: 2\n\nКак готовить\n1. Сварить.\n',
          ingredients: [{ product: 'Гречневая крупа', amount: 80, unit: 'г', aisle: 'Бакалея' }],
        },
        { name: 'Шаурма', recipe: 'Порций:\nВремя:\n\nИнгредиенты\n-\n', ingredients: [] },
      ],
      base(),
      context(),
    )
    expect(plan.issues).toEqual([])
    expect(plan.writes.dishes).toEqual([
      {
        id: 'dish:гречка',
        updatedAt: now,
        name: 'Гречка',
        recipe: 'Порций: 2\n\nКак готовить\n1. Сварить.',
        ingredients: [{ product: 'Гречневая крупа', amount: 80, unit: 'g', aisle: 'grocery' }],
      },
      { id: 'dish:шаурма', updatedAt: now, name: 'Шаурма', ingredients: [] },
    ])
    expect(plan.changed).toEqual([])
  })

  it('кривая строка состава — блюдо не попадает в базу и называется с причиной; чужой отдел — заметка', () => {
    const plan = importDishes(
      [
        {
          name: 'Борщ',
          category: 'Супы',
          ingredients: [
            { product: 'Свёкла', amount: 100, unit: 'г' },
            { product: 'Капуста', amount: 80, unit: 'г' },
            { product: 'Картофель', amount: 1, unit: 'кг' },
          ],
        },
        { name: 'Сырники', ingredients: [{ product: 'Творог', amount: 150, unit: 'г', aisle: 'Рынок' }] },
        { name: 'Плов', recipe: 42 },
      ],
      base(),
      context(),
    )
    expect(plan.issues.map((issue) => `${issue.title}: ${issue.reason}`)).toEqual([
      'Борщ: состав, строка 3 — единица «кг» — не из г, мл, шт',
      'Плов: рецепт «42» — не текст',
    ])
    expect(plan.writes.categories).toEqual([])
    expect(plan.writes.dishes?.map((dish) => dish.name)).toEqual(['Сырники'])
    expect(plan.writes.dishes?.[0]?.ingredients).toEqual([{ product: 'Творог', amount: 150, unit: 'g', aisle: 'other' }])
    expect(plan.notes).toEqual([
      {
        section: 'dishes',
        title: 'Сырники',
        text: 'состав, строка 1 — отдел «Рынок» не из списка, записан в «Прочее»',
      },
    ])
  })
})

describe('раздел dishes: дозаполнение заведённых блюд (Р-66)', () => {
  const recipe = 'Порций: 4\n\nКак готовить\n1. Сварить бульон.'
  const ingredients = [{ product: 'Свёкла', amount: 100, unit: 'г', aisle: 'Овощи и фрукты' }]
  const read = [{ product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' }]

  it('пустые рецепт и состав дописываются, заполненные поля блюда не трогаются', () => {
    const known: Dish = { ...borsch, portionGrams: 300, kcal100: 50 }
    const plan = importDishes(
      [{ name: 'борщ', category: 'Первое', portionGrams: 999, kcal100: 1, recipe, ingredients }],
      base({ categories: [soups], dishes: [known] }),
      context(),
    )
    expect(plan.issues).toEqual([])
    expect(plan.notes).toEqual([])
    expect(plan.writes.categories).toEqual([])
    expect(plan.writes.dishes).toEqual([{ ...known, updatedAt: now, recipe, ingredients: read }])
    expect(plan.added).toEqual([])
    expect(plan.changed).toEqual([{ count: 1, forms: ['блюдо', 'блюда', 'блюд'] }])
    expect(plan.skipped).toBe(0)
  })

  it('заполненное не перезаписывается: рецепт, состав и пустой состав `[]`', () => {
    const filled: Dish = { ...borsch, recipe: 'Свой рецепт', ingredients: [{ product: 'Свёкла' }] }
    const cafe: Dish = { id: 'dish:шаурма', updatedAt: at, name: 'Шаурма', ingredients: [] }
    const plan = importDishes(
      [
        { name: 'Борщ', recipe, ingredients },
        { name: 'Шаурма', ingredients },
      ],
      base({ dishes: [filled, cafe] }),
      context(),
    )
    expect(plan.writes.dishes).toEqual([])
    expect(plan.changed).toEqual([])
    expect(plan.skipped).toBe(2)
  })

  it('дописывается только пустое: есть рецепт — дописан один состав', () => {
    const withRecipe: Dish = { ...borsch, recipe: 'Свой рецепт' }
    const plan = importDishes([{ name: 'Борщ', recipe, ingredients }], base({ dishes: [withRecipe] }), context())
    expect(plan.writes.dishes).toEqual([{ ...withRecipe, updatedAt: now, ingredients: read }])
  })

  it('блюдо в архиве тоже дозаполняется и остаётся в архиве', () => {
    const archived: Dish = { ...borsch, archived: true }
    const plan = importDishes([{ name: 'Борщ', ingredients: [] }], base({ dishes: [archived] }), context())
    expect(plan.writes.dishes).toEqual([{ ...archived, updatedAt: now, ingredients: [] }])
    expect(plan.changed).toEqual([{ count: 1, forms: ['блюдо', 'блюда', 'блюд'] }])
  })

  it('в файле одно название — «уже есть»', () => {
    const plan = importDishes([{ name: 'Борщ' }], base({ dishes: [borsch] }), context())
    expect(plan.writes.dishes).toEqual([])
    expect(plan.skipped).toBe(1)
  })

  it('пустая заготовка рецепта: у блюда без рецепта — названа, а не «уже есть»; свой рецепт есть — «уже есть»', () => {
    const blank = 'Порций:\nВремя:\n'
    const only = importDishes([{ name: 'Борщ', recipe: blank }], base({ dishes: [borsch] }), context())
    expect(only.issues).toEqual([{ section: 'dishes', title: 'Борщ', reason: 'рецепт пришёл пустым — не записан' }])
    expect(only.writes.dishes).toEqual([])
    expect(only.skipped).toBe(0)

    // Остальное из той же записи дописано — о рецепте заметкой.
    const partly = importDishes([{ name: 'Борщ', recipe: blank, ingredients }], base({ dishes: [borsch] }), context())
    expect(partly.writes.dishes).toEqual([{ ...borsch, updatedAt: now, ingredients: read }])
    expect(partly.issues).toEqual([])
    expect(partly.notes).toEqual([{ section: 'dishes', title: 'Борщ', text: 'рецепт пришёл пустым — не записан' }])

    const own = importDishes([{ name: 'Борщ', recipe: blank }], base({ dishes: [{ ...borsch, recipe }] }), context())
    expect(own.issues).toEqual([])
    expect(own.skipped).toBe(1)
  })

  it('кривой состав у заведённого блюда — в отчёт, блюдо не трогается', () => {
    const plan = importDishes(
      [{ name: 'Борщ', ingredients: [{ product: 'Свёкла', amount: 100 }] }],
      base({ dishes: [borsch] }),
      context(),
    )
    expect(plan.issues.map((issue) => `${issue.title}: ${issue.reason}`)).toEqual([
      'Борщ: состав, строка 1 — количество без единицы (г, мл, шт)',
    ])
    expect(plan.writes.dishes).toEqual([])
    expect(plan.skipped).toBe(0)
  })

  it('повтор того же файла ничего не меняет: второй раз дописывать нечего', () => {
    const file = [{ name: 'Борщ', recipe, ingredients }, { name: 'Щи', ingredients: [] }]
    const first = importDishes(file, base({ dishes: [borsch] }), context())
    // База после записи: запись с тем же id заменяет прежнюю.
    const after = [...new Map([borsch, ...(first.writes.dishes ?? [])].map((dish) => [dish.id, dish])).values()]
    const again = importDishes(file, base({ dishes: after }), context())
    expect(again.writes.dishes).toEqual([])
    expect(again.changed).toEqual([])
    expect(again.added).toEqual([])
    expect(again.skipped).toBe(2)
  })

  it('блюдо, заведённое этим же файлом, — новое, а не изменённое', () => {
    const plan = importDishes([{ name: 'Щи' }, { name: 'щи', recipe }], base(), context())
    expect(plan.writes.dishes).toEqual([{ id: 'dish:щи', updatedAt: now, name: 'Щи', recipe }])
    expect(plan.added).toEqual([{ count: 1, forms: ['блюдо', 'блюда', 'блюд'] }])
    expect(plan.changed).toEqual([])
  })
})

describe('раздел dishes: калории, порция и категория заведённых блюд (Р-79)', () => {
  const tea: Dish = { id: 'dish:чай', updatedAt: at, name: 'Чай' }
  const reasons = (plan: ReturnType<typeof importDishes>) => plan.issues.map((issue) => `${issue.title}: ${issue.reason}`)

  it('пустые порция, калории и категория дописываются; название пишется прежнее', () => {
    const plan = importDishes(
      [{ name: 'чай', category: 'супы', portionGrams: 200, kcal100: '1,5' }],
      base({ categories: [soups], dishes: [tea] }),
      context(),
    )
    expect(plan.issues).toEqual([])
    expect(plan.writes.categories).toEqual([])
    expect(plan.writes.dishes).toEqual([
      { ...tea, updatedAt: now, categoryId: soups.id, portionGrams: 200, kcal100: 1.5 },
    ])
    expect(plan.changed).toEqual([{ count: 1, forms: ['блюдо', 'блюда', 'блюд'] }])
  })

  it('калории — парой: есть одно из чисел — второе из файла не встаёт', () => {
    const portion: Dish = { ...tea, kcalPortion: 2 }
    const weight: Dish = { ...borsch, kcal100: 50 }
    const plan = importDishes(
      [
        { name: 'Чай', kcal100: 90 },
        { name: 'Борщ', kcal100: 90, kcalPortion: 900, portionGrams: 300 },
      ],
      base({ dishes: [portion, weight] }),
      context(),
    )
    expect(plan.writes.dishes).toEqual([{ ...weight, updatedAt: now, portionGrams: 300 }])
    expect(plan.skipped).toBe(1)
  })

  it('ноль — тоже число: и дописывается, и считается заполненным', () => {
    const first = importDishes([{ name: 'Чай', kcalPortion: 0 }], base({ dishes: [tea] }), context())
    expect(first.writes.dishes).toEqual([{ ...tea, updatedAt: now, kcalPortion: 0 }])
    const again = importDishes([{ name: 'Чай', kcalPortion: 40 }], base({ dishes: first.writes.dishes }), context())
    expect(again.writes.dishes).toEqual([])
    expect(again.skipped).toBe(1)
  })

  it('кривое число — в отчёт с названием, блюдо не трогается', () => {
    const plan = importDishes(
      [
        { name: 'Чай', kcalPortion: 'мало' },
        { name: 'Борщ', portionGrams: 0, kcal100: 50 },
      ],
      base({ dishes: [tea, borsch] }),
      context(),
    )
    expect(reasons(plan)).toEqual(['Чай: ккал на порцию «мало» — не число', 'Борщ: порция «0» — не граммы больше нуля'])
    expect(plan.writes.dishes).toEqual([])
    expect(plan.skipped).toBe(0)
  })

  it('чужая категория не заводится и названа; остальное дописывается', () => {
    const data = base({ categories: [soups], dishes: [tea] })
    const both = importDishes([{ name: 'Чай', category: 'Напитки', kcalPortion: 2 }], data, context())
    expect(both.writes.categories).toEqual([])
    expect(both.writes.dishes).toEqual([{ ...tea, updatedAt: now, kcalPortion: 2 }])
    expect(both.notes?.map((note) => note.text)).toEqual(['категории «Напитки» в справочнике нет — не записана'])

    const only = importDishes([{ name: 'Чай', category: 'Напитки' }], data, context())
    expect(only.writes).toEqual({ categories: [], dishes: [] })
    expect(reasons(only)).toEqual(['Чай: категории «Напитки» в справочнике нет — не записана'])
  })

  it('повтор того же файла — менять нечего', () => {
    const file = [{ name: 'Чай', category: 'Супы', portionGrams: 200, kcal100: 0 }]
    const first = importDishes(file, base({ categories: [soups], dishes: [tea] }), context())
    const again = importDishes(file, base({ categories: [soups], dishes: first.writes.dishes }), context())
    expect(again.writes.dishes).toEqual([])
    expect(again.changed).toEqual([])
    expect(again.skipped).toBe(1)
  })

  it('«только заведённые»: незнакомое блюдо не заводится, а названо', () => {
    const plan = importDishes(
      [
        { name: 'Чай чёрный', category: 'Напитки', kcalPortion: 2 },
        { name: 'Чай', kcalPortion: 2 },
      ],
      base({ dishes: [tea] }),
      context(),
      { onlyKnown: true },
    )
    expect(reasons(plan)).toEqual(['Чай чёрный: такого блюда в справочнике нет — новые здесь не заводятся'])
    expect(plan.writes).toEqual({ categories: [], dishes: [{ ...tea, updatedAt: now, kcalPortion: 2 }] })
  })
})

describe('раздел intake', () => {
  it('запись со всеми полями; недостающее блюдо заводится без категории', () => {
    const plan = importIntake(
      [
        { date: '2026-02-03', meal: 'lunch', dish: 'борщ', portions: 2, grams: '350', at: '9:05', note: ' в кафе ' },
        { date: '2026-02-03', meal: 'Перекус', dish: 'Яблоко' },
      ],
      base({ dishes: [borsch] }),
      context(),
    )
    expect(plan.issues).toEqual([])
    expect(plan.writes.intake).toEqual([
      {
        id: 'n1',
        updatedAt: now,
        date: '2026-02-03',
        meal: 'lunch',
        dishId: 'dish:борщ',
        portions: 2,
        grams: 350,
        at: '09:05',
        note: 'в кафе',
      },
      { id: 'n3', updatedAt: now, date: '2026-02-03', meal: 'snack', dishId: 'dish:яблоко' },
    ])
    expect(plan.writes.dishes).toEqual([{ id: 'dish:яблоко', updatedAt: now, name: 'Яблоко' }])
  })

  it('уже есть по дате, приёму и блюду — пропуск; повтор внутри файла — в отчёт, а не молча', () => {
    const existing: Intake = { id: 'i1', updatedAt: at, date: '2026-02-03', meal: 'lunch', dishId: borsch.id }
    const plan = importIntake(
      [
        { date: '2026-02-03', meal: 'lunch', dish: 'Борщ' },
        { date: '2026-02-03', meal: 'dinner', dish: 'Борщ' },
        { date: '2026-02-03', meal: 'dinner', dish: 'борщ', portions: 2 },
      ],
      base({ dishes: [borsch], intake: [existing, { ...existing, id: 'i0', meal: 'dinner', deleted: true }] }),
      context(),
    )
    expect(plan.skipped).toBe(1)
    expect(plan.writes.intake?.map((each) => each.meal)).toEqual(['dinner'])
    expect(plan.issues.map((issue) => issue.title)).toEqual(['борщ, 2026-02-03, ужин'])
    expect(plan.issues[0]?.reason).toContain('"portions"')
  })

  it('кривые поля — в отчёт с причиной, блюдо ради кривой записи не заводится', () => {
    const plan = importIntake(
      [
        { meal: 'lunch', dish: 'Щи' },
        { date: '03.02.2026', meal: 'lunch', dish: 'Щи' },
        { date: '2026-09-17', meal: 'lunch', dish: 'Щи' },
        { date: '2026-02-03', meal: 'полдник', dish: 'Щи' },
        { date: '2026-02-03', meal: 'lunch' },
        { date: '2026-02-03', meal: 'lunch', dish: 'Щи', portions: 0 },
        { date: '2026-02-03', meal: 'lunch', dish: 'Щи', at: '25:00' },
      ],
      base(),
      context(),
    )
    expect(plan.issues.map((issue) => issue.reason)).toEqual([
      'нет дня ("date")',
      'день «03.02.2026» — не ГГГГ-ММ-ДД',
      'день 2026-09-17 ещё не наступил — учёт про то, что было',
      'приём «полдник» — не из breakfast, lunch, dinner, snack',
      'нет блюда ("dish")',
      'порции «0» — не число больше нуля',
      'время «25:00» — не ЧЧ:ММ',
    ])
    expect(plan.writes.dishes).toEqual([])
    expect(plan.writes.intake).toEqual([])
  })
})

describe('поля', () => {
  it('приём — код или название по-русски', () => {
    expect(mealOf('dinner')).toBe('dinner')
    expect(mealOf(' Завтрак ')).toBe('breakfast')
    expect(mealOf('полдник')).toBeNull()
    expect(mealOf(3)).toBeNull()
  })

  it('время — ЧЧ:ММ с ведущим нулём', () => {
    expect(timeOf('8:30')).toBe('08:30')
    expect(timeOf('23:59')).toBe('23:59')
    expect(timeOf('24:00')).toBeNull()
    expect(timeOf('8.30')).toBeNull()
  })
})
