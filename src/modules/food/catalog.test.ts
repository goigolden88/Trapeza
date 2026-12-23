import { describe, expect, it } from 'vitest'
import type { Category, Dish, Intake, Template, Norm } from '../../app/model.ts'
import {
  activeCategories,
  activeDishes,
  archivedCategories,
  createCategory,
  createDish,
  createDishFromSearch,
  dishGroups,
  dishMoveNote,
  moveCategory,
  planSize,
  reconcilePlan,
  removeCategoryPlan,
  removeDishPlan,
  restoreCategory,
  type CatalogData,
} from './catalog.ts'
import { intakeKcal } from './kcal.ts'
import { cleanName, idFor, nameProblem, normName, sameName } from './names.ts'

const at = '2026-09-16T10:00:00.000Z'
const later = '2026-09-16T11:00:00.000Z'

function cat(name: string, fields: Partial<Category> = {}): Category {
  return { id: `cat:${normName(name)}`, updatedAt: at, name, order: 0, ...fields }
}

function dish(name: string, fields: Partial<Dish> = {}): Dish {
  return { id: `dish:${normName(name)}`, updatedAt: at, name, ...fields }
}

function intake(id: string, dishId: string, fields: Partial<Intake> = {}): Intake {
  return { id, updatedAt: at, date: '2026-02-03', meal: 'lunch', dishId, ...fields }
}

function data(fields: Partial<CatalogData> = {}): CatalogData {
  return { categories: [], dishes: [], templates: [], norms: [], intake: [], ...fields }
}

describe('названия и id — Р-12', () => {
  it('регистр, «ё» и лишние пробелы не в счёт', () => {
    expect(normName('  Ёжики   в  Тумане ')).toBe('ежики в тумане')
    expect(sameName('Щи ', 'щи')).toBe(true)
    expect(sameName('Мёд', 'мед')).toBe(true)
    expect(sameName('Борщ', 'Борщи')).toBe(false)
    expect(cleanName('  Суп   с  фрикадельками ')).toBe('Суп с фрикадельками')
  })

  it('свободное — из названия; занято живой переименованной — с суффиксом; надгробием — тот же id', () => {
    expect(idFor([], 'dish', 'Борщ', 'x')).toBe('dish:борщ')
    const renamed = dish('Щи', { id: 'dish:борщ' })
    expect(idFor([renamed], 'dish', 'Борщ', 'x')).toBe('dish:борщ:x')
    expect(idFor([{ ...renamed, deleted: true }], 'dish', 'Борщ', 'x')).toBe('dish:борщ')
    expect(idFor([], 'cat', 'Каши', 'x')).toBe('cat:каши')
  })

  it('пустое, двойник и двойник в архиве — разные причины; своё прежнее название не мешает', () => {
    const list = [dish('Борщ'), dish('Кисель', { archived: true }), dish('Плов', { deleted: true })]
    expect(nameProblem(list, '   ')).toBe('empty')
    expect(nameProblem(list, 'борщ')).toBe('duplicate')
    expect(nameProblem(list, 'КИСЕЛЬ')).toBe('archived')
    expect(nameProblem(list, 'Плов')).toBeNull()
    expect(nameProblem(list, 'Борщ', 'dish:борщ')).toBeNull()
  })
})

describe('порядок и архив', () => {
  const list = [
    cat('Супы', { order: 2 }),
    cat('Каши', { order: 0 }),
    cat('Компот', { order: 1, archived: true }),
    cat('Плов', { order: 3, deleted: true }),
    cat('Салаты', { order: 2 }),
  ]

  it('категории по порядку, при равном — по названию; архив отдельно; удалённых нет', () => {
    expect(activeCategories(list).map((each) => each.name)).toEqual(['Каши', 'Салаты', 'Супы'])
    expect(archivedCategories(list).map((each) => each.name)).toEqual(['Компот'])
  })

  it('блюда — по названию, без архива и удалённых', () => {
    const dishes = [dish('Щи'), dish('Борщ'), dish('Кисель', { archived: true }), dish('Акрошка', { deleted: true })]
    expect(activeDishes(dishes).map((each) => each.name)).toEqual(['Борщ', 'Щи'])
  })

  it('новая и возвращённая из архива — в конец; группа без пробелов, пустая не пишется', () => {
    const created = createCategory(list, '  Мясное ', 'x', ' Мясное+Рыбное ')
    expect(created).toMatchObject({ id: 'cat:мясное', name: 'Мясное', order: 3, group: 'Мясное+Рыбное' })
    expect(createCategory(list, 'Рыба', 'x', '  ')).not.toHaveProperty('group')
    expect(restoreCategory(list, cat('Компот', { order: 1, archived: true }))).toMatchObject({ archived: false, order: 3 })
  })

  it('новое блюдо — только заданные поля', () => {
    const created = createDish([], ' Борщ ', 'x', { categoryId: 'cat:супы', kcal100: 50 })
    expect(created).toMatchObject({ id: 'dish:борщ', name: 'Борщ', categoryId: 'cat:супы', kcal100: 50 })
    expect(created).not.toHaveProperty('portionGrams')
  })

  it('сдвиг пересчитывает порядок подряд и отдаёт только изменённые; сдвигать некуда — пусто', () => {
    const moved = moveCategory(list, 'cat:супы', -1)
    // Салаты уже стоят на 2 — их не пишем.
    expect(moved.map((each) => [each.name, each.order])).toEqual([['Супы', 1]])
    const gaps = [cat('А', { order: 5 }), cat('Б', { order: 9 })]
    expect(moveCategory(gaps, 'cat:б', -1).map((each) => [each.name, each.order])).toEqual([
      ['Б', 0],
      ['А', 1],
    ])
    expect(moveCategory(list, 'cat:каши', -1)).toEqual([])
    expect(moveCategory(list, 'cat:нет', 1)).toEqual([])
  })
})

describe('группы на «Блюдах» — Р-15, Р-64', () => {
  const names = (groups: ReturnType<typeof dishGroups>) =>
    groups.map((group) => [group.name, group.categories.map((each) => each.category.name)])

  it('группы — по первой категории, внутри — по порядку; без группы — в конце', () => {
    const categories = [
      cat('Компоты', { order: 0, group: 'Напитки' }),
      cat('Каши', { order: 1 }),
      cat('Супы обычные', { order: 2, group: 'Супы' }),
      cat('Чай', { order: 3, group: 'Напитки' }),
      cat('Супы особые', { order: 4, group: 'Супы' }),
    ]
    const dishes = [
      dish('Компот', { categoryId: 'cat:компоты' }),
      dish('Овсянка', { categoryId: 'cat:каши' }),
      dish('Борщ', { categoryId: 'cat:супы обычные' }),
      dish('Зелёный', { categoryId: 'cat:чай' }),
      dish('Уха', { categoryId: 'cat:супы особые' }),
      dish('Хлеб'),
    ]
    const groups = dishGroups(categories, dishes)
    expect(names(groups)).toEqual([
      ['Напитки', ['Компоты', 'Чай']],
      ['Супы', ['Супы обычные', 'Супы особые']],
      [null, ['Каши']],
    ])
    expect(groups[0]?.categories[0]?.dishes.map((each) => each.name)).toEqual(['Компот'])
  })

  it('группа разным написанием — одна, заголовок — у первой категории', () => {
    const categories = [
      cat('Супы особые', { order: 1, group: 'супы ' }),
      cat('Супы обычные', { order: 0, group: 'Супы' }),
      cat('Щи', { order: 2, group: 'СУПЫ' }),
    ]
    const dishes = [
      dish('Уха', { categoryId: 'cat:супы особые' }),
      dish('Борщ', { categoryId: 'cat:супы обычные' }),
      dish('Кислые', { categoryId: 'cat:щи' }),
    ]
    expect(names(dishGroups(categories, dishes))).toEqual([['Супы', ['Супы обычные', 'Супы особые', 'Щи']]])
  })

  it('архивная категория с блюдами — в своей группе; удалённой нет; пустая категория и группа не показываются', () => {
    const categories = [
      cat('Каши', { order: 0, group: 'Завтраки', archived: true }),
      cat('Сырники', { order: 1, group: 'Завтраки', deleted: true }),
      cat('Торты', { order: 2, group: 'Сладкое' }),
      cat('Конфеты', { order: 3, group: 'Сладкое' }),
      cat('Хлеб', { order: 4 }),
    ]
    const dishes = [
      dish('Овсянка', { categoryId: 'cat:каши' }),
      dish('Сырник', { categoryId: 'cat:сырники' }),
    ]
    expect(names(dishGroups(categories, dishes))).toEqual([['Завтраки', ['Каши']]])
    expect(dishGroups(categories, [])).toEqual([])
  })
})

describe('удаление с переносом — Р-12', () => {
  const soups = cat('Супы')
  const hot = cat('Горячее', { order: 1 })
  const borsch = dish('Борщ', { categoryId: soups.id })
  const shchi = dish('Щи', { categoryId: soups.id })

  it('пустая категория — просто надгробие', () => {
    const plan = removeCategoryPlan(data({ categories: [soups, hot] }), hot.id, null)
    expect(plan?.categories).toEqual([{ ...hot, deleted: true }])
    expect(planSize(plan!)).toBe(1)
  })

  it('категория с блюдами или нормами без переноса — нельзя', () => {
    expect(removeCategoryPlan(data({ categories: [soups], dishes: [borsch] }), soups.id, null)).toBeNull()
    const norm: Norm = { id: 'n1', updatedAt: at, name: 'Суп', categoryIds: [soups.id], order: 0 }
    expect(removeCategoryPlan(data({ categories: [soups], norms: [norm] }), soups.id, null)).toBeNull()
    expect(removeCategoryPlan(data({ categories: [soups], dishes: [borsch] }), soups.id, soups.id)).toBeNull()
  })

  it('перенос категории: блюда и нормы переходят, повтор в норме снимается, надгробие помнит куда', () => {
    const norm: Norm = { id: 'n1', updatedAt: at, name: 'Горячее', categoryIds: [hot.id, soups.id], order: 0 }
    const plan = removeCategoryPlan(data({ categories: [soups, hot], dishes: [borsch], norms: [norm] }), soups.id, hot.id)
    expect(plan?.categories).toEqual([{ ...soups, deleted: true, movedTo: hot.id }])
    expect(plan?.dishes).toEqual([{ ...borsch, categoryId: hot.id }])
    expect(plan?.norms).toEqual([{ ...norm, categoryIds: [hot.id] }])
  })

  it('блюдо с записями без переноса — нельзя; с переносом — записи и шаблоны переходят без дублей', () => {
    const record = intake('i1', borsch.id)
    const template: Template = {
      id: 't1',
      updatedAt: at,
      name: 'Обед',
      meal: 'lunch',
      items: [{ dishId: borsch.id }, { dishId: shchi.id, portions: 2 }],
      order: 0,
    }
    const both = data({ dishes: [borsch, shchi], intake: [record], templates: [template] })
    expect(removeDishPlan(both, borsch.id, null)).toBeNull()

    const plan = removeDishPlan(both, borsch.id, shchi.id)
    expect(plan?.dishes).toEqual([{ ...borsch, deleted: true, movedTo: shchi.id }])
    expect(plan?.intake).toEqual([{ ...record, dishId: shchi.id }])
    expect(plan?.templates).toEqual([{ ...template, items: [{ dishId: shchi.id }] }])
  })

  it('удалять нечего — удалённое или неизвестное', () => {
    expect(removeDishPlan(data({ dishes: [{ ...borsch, deleted: true }] }), borsch.id, null)).toBeNull()
    expect(removeDishPlan(data(), 'dish:нет', null)).toBeNull()
  })
})

describe('перенос дополняет пустое — Р-73', () => {
  const ingredients = [{ product: 'Свёкла', amount: 100, unit: 'g' as const }]
  const full = dish('Борщ', { categoryId: 'cat:супы', portionGrams: 350, kcal100: 50, recipe: 'Порций: 4', ingredients })
  /** Остающееся блюдо из плана; не менялось — нет. */
  const kept = (from: Dish, to: Dish) =>
    removeDishPlan(data({ dishes: [from, to] }), from.id, to.id)?.dishes.find((each) => each.id === to.id)

  it('пустое блюдо получает всё, сливаемое уходит надгробием, запись не теряет калорий', () => {
    const empty = dish('Щи')
    const plan = removeDishPlan(data({ dishes: [full, empty], intake: [intake('i1', full.id)] }), full.id, empty.id)
    const target = { ...full, id: empty.id, name: 'Щи' }
    expect(plan?.dishes).toEqual([{ ...full, deleted: true, movedTo: empty.id }, target])
    expect(intakeKcal(plan!.intake[0]!, plan!.dishes[1])).toBe(175)
  })

  it.each([
    ['категория', { categoryId: 'cat:каши' }],
    ['порция', { portionGrams: 200 }],
    ['рецепт', { recipe: 'Свой рецепт' }],
    ['состав', { ingredients: [{ product: 'Капуста' }] }],
    ['пустой состав — «не готовится дома»', { ingredients: [] }],
  ] satisfies [string, Partial<Dish>][])('%s: своё не трогается, остальное дополняется', (_, own) => {
    expect(kept(full, dish('Щи', own))).toEqual({ ...full, id: 'dish:щи', name: 'Щи', ...own })
  })

  it('калории — парой: есть хоть одно из двух — второе не берётся', () => {
    const both = { ...full, kcalPortion: 180 }
    expect(kept(both, dish('Щи'))).toMatchObject({ kcal100: 50, kcalPortion: 180 })
    const portion = kept(both, dish('Щи', { kcalPortion: 90 }))
    expect(portion?.kcalPortion).toBe(90)
    expect(portion).not.toHaveProperty('kcal100')
    const hundred = kept(both, dish('Щи', { kcal100: 0 }))
    expect(hundred?.kcal100).toBe(0)
    expect(hundred).not.toHaveProperty('kcalPortion')
  })

  it('состав `[]` сливаемого — заполнен и переходит; пустая строка рецепта — пусто', () => {
    expect(kept(dish('Шаурма', { ingredients: [] }), dish('Щи'))?.ingredients).toEqual([])
    expect(kept(full, dish('Щи', { recipe: ' ' }))?.recipe).toBe('Порций: 4')
  })

  it('архив не переходит; дополнять нечем — в плане только надгробие', () => {
    expect(kept({ ...full, archived: true }, dish('Щи'))).not.toHaveProperty('archived')
    expect(kept(dish('Борщ', { archived: true }), dish('Щи'))).toBeUndefined()
    expect(kept(full, { ...full, id: 'dish:щи', name: 'Щи' })).toBeUndefined()
  })
})

describe('строка под «куда перенести» — Р-73', () => {
  const borsch = dish('Борщ', { portionGrams: 300, kcal100: 50, recipe: 'Порций: 4', ingredients: [] })
  const note = (to: Dish, from: Dish = borsch, records: Intake[] = [intake('i1', from.id)]) =>
    dishMoveNote(data({ dishes: [from, to], intake: records }), from.id, to.id)

  it('перечисляет, что перейдёт, — в порядке полей', () => {
    expect(note(dish('Щи', { portionGrams: 300, kcal100: 50 }))).toBe('В «Щи» перейдут рецепт и состав — там пусто.')
    expect(note(dish('Щи'))).toBe('В «Щи» перейдут порция, калории, рецепт и состав — там пусто.')
  })

  it('одно поле — «перейдёт», одни калории — «перейдут»', () => {
    expect(note(dish('Щи', { portionGrams: 300, kcal100: 50, ingredients: [] }))).toBe('В «Щи» перейдёт рецепт — там пусто.')
    expect(note(dish('Чай'), dish('Кофе', { kcalPortion: 60 }))).toBe('В «Чай» перейдут калории — там пусто.')
  })

  it('записи посчитаются иначе — сказано; только по переезжающим живым', () => {
    const other = dish('Щи', { ...borsch, id: 'dish:щи', name: 'Щи', kcal100: 40 })
    expect(note(other)).toBe('Калории прошлых записей — по блюду «Щи».')
    expect(note(other, borsch, [intake('i1', borsch.id, { deleted: true }), intake('i2', other.id)])).toBe('')
    expect(note(dish('Щи', { portionGrams: 300, kcal100: 40 }))).toBe(
      'В «Щи» перейдут рецепт и состав — там пусто. Калории прошлых записей — по блюду «Щи».',
    )
  })

  it('переходить нечему, блюдо не выбрано или то же самое — строки нет', () => {
    expect(note({ ...borsch, id: 'dish:щи', name: 'Щи' })).toBe('')
    expect(dishMoveNote(data({ dishes: [borsch] }), borsch.id, '')).toBe('')
    expect(dishMoveNote(data({ dishes: [borsch] }), borsch.id, borsch.id)).toBe('')
  })
})

describe('новое блюдо из поиска — Р-73', () => {
  it('id — название с хвостом: двойник с сервера не затрётся по id', () => {
    const created = createDishFromSearch([], ' Борщ ', '01J')
    expect(created).toMatchObject({ id: 'dish:борщ:01J', name: 'Борщ' })
    expect(Object.keys(created).sort()).toEqual(['id', 'name', 'updatedAt'])
  })

  it('надгробие с этим названием оживает с прежним id — и свой, и с хвостом; чужое — нет', () => {
    const base = dish('Борщ', { deleted: true, movedTo: 'dish:щи', recipe: 'Старый' })
    const tail = dish('борщ', { id: 'dish:борщ:01A', deleted: true })
    const revived = createDishFromSearch([tail, base], 'Борщ', '01J')
    expect(revived).toMatchObject({ id: 'dish:борщ', name: 'Борщ' })
    expect(revived).not.toHaveProperty('deleted')
    expect(revived).not.toHaveProperty('movedTo')
    expect(createDishFromSearch([tail], 'Борщ', '01J').id).toBe('dish:борщ:01A')
    expect(createDishFromSearch([dish('Щи', { deleted: true })], 'Борщ', '01J').id).toBe('dish:борщ:01J')
  })

  it('пустой «Борщ» из поиска и полный с сервера: остаётся один, полный, запись дня — у него', () => {
    const full = dish('Борщ', { portionGrams: 350, kcal100: 50, recipe: 'Порций: 4' })
    const fresh = { ...createDishFromSearch([], 'борщ', '01J'), updatedAt: later }
    const plan = reconcilePlan(data({ dishes: [fresh, full], intake: [intake('i1', fresh.id)] }))
    expect(plan.dishes).toEqual([{ ...fresh, deleted: true, movedTo: full.id }])
    expect(plan.intake).toEqual([intake('i1', full.id)])
  })
})

describe('слияние одноимённых — Р-12', () => {
  it('ничего одноимённого и надгробий с переносом — план пуст', () => {
    const plan = reconcilePlan(data({ categories: [cat('Супы')], dishes: [dish('Борщ')], intake: [intake('i1', 'dish:борщ')] }))
    expect(planSize(plan)).toBe(0)
  })

  it('два «Борща» с двух устройств: остаётся id из названия, содержимое — поздней правки, чего в ней нет — от ранней, записи переходят', () => {
    const phone = dish('Борщ', { kcal100: 50, portionGrams: 300 })
    const desktop = dish('борщ ', { id: 'dish:борщ:01J', updatedAt: later, kcal100: 60, categoryId: 'cat:супы' })
    const record = intake('i1', desktop.id)
    const plan = reconcilePlan(data({ categories: [cat('Супы')], dishes: [phone, desktop], intake: [record] }))

    expect(plan.dishes).toContainEqual({ ...phone, name: 'борщ ', kcal100: 60, categoryId: 'cat:супы', portionGrams: 300 })
    expect(plan.dishes).toContainEqual({ ...desktop, deleted: true, movedTo: phone.id })
    expect(plan.intake).toEqual([{ ...record, dishId: phone.id }])
  })

  it('без id из названия остаётся наименьший — на обоих устройствах один и тот же', () => {
    const a = cat('Каши', { id: 'cat:крупы:02', updatedAt: later })
    const b = cat('каши', { id: 'cat:крупы:01' })
    const plan = reconcilePlan(data({ categories: [a, b] }))
    expect(plan.categories).toContainEqual({ ...a, deleted: true, movedTo: b.id })
    expect(plan.categories).toContainEqual({ ...b, name: 'Каши', updatedAt: at })
  })

  it('встречное переименование: «Щи» стали «Борщом» на одном устройстве, «Борщ» заведён на другом', () => {
    const renamed = dish('Борщ', { id: 'dish:щи', updatedAt: later })
    const fresh = dish('Борщ')
    const plan = reconcilePlan(data({ dishes: [renamed, fresh], intake: [intake('i1', 'dish:щи'), intake('i2', 'dish:борщ')] }))
    expect(plan.dishes).toContainEqual({ ...renamed, deleted: true, movedTo: 'dish:борщ' })
    expect(plan.intake.map((each) => [each.id, each.dishId])).toEqual([['i1', 'dish:борщ']])
  })

  it('слияние категорий доезжает до блюд и норм, повтор в норме снимается', () => {
    const a = cat('Сладости')
    const b = cat('сладости', { id: 'cat:сладкое', updatedAt: later, group: 'Пироги и сладости' })
    const cake = dish('Торт', { categoryId: b.id })
    const norm: Norm = { id: 'n1', updatedAt: at, name: 'Сладкое', categoryIds: [a.id, b.id], order: 0 }
    const plan = reconcilePlan(data({ categories: [a, b], dishes: [cake], norms: [norm] }))
    expect(plan.categories).toContainEqual({ ...a, name: 'сладости', group: 'Пироги и сладости' })
    expect(plan.dishes).toEqual([{ ...cake, categoryId: a.id }])
    expect(plan.norms).toEqual([{ ...norm, categoryIds: [a.id] }])
  })

  it('слитое блюдо и перенос его категории — одной записью в плане', () => {
    const oldCat = { ...cat('Первое'), deleted: true, movedTo: 'cat:супы' }
    const a = dish('Борщ', { categoryId: 'cat:первое' })
    const b = dish('борщ', { id: 'dish:борщ:01', updatedAt: later, categoryId: 'cat:первое', kcal100: 55 })
    const plan = reconcilePlan(data({ categories: [oldCat, cat('Супы')], dishes: [a, b] }))
    const kept = plan.dishes.filter((each) => each.id === a.id)
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ categoryId: 'cat:супы', kcal100: 55, name: 'борщ' })
  })

  it('запись, приехавшая к надгробию позже, уходит по цепочке; кольцо и мёртвый конец не трогаются', () => {
    const tombA = { ...dish('Щи'), deleted: true, movedTo: 'dish:борщ' }
    const tombB = { ...dish('Борщ'), deleted: true, movedTo: 'dish:солянка' }
    const live = dish('Солянка')
    const chain = reconcilePlan(data({ dishes: [tombA, tombB, live], intake: [intake('i1', 'dish:щи')] }))
    expect(chain.intake).toEqual([intake('i1', 'dish:солянка')])

    const ring = [
      { ...dish('Щи'), deleted: true, movedTo: 'dish:борщ' },
      { ...dish('Борщ'), deleted: true, movedTo: 'dish:щи' },
    ]
    expect(planSize(reconcilePlan(data({ dishes: ring, intake: [intake('i1', 'dish:щи')] })))).toBe(0)

    const dead = [{ ...dish('Щи'), deleted: true, movedTo: 'dish:нет' }]
    expect(planSize(reconcilePlan(data({ dishes: dead, intake: [intake('i1', 'dish:щи')] })))).toBe(0)
  })

  it('шаблон: переехавшее блюдо, уже стоящее в шаблоне, второй раз не ставится', () => {
    const tomb = { ...dish('Щи'), deleted: true, movedTo: 'dish:борщ' }
    const template: Template = {
      id: 't1',
      updatedAt: at,
      name: 'Обед',
      meal: 'lunch',
      items: [{ dishId: 'dish:борщ' }, { dishId: 'dish:щи' }],
      order: 0,
    }
    const plan = reconcilePlan(data({ dishes: [tomb, dish('Борщ')], templates: [template] }))
    expect(plan.templates).toEqual([{ ...template, items: [{ dishId: 'dish:борщ' }] }])
  })

  it('шаблон дня: повтор — только в том же приёме; одно блюдо в обеде и ужине остаётся — Р-28', () => {
    const tomb = { ...dish('Щи'), deleted: true, movedTo: 'dish:борщ' }
    const template: Template = {
      id: 't2',
      updatedAt: at,
      name: 'День',
      items: [
        { meal: 'lunch', dishId: 'dish:борщ' },
        { meal: 'lunch', dishId: 'dish:щи' },
        { meal: 'dinner', dishId: 'dish:щи', portions: 2 },
      ],
      order: 0,
    }
    const plan = reconcilePlan(data({ dishes: [tomb, dish('Борщ')], templates: [template] }))
    expect(plan.templates).toEqual([
      {
        ...template,
        items: [
          { meal: 'lunch', dishId: 'dish:борщ' },
          { meal: 'dinner', dishId: 'dish:борщ', portions: 2 },
        ],
      },
    ])
  })

  it('архив поздней правки переходит к оставшейся; снятый архив снимается', () => {
    const a = dish('Кисель', { archived: true })
    const b = dish('кисель', { id: 'dish:кисель:01', updatedAt: later })
    const plan = reconcilePlan(data({ dishes: [a, b] }))
    expect(plan.dishes.find((each) => each.id === a.id)).not.toHaveProperty('archived')
  })

  it('состав — содержимое блюда: переходит к оставшейся, как рецепт (Р-66)', () => {
    const ingredients = [{ product: 'Свёкла', amount: 100, unit: 'g' as const, aisle: 'produce' as const }]
    const a = dish('Борщ')
    const b = dish('борщ', { id: 'dish:борщ:01', updatedAt: later, recipe: 'Порций: 4', ingredients })
    const plan = reconcilePlan(data({ dishes: [a, b] }))
    expect(plan.dishes).toContainEqual({ ...a, name: 'борщ', recipe: 'Порций: 4', ingredients })
    expect(plan.dishes).toContainEqual({ ...b, deleted: true, movedTo: a.id })
  })

  it('пустой состав `[]` поздней правки тоже переходит: «не готовится дома» — заполнено', () => {
    const a = dish('Шаурма', { ingredients: [{ product: 'Лаваш' }] })
    const b = dish('шаурма', { id: 'dish:шаурма:01', updatedAt: later, ingredients: [] })
    const plan = reconcilePlan(data({ dishes: [a, b] }))
    expect(plan.dishes.find((each) => each.id === a.id)?.ingredients).toEqual([])
  })
})

describe('одноимённые: пустое дополняется из заполненного — Р-73', () => {
  const latest = '2026-09-16T12:00:00.000Z'
  const ingredients = [{ product: 'Свёкла', amount: 100, unit: 'g' as const }]
  const full = dish('Борщ', { categoryId: 'cat:супы', portionGrams: 350, kcal100: 50, recipe: 'Порций: 4', ingredients })

  /** План применён: что лежит в базе после прохода. */
  const applied = (dishes: Dish[]) => {
    const written = new Map(reconcilePlan(data({ dishes })).dishes.map((each) => [each.id, each]))
    return dishes.map((each) => written.get(each.id) ?? each)
  }
  const live = (dishes: Dish[]) => applied(dishes).filter((each) => !each.deleted)

  it('пустой поздний и полный ранний: всё на месте, название пустышки не побеждает', () => {
    const empty = dish('борщ', { id: 'dish:борщ:01', updatedAt: later })
    expect(live([full, empty])).toEqual([full])
    // Остаётся id пустышки — содержимое всё равно полного.
    const tail = { ...full, id: 'dish:борщ:02' }
    expect(live([tail, empty])).toEqual([{ ...full, id: empty.id, updatedAt: later }])
  })

  it('трое: каждое поле — от самой поздней, где оно есть; порядок списка не важен; второй проход пуст', () => {
    const middle = dish('БОРЩ', { id: 'dish:борщ:01', updatedAt: later, kcalPortion: 200, recipe: 'Порций: 6' })
    const last = dish('борщ', { id: 'dish:борщ:02', updatedAt: latest, portionGrams: 300 })
    const { kcal100: _, ...rest } = full
    const expected = { ...rest, name: 'борщ', portionGrams: 300, kcalPortion: 200, recipe: 'Порций: 6' }
    for (const list of [
      [full, middle, last],
      [last, middle, full],
      [middle, last, full],
    ]) {
      expect(live(list)).toEqual([expected])
      expect(planSize(reconcilePlan(data({ dishes: applied(list) })))).toBe(0)
    }
  })

  it('правки в одно время: обратный порядок списка даёт то же', () => {
    const a = dish('Борщ', { id: 'dish:борщ:01', recipe: 'Первый' })
    const b = dish('борщ', { id: 'dish:борщ:02', recipe: 'Второй', portionGrams: 300 })
    expect(live([a, b])).toEqual([{ ...a, portionGrams: 300 }])
    expect(live([b, a])).toEqual(live([a, b]))
  })

  it('полный в архиве и пустой новый — содержимое переходит, в архив не уходит', () => {
    const fresh = dish('борщ', { id: 'dish:борщ:01', updatedAt: later })
    expect(live([{ ...full, archived: true }, fresh])).toEqual([full])
  })

  it('состав `[]` поздней правки не дополняется', () => {
    const cafe = dish('борщ', { id: 'dish:борщ:01', updatedAt: later, ingredients: [] })
    expect(live([full, cafe])[0]).toMatchObject({ name: 'борщ', ingredients: [], recipe: 'Порций: 4' })
  })

  it('все пустые — название поздней; категории сливаются как раньше, группа ранней не берётся', () => {
    expect(live([dish('Борщ'), dish('борщ', { id: 'dish:борщ:01', updatedAt: later })])).toEqual([dish('борщ')])
    const a = cat('Супы', { group: 'Первое' })
    const b = cat('супы', { id: 'cat:супы:01', updatedAt: later })
    const kept = reconcilePlan(data({ categories: [a, b] })).categories.find((each) => each.id === a.id)
    expect(kept?.name).toBe('супы')
    expect(kept).not.toHaveProperty('group')
  })
})
