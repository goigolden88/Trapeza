import { describe, expect, it } from 'vitest'
import type { Dish, Intake, KcalNorm, MainMeals, Meal } from '../../app/model.ts'
import { sumKcal, type KcalSum } from './kcal.ts'
import {
  createKcalNorm,
  editKcalNorm,
  kcalBasisText,
  kcalInput,
  kcalNormOn,
  kcalNumberText,
  kcalOutcome,
  kcalProgress,
  kcalRulesText,
  kcalStateText,
  kcalUnknown,
  readKcalNorm,
  type KcalInput,
  type KcalRules,
} from './kcalNorm.ts'
import { MAIN_MEALS, MAIN_MEALS_ID, readMainMeals, skippedKeys, withMainMeal } from './skips.ts'
import { missedMeals } from './usual.ts'

const at = '2026-12-23T10:00:00.000Z'
const later = '2026-12-23T12:00:00.000Z'
const DAY = '2026-12-22'

/** Разряды и «ккал» — через неразрывные пробелы: сравнивается смысл. */
const flat = (text: string) => text.replace(/\s/g, ' ')

const sum = (kcal: number, counted: number, total = counted): KcalSum => ({ kcal, counted, total })
const today = (value: KcalSum) => ({ sum: value, missed: [], past: false })
const past = (value: KcalSum, missed: Meal[] = []) => ({ sum: value, missed, past: true })

/** «число | рядом» — как в таблице задачи. */
function seen(rules: KcalRules, day: ReturnType<typeof past>): string {
  return flat(`${kcalNumberText(rules, day.sum, day.past)} | ${kcalStateText(rules, day)}`)
}

const MIN: KcalRules = { min: 2000 }
const MAX: KcalRules = { max: 2200 }
const BOTH: KcalRules = { min: 1800, max: 2200 }

describe('блок «Калории»: сегодня', () => {
  it('не меньше: сколько ещё, потом «✓ набрано»', () => {
    expect(seen(MIN, today(sum(1450, 5, 7)))).toBe('1 450 из 2 000 ккал | ещё 550')
    expect(seen(MIN, today(sum(2000, 5)))).toBe('2 000 из 2 000 ккал | ✓ набрано')
    expect(seen(MIN, today(sum(2600, 5)))).toBe('2 600 из 2 000 ккал | ✓ набрано')
  })

  it('не больше: сколько до предела; ✓ сегодня не бывает, даже когда известно всё', () => {
    expect(seen(MAX, today(sum(1450, 5)))).toBe('1 450 ккал при пределе 2 200 | до предела 750')
    expect(kcalOutcome(MAX, today(sum(1450, 5)))).toBe('open')
  })

  it('оба: ниже — сколько ещё и до предела, внутри — «в границах»; ✓ — только завтра', () => {
    expect(seen(BOTH, today(sum(1450, 5)))).toBe('1 450 ккал при норме 1 800–2 200 | ещё 350, до предела 750')
    expect(seen(BOTH, today(sum(1900, 5)))).toBe('1 900 ккал при норме 1 800–2 200 | в границах, до предела 300')
    expect(kcalOutcome(BOTH, today(sum(1900, 5)))).toBe('open')
  })

  it('больше предела — сразу, при любых неизвестных', () => {
    expect(seen(MAX, today(sum(2320, 3, 7)))).toBe('2 320 ккал при пределе 2 200 | больше на 120')
    expect(seen(BOTH, today(sum(2320, 3, 7)))).toBe('2 320 ккал при пределе 2 200 | больше на 120')
    expect(kcalOutcome(MAX, today(sum(2200, 3)))).toBe('open')
  })
})

describe('блок «Калории»: прошлый день', () => {
  it('известно всё — «✓» или «не набралось»', () => {
    expect(seen(MIN, past(sum(2100, 6)))).toBe('2 100 из 2 000 ккал | ✓')
    expect(seen(MIN, past(sum(1450, 6)))).toBe('1 450 из 2 000 ккал | не набралось 550')
    expect(seen(MAX, past(sum(1450, 6)))).toBe('1 450 ккал при пределе 2 200 | ✓')
    expect(seen(BOTH, past(sum(1900, 6)))).toBe('1 900 ккал при норме 1 800–2 200 | ✓')
    expect(seen(BOTH, past(sum(1450, 6)))).toBe('1 450 ккал при норме 1 800–2 200 | не набралось 350')
  })

  it('больше предела — и при неполных данных', () => {
    expect(seen(MAX, past(sum(2320, 3, 7), ['dinner']))).toBe('2 320 ккал при пределе 2 200 | больше на 120')
  })

  it('«не меньше» выполнена при неизвестных и пропусках: больше данных её не отменит', () => {
    expect(seen(MIN, past(sum(2100, 3, 7), ['dinner']))).toBe('2 100 из 2 000 ккал | ✓')
    // Тот же день против «от и до» — не ясен: неизвестное могло увести за предел.
    expect(kcalOutcome(BOTH, past(sum(2100, 3, 7)))).toBe('open')
  })

  it('не ясно — и почему', () => {
    expect(seen(MIN, past(sum(1450, 5, 7), ['dinner']))).toBe(
      '1 450 из 2 000 ккал | не ясно: у 2 записей калории не известны, ужин не записан',
    )
    expect(seen(MAX, past(sum(1450, 6, 7)))).toBe('1 450 ккал при пределе 2 200 | не ясно: у 1 записи калории не известны')
    expect(seen(MAX, past(sum(1450, 6), ['lunch', 'dinner']))).toBe(
      '1 450 ккал при пределе 2 200 | не ясно: обед и ужин не записаны',
    )
    expect(kcalStateText(MAX, past(sum(90, 1), ['breakfast', 'lunch', 'dinner']))).toBe(
      'не ясно: завтрак, обед и ужин не записаны',
    )
  })
})

describe('пустой день и незнакомые калории', () => {
  it('записей нет — норма и «записей пока нет», у прошлого — без приговора', () => {
    expect(seen(MIN, today(sum(0, 0)))).toBe('норма 2 000 ккал, записей пока нет | ')
    expect(seen(MAX, today(sum(0, 0)))).toBe('предел 2 200 ккал, записей пока нет | ')
    expect(seen(BOTH, past(sum(0, 0), ['breakfast', 'lunch', 'dinner']))).toBe('норма 1 800–2 200 ккал, записей нет | ')
    expect(kcalOutcome(MAX, past(sum(0, 0)))).toBe('empty')
  })

  it('не известны ни у одной — так и сказано, «0 из 2 000» нет', () => {
    expect(seen(MIN, today(sum(0, 0, 4)))).toBe('калории не известны ни у одной из 4 записей | норма 2 000 ккал')
    expect(seen(MAX, past(sum(0, 0, 4)))).toBe('калории не известны ни у одной из 4 записей | предел 2 200 ккал — не ясно')
    expect(seen(MIN, past(sum(0, 0, 1), ['dinner']))).toBe(
      'калории не известны ни у одной из 1 записи | норма 2 000 ккал — не ясно: ужин не записан',
    )
    expect(kcalBasisText(sum(0, 0, 4))).toBe('')
  })

  it('калории известны и равны нулю — это ноль, а не «не известны»', () => {
    expect(seen(MIN, today(sum(0, 1)))).toBe('0 из 2 000 ккал | ещё 2 000')
  })

  it('основание — по скольким из скольких', () => {
    expect(kcalBasisText(sum(1450, 5, 7))).toBe('по 5 из 7 записей')
    expect(kcalBasisText(sum(80, 1))).toBe('по 1 из 1 записи')
  })
})

describe('округление — сравнивается то, что на экране', () => {
  it('1 999,6 — это 2 000: набрано; 2 200,4 — это 2 200: не больше', () => {
    expect(seen(MIN, today(sum(1999.6, 5)))).toBe('2 000 из 2 000 ккал | ✓ набрано')
    expect(seen(MIN, today(sum(1999.4, 5)))).toBe('1 999 из 2 000 ккал | ещё 1')
    expect(seen(MAX, past(sum(2200.4, 5)))).toBe('2 200 ккал при пределе 2 200 | ✓')
    expect(seen(MAX, past(sum(2200.6, 5)))).toBe('2 201 ккал при пределе 2 200 | больше на 1')
  })

  it('полоска: до предела, а без него — до «не меньше»; дальше полной не идёт', () => {
    expect(kcalProgress(MIN, sum(500, 1))).toBe(0.25)
    expect(kcalProgress(BOTH, sum(1100, 1))).toBe(0.5)
    expect(kcalProgress(MAX, sum(5000, 1))).toBe(1)
  })
})

describe('день из записей', () => {
  const dish = (id: string, fields: Partial<Dish> = {}): Dish => ({ id, updatedAt: at, name: id, ...fields })
  let seq = 0
  const record = (dishId: string, meal: Meal, fields: Partial<Intake> = {}): Intake => ({
    id: `i${++seq}`,
    updatedAt: at,
    date: DAY,
    meal,
    dishId,
    ...fields,
  })
  const dishes = new Map(
    [
      dish('каша', { kcalPortion: 700 }),
      dish('чай'),
      dish('печенье', { kcalPortion: 120 }),
      dish('старое', { deleted: true }),
    ].map((each) => [each.id, each]),
  )

  it('пропущенный обед — не ясно; отмечен «Не было» — ясно', () => {
    const intake = [record('каша', 'breakfast'), record('каша', 'dinner')]
    const outcome = (skips: Parameters<typeof skippedKeys>[0]) =>
      kcalStateText(MIN, past(sumKcal(intake, dishes), missedMeals(intake, DAY, MAIN_MEALS, skippedKeys(skips, intake))))
    expect(outcome([])).toBe('не ясно: обед не записан')
    expect(outcome([{ id: 's', updatedAt: at, date: DAY, meal: 'lunch' }])).toBe('не набралось 600')
  })

  it('запись в граммах без калорийности на 100 г — неизвестная, блюдо названо', () => {
    const intake = [record('каша', 'breakfast'), record('печенье', 'snack', { grams: 40 }), record('печенье', 'snack')]
    expect(sumKcal(intake, dishes)).toEqual({ kcal: 820, counted: 2, total: 3 })
    expect(kcalUnknown(intake, dishes).dishes.map((each) => each.name)).toEqual(['печенье'])
  })

  it('незнакомые блюда — по одному разу; удалённое — числом, вести некуда', () => {
    const intake = [
      record('чай', 'breakfast'),
      record('чай', 'dinner'),
      record('каша', 'lunch'),
      record('нет такого', 'lunch'),
      record('старое', 'snack'),
      record('чай', 'snack', { deleted: true }),
    ]
    const unknown = kcalUnknown(intake, dishes)
    expect(unknown.dishes.map((each) => each.name)).toEqual(['чай'])
    expect(unknown.lost).toBe(2)
    expect(kcalStateText(MIN, past(sumKcal(intake, dishes)))).toBe('не ясно: у 4 записей калории не известны')
  })
})

describe('норма на день', () => {
  const main: MainMeals = { id: MAIN_MEALS_ID, updatedAt: at, meals: ['lunch'] }
  const set = (since: string, rules: KcalRules, when = at) => createKcalNorm(rules, since, when)

  it('действует с дня, когда поставлена, до следующей правки; раньше — нет', () => {
    const records = [set('2026-12-23', { min: 1900 }), main, set('2026-12-21', BOTH)]
    expect(kcalNormOn(records, '2026-12-20')).toBeNull()
    expect(kcalNormOn(records, '2026-12-21')).toEqual(BOTH)
    expect(kcalNormOn(records, '2026-12-22')).toEqual(BOTH)
    expect(kcalNormOn(records, '2026-12-23')).toEqual({ min: 1900 })
    expect(kcalNormOn(records, '2027-02-01')).toEqual({ min: 1900 })
  })

  it('снята — с этого дня нет, прошлое на месте; поставлена снова — снова есть', () => {
    const records = [set('2026-12-21', MIN), set('2026-12-23', {}), set('2026-12-25', MAX)]
    expect(kcalNormOn(records, '2026-12-22')).toEqual(MIN)
    expect(kcalNormOn(records, '2026-12-23')).toBeNull()
    expect(kcalNormOn(records, '2026-12-24')).toBeNull()
    expect(kcalNormOn(records, '2026-12-25')).toEqual(MAX)
  })

  it('правка дважды за день — одна запись: id по дню', () => {
    const first = set('2026-12-23', MIN)
    const second = set('2026-12-23', MAX, later)
    expect(second.id).toBe(first.id)
    expect(second).toEqual({ id: 'kcal:2026-12-23', updatedAt: later, since: '2026-12-23', max: 2200 })
  })

  it('нет ни одной, удалённая, кривая — как будто её нет', () => {
    expect(kcalNormOn([], DAY)).toBeNull()
    expect(kcalNormOn([main], DAY)).toBeNull()
    const good = set('2026-12-01', MIN)
    const broken = (fields: object) => ({ ...set('2026-12-10', MAX), ...fields }) as KcalNorm
    for (const fields of [
      { deleted: true },
      { max: '2200' },
      { max: 0 },
      { max: 99.5 },
      { max: null },
      { min: 3000 },
      { since: 'вчера' },
      { id: 'kcal:другое' },
    ]) {
      expect(kcalNormOn([good, broken(fields)], DAY)).toEqual(MIN)
    }
  })

  it('основные приёмы не сбиваются от соседней нормы — и наоборот', () => {
    const records = [set('2026-12-21', MIN), main, set('2026-12-23', {})]
    expect(readMainMeals(records)).toEqual(['lunch'])
    expect(readMainMeals([set('2026-12-21', MIN)])).toEqual(MAIN_MEALS)
    expect(withMainMeal(records, 'dinner', true, later)).toEqual({ ...main, updatedAt: later, meals: ['lunch', 'dinner'] })
    expect(kcalNormOn(records, DAY)).toEqual(MIN)
  })
})

describe('форма нормы', () => {
  it('одно число или оба; пробелы между разрядами — не помеха', () => {
    expect(readKcalNorm({ min: ' 2 000 ', max: '' })).toEqual({ rules: { min: 2000 } })
    expect(readKcalNorm({ min: '', max: '2 200' })).toEqual({ rules: { max: 2200 } })
    expect(readKcalNorm({ min: '1800', max: '2200' })).toEqual({ rules: BOTH })
    expect(readKcalNorm({ min: '2000', max: '2000' })).toEqual({ rules: { min: 2000, max: 2000 } })
  })

  it('пусто, ноль, дробь, минус, слова, «не меньше» больше «не больше» — отказ', () => {
    expect(readKcalNorm({ min: '', max: ' ' })).toEqual({ problem: 'Впишите хотя бы одно число' })
    for (const text of ['0', '1,5', '-3', 'много', '9'.repeat(20)]) {
      expect(readKcalNorm({ min: text, max: '' })).toEqual({ problem: '«Не меньше» — целое число больше нуля' })
      expect(readKcalNorm({ min: '', max: text })).toEqual({ problem: '«Не больше» — целое число больше нуля' })
    }
    expect(readKcalNorm({ min: '2300', max: '2200' })).toEqual({
      problem: '«Не меньше» получилось больше, чем «не больше»',
    })
  })

  describe('поверх действующей — Р-93', () => {
    const opened = kcalInput(BOTH)
    const edit = (input: Partial<KcalInput>, current: KcalRules | null, start = opened) => {
      const made = editKcalNorm(start, { ...start, ...input }, current)
      return 'problem' in made ? { ...made, problem: flat(made.problem) } : made
    }

    it('тронута одна граница — другая остаётся, какой её сделали там', () => {
      expect(edit({ max: '2 500' }, { min: 1900, max: 2200 })).toEqual({ rules: { min: 1900, max: 2500 } })
      expect(edit({ min: '1700' }, { min: 1800, max: 2400 })).toEqual({ rules: { min: 1700, max: 2400 } })
      expect(edit({ max: '' }, { min: 1900, max: 2200 })).toEqual({ rules: { min: 1900 } })
      expect(edit({ max: '2500' }, { max: 2200 })).toEqual({ rules: { max: 2500 } })
      expect(edit({ min: '1500' }, MAX, kcalInput(null))).toEqual({ rules: { min: 1500, max: 2200 } })
    })

    it('одну границу изменили и там и тут — остаётся набранное; тронуты обе — обе из формы', () => {
      expect(edit({ max: '2500' }, { min: 1800, max: 2300 })).toEqual({ rules: { min: 1800, max: 2500 } })
      expect(edit({ min: '1000', max: '1500' }, { min: 1900, max: 2400 })).toEqual({ rules: { min: 1000, max: 1500 } })
    })

    it('не тронута ни одна — писать нечего, что бы ни было там; пробел между разрядами — не правка', () => {
      for (const current of [BOTH, MIN, null]) {
        expect(edit({}, current)).toEqual({ rules: null })
        expect(edit({ min: ' 1 800' }, current)).toEqual({ rules: null })
      }
      expect(edit({}, MIN, kcalInput(null))).toEqual({ rules: null })
      expect(edit({}, null, kcalInput(null))).toMatchObject({ problem: 'Впишите хотя бы одно число' })
    })

    it('норму там сняли — действует одна изменённая граница', () => {
      expect(edit({ max: '2500' }, null)).toEqual({ rules: { max: 2500 } })
      expect(edit({ max: '' }, null)).toEqual({
        problem: 'Норму тем временем поменяли в другом окне или на другом устройстве. Впишите хотя бы одно число',
        start: { min: '', max: '' },
        input: { min: '', max: '' },
      })
    })

    it('границы спорят — отказ с нынешними числами; нетронутое поле показывает их, набранное на месте', () => {
      const refused = edit({ max: '2100' }, { min: 2150, max: 2200 })
      expect(refused).toEqual({
        problem:
          'Норму тем временем поменяли в другом окне или на другом устройстве. ' +
          '«Не меньше» получилось больше, чем «не больше»: не меньше 2 150, не больше 2 100 ккал',
        start: { min: '2150', max: '2200' },
        input: { min: '2150', max: '2100' },
      })
      // Ещё раз «Сохранить» чужого не стирает: отказ прежний, пока человек не изменит число сам.
      if (!('problem' in refused)) throw new Error('ждали отказа')
      const again = (input: Partial<KcalInput>) =>
        editKcalNorm(refused.start, { ...refused.input, ...input }, { min: 2150, max: 2200 })
      expect(again({})).toMatchObject({ input: { min: '2150', max: '2100' } })
      expect(again({ min: '1800' })).toEqual({ rules: { min: 1800, max: 2100 } })
    })

    it('спор внутри одной формы и кривое число — отказ без слов о другом окне', () => {
      expect(edit({ min: '2300' }, BOTH)).toMatchObject({
        problem: '«Не меньше» получилось больше, чем «не больше»: не меньше 2 300, не больше 2 200 ккал',
      })
      expect(edit({ min: 'много' }, BOTH)).toMatchObject({
        problem: '«Не меньше» — целое число больше нуля',
        input: { min: 'много', max: '2200' },
      })
    })
  })

  it('поля — из действующей нормы; нет её — пустые, без подсказанного числа', () => {
    expect(kcalInput(BOTH)).toEqual({ min: '1800', max: '2200' })
    expect(kcalInput(null)).toEqual({ min: '', max: '' })
  })

  it('правило словами', () => {
    expect([MIN, MAX, BOTH].map((rules) => flat(kcalRulesText(rules)))).toEqual([
      'не меньше 2 000 ккал',
      'не больше 2 200 ккал',
      '1 800–2 200 ккал',
    ])
    expect(kcalRulesText({})).toBe('')
  })
})
