/**
 * Демо-данные «Трапезы» (Я-44, Я-45 «FamilyCore»): выдуманные записи каждого
 * хранилища от дня входа в демо — справочник, шаблон приёма, нормы недели,
 * основные приёмы, норма калорий, блюдо на эту неделю, пять недель еды и пара отметок «Не было». Видно день,
 * неделю, месяц и историю норм: «Сладкое» в прошлой неделе не уложилось, — и
 * «В этот день»: месяц назад была кофейня (Р-87).
 *
 * Ядро кладёт записи в базу `trapeza-demo` при её создании и не синхронизирует
 * её. Всё здесь выдумано: репозиторий публичный. Названия справочника — без
 * повторов, id — из названия (Р-12): иначе слияние одноимённых (`watchMerges`)
 * переписало бы демо на первом же запуске. Отметка «Не было» — только у приёма
 * без еды: еда её снимает (Р-59).
 *
 * Функция знает всё приложение — как срез итогов, — поэтому лежит здесь,
 * а не в модуле.
 */

import { addDays, addMonths, isDateStr, monthOf, type DateStr } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import type {
  Category,
  Dish,
  Intake,
  Meal,
  Norm,
  SharedRecord,
  Skip,
  StoreRecord,
  SyncedStore,
  Template,
} from '../app/model.ts'
import { createCook } from '../modules/food/cook.ts'
import { createKcalNorm, type KcalRules } from '../modules/food/kcalNorm.ts'
import { nameId } from '../modules/food/names.ts'
import { MAIN_MEALS, MAIN_MEALS_ID } from '../modules/food/skips.ts'

export type DemoData = { [S in SyncedStore]: StoreRecord[S][] }

/**
 * Сколько дней еды в демо, считая день входа: пять недель (Р-62). Столько,
 * чтобы история нормы набрала `NORM_MIN_WEEKS` с запасом, а «Месяц» показал
 * полные недели.
 */
export const DEMO_DAYS = 35

/** Справочник заведён раньше первой записи еды. */
const CATALOG_AGO = DEMO_DAYS + 1

/** `updatedAt` дня и часа по часам устройства — как у записи, сделанной тогда. */
function stamp(date: DateStr, time: string): string {
  return new Date(`${date}T${time}:00`).toISOString()
}

/** Категории: название и укрупнение для сводок (Р-15). */
const CATEGORIES: readonly [name: string, group?: string][] = [
  ['Каши'],
  ['Супы', 'Первое'],
  ['Мясное', 'Второе'],
  ['Рыба', 'Второе'],
  ['Гарниры', 'Второе'],
  ['Овощи и фрукты'],
  ['Выпечка', 'Пироги и сладости'],
  ['Сладости', 'Пироги и сладости'],
  ['Напитки', 'Напитки'],
  ['Сладкие напитки', 'Напитки'],
]

/**
 * Блюда: категория и что известно о порции. «Кефир» — без категории (Р-02), у «Чая» калорий нет.
 * Состав (Р-66) — у домашних блюд; «Пирожок с капустой» — из пекарни: `[]`, не готовится дома;
 * у котлеты, запечённой курицы, сладостей и напитков состава нет — «Покупки» называют их «без состава» (Р-67).
 * «Лазанью» ещё не ели: у неё один рецепт — на «Что приготовить» она в своём блоке (Р-81).
 */
const DISHES: readonly [
  name: string,
  category: string | null,
  fields: Pick<Dish, 'portionGrams' | 'kcal100' | 'kcalPortion' | 'recipe' | 'ingredients'>,
][] = [
  [
    'Овсянка',
    'Каши',
    {
      portionGrams: 250,
      kcal100: 90,
      ingredients: [
        { product: 'Овсяные хлопья', amount: 50, unit: 'g', aisle: 'grocery' },
        { product: 'Молоко', amount: 150, unit: 'ml', aisle: 'dairy' },
        { product: 'Сахар', amount: 5, unit: 'g', aisle: 'grocery' },
        { product: 'Соль', aisle: 'grocery' },
      ],
    },
  ],
  [
    'Гречка',
    'Каши',
    {
      portionGrams: 200,
      kcal100: 110,
      ingredients: [
        { product: 'Гречка', amount: 80, unit: 'g', aisle: 'grocery' },
        { product: 'Сливочное масло', amount: 10, unit: 'g', aisle: 'dairy' },
        { product: 'Соль', aisle: 'grocery' },
      ],
    },
  ],
  [
    'Сырники',
    'Выпечка',
    {
      portionGrams: 150,
      kcal100: 220,
      ingredients: [
        { product: 'Творог', amount: 180, unit: 'g', aisle: 'dairy' },
        { product: 'Яйца', amount: 1, unit: 'pcs', aisle: 'dairy' },
        { product: 'Мука', amount: 30, unit: 'g', aisle: 'grocery' },
        { product: 'Сметана', amount: 30, unit: 'g', aisle: 'dairy' },
      ],
    },
  ],
  [
    'Борщ',
    'Супы',
    {
      portionGrams: 300,
      kcal100: 55,
      recipe: 'Свёкла, капуста, картофель, морковь, лук. Бульон — час, овощи — ещё двадцать минут.',
      ingredients: [
        { product: 'Говядина', amount: 60, unit: 'g', aisle: 'meat' },
        { product: 'Свёкла', amount: 60, unit: 'g', aisle: 'produce' },
        { product: 'Капуста', amount: 60, unit: 'g', aisle: 'produce' },
        { product: 'Картофель', amount: 60, unit: 'g', aisle: 'produce' },
        { product: 'Морковь', amount: 20, unit: 'g', aisle: 'produce' },
        { product: 'Лук', amount: 20, unit: 'g', aisle: 'produce' },
        { product: 'Сметана', amount: 20, unit: 'g', aisle: 'dairy' },
      ],
    },
  ],
  [
    'Куриный суп',
    'Супы',
    {
      portionGrams: 300,
      kcal100: 40,
      ingredients: [
        { product: 'Курица', amount: 80, unit: 'g', aisle: 'meat' },
        { product: 'Картофель', amount: 80, unit: 'g', aisle: 'produce' },
        { product: 'Морковь', amount: 20, unit: 'g', aisle: 'produce' },
        { product: 'Вермишель', amount: 20, unit: 'g', aisle: 'grocery' },
      ],
    },
  ],
  [
    'Плов',
    'Мясное',
    {
      portionGrams: 300,
      kcal100: 150,
      recipe: [
        'Порций: 4',
        'Время: полтора часа',
        '',
        'Ингредиенты',
        '- Рис — 280 г',
        '- Курица — 400 г',
        '- Морковь — 200 г',
        '- Лук — 120 г',
        '',
        'Как готовить',
        '1. Обжарить курицу, добавить лук и морковь.',
        '2. Всыпать промытый рис, залить водой на палец выше.',
        '3. Тушить под крышкой сорок минут, не мешая.',
      ].join('\n'),
      ingredients: [
        { product: 'Рис', amount: 70, unit: 'g', aisle: 'grocery' },
        { product: 'Курица', amount: 100, unit: 'g', aisle: 'meat' },
        { product: 'Морковь', amount: 50, unit: 'g', aisle: 'produce' },
        { product: 'Лук', amount: 30, unit: 'g', aisle: 'produce' },
        { product: 'Соль', aisle: 'grocery' },
      ],
    },
  ],
  [
    'Лазанья',
    'Мясное',
    {
      portionGrams: 300,
      kcal100: 140,
      recipe: 'Фарш обжарить с томатом, сварить белый соус. Слоями: лист, фарш, соус, сыр. В духовку на сорок минут.',
    },
  ],
  ['Котлета', 'Мясное', { portionGrams: 100, kcal100: 220 }],
  ['Курица запечённая', 'Мясное', { portionGrams: 150, kcal100: 190 }],
  [
    'Треска',
    'Рыба',
    {
      portionGrams: 150,
      kcal100: 100,
      ingredients: [
        { product: 'Треска', amount: 170, unit: 'g', aisle: 'frozen' },
        { product: 'Лимон', amount: 0.25, unit: 'pcs', aisle: 'produce' },
      ],
    },
  ],
  [
    'Картофельное пюре',
    'Гарниры',
    {
      portionGrams: 200,
      kcal100: 95,
      ingredients: [
        { product: 'Картофель', amount: 220, unit: 'g', aisle: 'produce' },
        { product: 'Молоко', amount: 40, unit: 'ml', aisle: 'dairy' },
        { product: 'Сливочное масло', amount: 10, unit: 'g', aisle: 'dairy' },
      ],
    },
  ],
  [
    'Макароны',
    'Гарниры',
    { portionGrams: 200, kcal100: 150, ingredients: [{ product: 'Макароны', amount: 80, unit: 'g', aisle: 'grocery' }] },
  ],
  [
    'Салат овощной',
    'Овощи и фрукты',
    {
      portionGrams: 150,
      kcal100: 40,
      ingredients: [
        { product: 'Огурцы', amount: 70, unit: 'g', aisle: 'produce' },
        { product: 'Помидоры', amount: 70, unit: 'g', aisle: 'produce' },
        { product: 'Подсолнечное масло', amount: 10, unit: 'ml', aisle: 'grocery' },
      ],
    },
  ],
  [
    'Яблоко',
    'Овощи и фрукты',
    { portionGrams: 150, kcal100: 50, ingredients: [{ product: 'Яблоки', amount: 1, unit: 'pcs', aisle: 'produce' }] },
  ],
  ['Пирожок с капустой', 'Выпечка', { portionGrams: 80, kcal100: 250, ingredients: [] }],
  ['Шоколад', 'Сладости', { portionGrams: 25, kcal100: 540 }],
  ['Печенье', 'Сладости', { kcalPortion: 120 }],
  ['Кофе с молоком', 'Напитки', { kcalPortion: 60 }],
  ['Чай', 'Напитки', {}],
  ['Компот', 'Сладкие напитки', { portionGrams: 200, kcal100: 40 }],
  ['Кефир', null, { portionGrams: 200, kcal100: 50 }],
]

/** Что съедено в приёме: блюдо и, по желанию, поля записи. */
type Eaten = [dish: string, extra?: Pick<Intake, 'portions' | 'grams' | 'at' | 'note' | 'rating' | 'place'>]

/** Выдуманные места (Р-70): на «Кафе» видны «брать», «не брать» и блюдо без оценки. */
const COFFEE = 'Кофейня у парка'
const CANTEEN = 'Столовая на углу'

/** День еды: приёмы с блюдами. Нет приёма — в него ничего не записано. */
type Menu = Partial<Record<Meal, Eaten[]>>

/** Дни с компотом в обед. */
const COMPOT = [1, 4, 8, 12]

/**
 * Дни с рыбой на ужин. Между 10 и 24 — тринадцать дней без рыбы: в них при
 * любом дне входа целая неделя, и норма «Рыба» в ней не выполнена.
 */
const FISH = [2, 10, 24, 31]

/** Дни с пловом: раз в неделю, а потом две недели его нет — «Что приготовить» его предлагает (Р-81). */
const PILAF = [15, 22, 29]

/**
 * Меню дня `ago` дней назад. Последние две недели сладкое — выпечка,
 * сладости, компот — почти через день: в любые семь прошлых дней подряд таких
 * дней больше двух, и норма «Сладкое» в закончившейся неделе не уложилась.
 * Раньше сладкого меньше — сырники раз в четыре дня и один пирожок: в истории
 * нормы недели выходят и выполненными, и нет. Сегодня — только завтрак и перекус: обед
 * и ужин ещё впереди.
 */
function menuOf(ago: number): Menu {
  if (ago === 0) {
    return {
      breakfast: [['Овсянка', { at: '08:15' }], ['Кофе с молоком']],
      snack: [['Яблоко']],
    }
  }

  const menu: Menu = {}

  // Завтрак: обычно овсянка с кофе; в выходной ритм — сырники. День 3 — без
  // завтрака: у него отметка «Не было».
  if (ago !== 3) {
    menu.breakfast =
      ago % 4 === 2 ? [['Сырники'], ['Чай']] : ago % 5 === 4 ? [['Гречка', { grams: 150 }], ['Чай']] : [['Овсянка'], ['Кофе с молоком']]
  }

  // Обед: суп, горячее с гарниром, через день — компот.
  const soup: Eaten = ago % 2 === 0 ? ['Борщ'] : ['Куриный суп']
  const main: Eaten = ago % 3 === 0 ? ['Курица запечённая'] : ['Котлета']
  const side: Eaten = ago % 2 === 0 ? ['Картофельное пюре'] : ['Макароны']
  // День 5 — обед в столовой: борщ не удался, котлета хороша, салат без оценки.
  menu.lunch =
    ago === 5
      ? [
          ['Борщ', { portions: 0.5, rating: 2, place: CANTEEN }],
          ['Котлета', { rating: 4, place: CANTEEN }],
          ['Салат овощной', { place: CANTEEN }],
        ]
      : PILAF.includes(ago)
        ? [soup, ['Плов', ago === 22 ? {} : { rating: ago === 15 ? 5 : 4 }]]
        : [soup, main, side]
  if (COMPOT.includes(ago)) menu.lunch.push(['Компот'])

  // Ужин: рыба в свои дни; день 9 — без ужина, у него отметка.
  if (ago !== 9) {
    menu.dinner =
      FISH.includes(ago)
        ? [['Треска'], ['Салат овощной']]
        : ago % 2 === 0
          ? [['Гречка'], ['Котлета']]
          : [['Курица запечённая'], ['Салат овощной']]
  }

  // Перекус: сладкое в свои дни, в остальные — фрукт или кефир. Три раза —
  // в кофейне: чай оценён дважды из трёх.
  const sweet: Record<number, Eaten[]> = {
    1: [['Шоколад', { place: COFFEE }], ['Чай', { rating: 4, place: COFFEE }]],
    2: [['Печенье', { portions: 2, rating: 2, place: COFFEE }], ['Чай', { place: COFFEE }]],
    6: [['Пирожок с капустой', { rating: 5, place: COFFEE }], ['Чай', { rating: 5, place: COFFEE }]],
    9: [['Шоколад']],
    31: [['Пирожок с капустой']],
  }
  menu.snack = sweet[ago] ?? (ago % 3 === 0 ? [['Кефир']] : [['Яблоко']])

  return menu
}

/** Отметки «Не было»: приём без еды и причина. */
const SKIPS: readonly [ago: number, meal: Meal, reason?: string][] = [
  [3, 'breakfast', 'не успел'],
  [9, 'dinner'],
]

/**
 * Норма калорий (Р-78) под выдуманное меню: среди прошлых дней есть и «✓», и
 * «не набралось», и «больше», а дни с чаем — калорий у него нет — «не ясно».
 */
const KCAL_RULES: KcalRules = { min: 1300, max: 1500 }

/** Часы приёмов — для `updatedAt` записи, когда время не названо. */
const MEAL_TIME: Record<Meal, string> = { breakfast: '08:30', lunch: '13:15', dinner: '19:00', snack: '16:30' }

/** Выдуманные записи каждого хранилища от дня входа в демо. */
export function demo(day: DateStr): DemoData {
  const catalogAt = stamp(addDays(day, -CATALOG_AGO), '10:00')
  const catId = (name: string) => nameId('cat', name)
  const dishId = (name: string) => nameId('dish', name)

  const categories: Category[] = CATEGORIES.map(([name, group], at) => ({
    id: catId(name),
    updatedAt: catalogAt,
    name,
    order: at + 1,
    ...(group ? { group } : {}),
  }))

  const dishes: Dish[] = DISHES.map(([name, category, fields]) => ({
    id: dishId(name),
    updatedAt: catalogAt,
    name,
    ...(category ? { categoryId: catId(category) } : {}),
    ...fields,
  }))

  const templates: Template[] = [
    {
      id: ulid(Date.parse(catalogAt)),
      updatedAt: catalogAt,
      name: 'Обычный завтрак',
      meal: 'breakfast',
      items: [{ dishId: dishId('Овсянка') }, { dishId: dishId('Кофе с молоком') }],
      order: 1,
    },
  ]

  const norm = (name: string, cats: string[], rules: Pick<Norm, 'minDays' | 'maxDays'>, order: number): Norm => ({
    id: ulid(Date.parse(catalogAt)),
    updatedAt: catalogAt,
    name,
    categoryIds: cats.map(catId),
    ...rules,
    order,
  })
  const norms: Norm[] = [
    norm('Сладкое', ['Выпечка', 'Сладости', 'Сладкие напитки'], { maxDays: 2 }, 1),
    norm('Каши', ['Каши'], { minDays: 4 }, 2),
    norm('Рыба', ['Рыба'], { minDays: 1 }, 3),
  ]

  const meals: SharedRecord[] = [
    { id: MAIN_MEALS_ID, updatedAt: catalogAt, meals: [...MAIN_MEALS] },
    createKcalNorm(KCAL_RULES, addDays(day, -CATALOG_AGO), catalogAt),
    // Выбран вчера вечером: вчерашний обед с ним — до выбора, и блюдо ещё в списке недели (Р-81).
    createCook(dishId('Куриный суп'), 4, stamp(addDays(day, -1), '20:00')),
  ]

  const intake: Intake[] = []
  for (let ago = DEMO_DAYS - 1; ago >= 0; ago--) {
    const date = addDays(day, -ago)
    for (const [meal, eaten] of Object.entries(menuOf(ago)) as [Meal, Eaten[]][]) {
      for (const [name, extra] of eaten) {
        const updatedAt = stamp(date, extra?.at ?? MEAL_TIME[meal])
        intake.push({ id: ulid(Date.parse(updatedAt)), updatedAt, date, meal, dishId: dishId(name), ...extra })
      }
    }
  }

  // Месяц назад ровно в это число — кофейня: на «Сегодня» есть «В этот день» (Р-87).
  // Числа в том месяце нет — нет и записи: ядро такой срок не показывает.
  const monthAgo = `${addMonths(monthOf(day), -1)}${day.slice(7)}`
  if (isDateStr(monthAgo)) {
    const updatedAt = stamp(monthAgo, '17:10')
    intake.push({
      id: ulid(Date.parse(updatedAt)),
      updatedAt,
      date: monthAgo,
      meal: 'snack',
      dishId: dishId('Кофе с молоком'),
      rating: 5,
      place: COFFEE,
    })
  }

  const skips: Skip[] = SKIPS.map(([ago, meal, reason]) => {
    const date = addDays(day, -ago)
    const updatedAt = stamp(date, '21:00')
    return { id: ulid(Date.parse(updatedAt)), updatedAt, date, meal, ...(reason ? { reason } : {}) }
  })

  return { categories, dishes, templates, norms, intake, meals, skips }
}
