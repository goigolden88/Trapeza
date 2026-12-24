import { describe, expect, it } from 'vitest'
import { buildSummary, checkSummary, UNKNOWN, type Metric, type PeriodSummary } from '../../shared/core/summary.ts'
import type { Category, Dish, Intake, Norm } from '../../app/model.ts'
import { attentionOf, NO_KCAL, summary, type DigestData } from './digest.ts'
import { createKcalNorm } from './kcalNorm.ts'

/**
 * Срез итогов (Р-55). День расчёта — среда 11 февраля: прошлая неделя —
 * 2–8 февраля, идущая — 9–15, месяцы — январь и февраль.
 */

const at = '2026-02-11T09:00:00.000Z'
const DAY = '2026-02-11'
const NOTE = 'заметка-секрет'
const RECIPE = 'рецепт-секрет'

const categories: Category[] = [
  { id: 'cat:Супы', updatedAt: at, name: 'Супы', order: 1, group: 'Первое' },
  { id: 'cat:Сладости', updatedAt: at, name: 'Сладости', order: 2 },
]
const dishes: Dish[] = [
  { id: 'dish:Щи', updatedAt: at, name: 'Щи', categoryId: 'cat:Супы', kcalPortion: 200, recipe: RECIPE },
  { id: 'dish:Торт', updatedAt: at, name: 'Торт', categoryId: 'cat:Сладости', kcalPortion: 300 },
  { id: 'dish:Борщ', updatedAt: at, name: 'Борщ', categoryId: 'cat:Супы' },
  { id: 'dish:Сырок', updatedAt: at, name: 'Сырок' },
]
const norms: Norm[] = [
  { id: '01NORMSWEET', updatedAt: at, name: 'Сладкое', categoryIds: ['cat:Сладости'], maxDays: 2, order: 0 },
  { id: '01NORMGONE', updatedAt: at, name: 'Удалённая', categoryIds: ['cat:Супы'], minDays: 1, order: 1, deleted: true },
]

let next = 0
function eaten(date: string, meal: Intake['meal'], dish: string, fields: Partial<Intake> = {}): Intake {
  next += 1
  return { id: `i${next}`, updatedAt: at, date, meal, dishId: `dish:${dish}`, ...fields }
}

const intake: Intake[] = [
  // Прошлая неделя: пять дней учёта из семи, сладкое — в трёх.
  eaten('2026-02-02', 'breakfast', 'Торт'),
  eaten('2026-02-02', 'lunch', 'Щи'),
  eaten('2026-02-03', 'lunch', 'Торт'),
  eaten('2026-02-04', 'dinner', 'Торт'),
  eaten('2026-02-05', 'lunch', 'Сырок'),
  eaten('2026-02-06', 'lunch', 'Борщ', { grams: 250, note: NOTE }),
  // Идущая: понедельник и вторник, вчера — без ужина.
  eaten('2026-02-09', 'lunch', 'Щи'),
  eaten('2026-02-10', 'breakfast', 'Щи'),
  eaten('2026-02-10', 'lunch', 'Торт'),
]

const data: DigestData = { categories, dishes, templates: [], norms, intake, meals: [], skips: [] }
const empty: DigestData = { categories: [], dishes: [], templates: [], norms: [], intake: [], meals: [], skips: [] }

function metricsOf(period: PeriodSummary | undefined): Metric[] {
  if (!period || !Array.isArray(period.metrics)) throw new Error('у отрезка нет показателей')
  return period.metrics
}

function metric(period: PeriodSummary | undefined, key: string): Metric {
  const found = metricsOf(period).find((each) => each.key === key)
  if (!found) throw new Error(`нет показателя ${key}`)
  return found
}

describe('срез итогов — форма договора (Я-17, Р-55)', () => {
  it('проходит проверку ядра на своих данных и на пустых', () => {
    expect(() => checkSummary(buildSummary(summary(data, DAY), data, DAY))).not.toThrow()
    expect(() => checkSummary(buildSummary(summary(empty, DAY), empty, DAY))).not.toThrow()
  })

  it('четыре отрезка: у идущих through — день расчёта, у закончившихся — null', () => {
    const periods = summary(data, DAY).periods
    expect(periods.map(({ grain, from, to, through }) => [grain, from, to, through])).toEqual([
      ['week', '2026-02-02', '2026-02-08', null],
      ['week', '2026-02-09', '2026-02-15', DAY],
      ['month', '2026-01-01', '2026-01-31', null],
      ['month', '2026-02-01', '2026-02-28', DAY],
    ])
  })

  it('месяцы считаются — not-provided больше нет (Р-61)', () => {
    for (const period of summary(data, DAY).periods.slice(2)) {
      expect(period.metrics).not.toMatchObject({ unknown: UNKNOWN.notProvided })
    }
  })

  it('одинаковые данные в один день — одинаковый срез', () => {
    expect(JSON.stringify(summary(data, DAY))).toBe(JSON.stringify(summary(data, DAY)))
  })

  it('заметка записи и рецепт блюда в срез не идут (Я-14)', () => {
    const text = JSON.stringify(summary(data, DAY))
    expect(text).not.toContain(NOTE)
    expect(text).not.toContain(RECIPE)
  })

  it('групп и категорий в срезе нет', () => {
    const keys = summary(data, DAY).periods.flatMap((period) => (Array.isArray(period.metrics) ? period.metrics : []))
    expect(keys.map((each) => each.key).filter((key) => /group|cat/.test(key))).toEqual([])
    expect(JSON.stringify(keys)).not.toContain('Первое')
  })
})

describe('неделя — числа экрана «Неделя» с основанием (Р-01, Р-55)', () => {
  const [last, current] = summary(data, DAY).periods

  it('дни учёта, записи, порции, без категории', () => {
    expect(metric(last, 'intake.logged')).toMatchObject({ value: { n: 5, unit: 'days' }, basis: 'Из 7 дней недели' })
    expect(metric(last, 'intake.records')).toMatchObject({ value: { n: 6, unit: 'count' }, basis: 'Учёт в 5 днях из 7' })
    expect(metric(last, 'intake.portions')).toMatchObject({
      value: { n: 6, unit: 'count' },
      basis: 'по 6 записям; 1 запись в граммах без веса порции посчитана одной порцией',
    })
    expect(metric(last, 'intake.loose')).toMatchObject({
      value: { n: 1, unit: 'count' },
      basis: '1 запись из 6; в нормы не входят',
    })
  })

  it('ккал — сумма и среднее на день учёта, по скольким записям', () => {
    expect(metric(last, 'kcal.total')).toMatchObject({
      value: { n: 1100, unit: 'kcal' },
      basis: 'по 4 из 6 записей — у остальных блюд ккал не известны',
    })
    expect(metric(last, 'kcal.perDay')).toMatchObject({
      value: { n: 220, unit: 'kcal' },
      basis: 'В среднем за 5 дней учёта, по 4 из 6 записей',
    })
  })

  it('идущая неделя — из наступивших дней', () => {
    expect(metric(current, 'intake.logged')).toMatchObject({ value: { n: 2 }, basis: 'Из 3 наступивших дней недели' })
    expect(metric(current, 'intake.records').basis).toBe('Учёт в 2 днях из 3 наступивших')
  })

  it('ккал не известны ни у одной — no-kcal, не ноль', () => {
    const week = summary({ ...data, intake: [eaten('2026-02-10', 'lunch', 'Сырок')] }, DAY).periods[1]
    expect(metric(week, 'kcal.total').value).toEqual({ unknown: NO_KCAL, text: 'Ккал не известны ни у одной из 1 записи' })
    expect(metric(week, 'kcal.perDay').value).toMatchObject({ unknown: NO_KCAL })
  })

  it('неделя без записей — no-data целиком', () => {
    const periods = summary(data, '2026-03-04').periods
    expect(periods[0]?.metrics).toMatchObject({ unknown: UNKNOWN.noData })
    expect(periods[1]?.metrics).toMatchObject({ unknown: UNKNOWN.noData })
  })
})

describe('дни в норме калорий — kcal.norm (Р-83)', () => {
  // Основной приём один, обед: дни с обедом закончены.
  const mains = { id: 'meals:main', updatedAt: at, meals: ['lunch' as const] }
  const withNorm = (...meals: DigestData['meals']): DigestData => ({ ...data, meals: [mains, ...meals] })
  const flat = (each: Metric) => ({ ...each, basis: each.basis.replace(/\s/g, ' ') })

  it('неделя и месяц — числом дней, с правилом, ясными и неясными; проверка ядра довольна', () => {
    const own = withNorm(createKcalNorm({ min: 250 }, '2026-01-01', at))
    const [last, current, january, february] = summary(own, DAY).periods
    // 2-е — 500, 3-е — 300: в норме; 4-е — 300, хоть обеда и нет; Сырок и Борщ — калории не известны.
    expect(flat(metric(last, 'kcal.norm'))).toEqual({
      key: 'kcal.norm',
      label: 'Дни в норме калорий',
      value: { n: 3, unit: 'days' },
      basis: 'не меньше 250 ккал в день: из 3 дней с ясным исходом, 2 не ясны',
    })
    // 9-е — 200, не набралось; 10-е — 500; сегодня пусто.
    expect(flat(metric(current, 'kcal.norm'))).toMatchObject({
      value: { n: 1, unit: 'days' },
      basis: 'не меньше 250 ккал в день: из 2 дней с ясным исходом',
    })
    expect(january?.metrics).toMatchObject({ unknown: UNKNOWN.noData })
    expect(metric(february, 'kcal.norm').value).toEqual({ n: 4, unit: 'days' })
    expect(() => checkSummary(buildSummary(summary(own, DAY), own, DAY))).not.toThrow()
  })

  it('нормы в отрезке не было — ключа нет', () => {
    const keys = (from: DigestData) =>
      summary(from, DAY).periods.map((each) => Array.isArray(each.metrics) && each.metrics.some(({ key }) => key === 'kcal.norm'))
    expect(keys(data)).toEqual([false, false, false, false])
    // Поставлена на этой неделе — у прошлой ключа нет.
    expect(keys(withNorm(createKcalNorm({ min: 250 }, '2026-02-09', at)))).toEqual([false, true, false, true])
  })

  it('ясных дней нет — not-enough со словами, а не ноль', () => {
    const own = { ...withNorm(createKcalNorm({ max: 2000 }, '2026-01-01', at)), intake: [eaten('2026-02-10', 'lunch', 'Сырок')] }
    const found = flat(metric(summary(own, DAY).periods[1], 'kcal.norm'))
    expect(found.value).toEqual({ unknown: UNKNOWN.notEnough, text: 'Ни одного дня с ясным исходом: 1 не ясен' })
    expect(found.basis).toBe('не больше 2 000 ккал в день: из 0 дней с ясным исходом, 1 не ясен')
    expect(() => checkSummary(buildSummary(summary(own, DAY), own, DAY))).not.toThrow()
  })

  it('норма менялась посреди отрезка — так и сказано вместо правила', () => {
    const own = withNorm(createKcalNorm({ min: 250 }, '2026-01-01', at), createKcalNorm({ min: 400 }, '2026-02-03', at))
    expect(metric(summary(own, DAY).periods[0], 'kcal.norm').basis).toMatch(/^норма менялась: из \d/)
    expect(flat(metric(summary(own, DAY).periods[1], 'kcal.norm')).basis).toMatch(/^не меньше 400 ккал в день: /)
  })
})

describe('нормы — вердикт экрана «Неделя» (Р-24, Р-55)', () => {
  const [last, current] = summary(data, DAY).periods

  it('ключ — id нормы, подпись — её имя, в основании правило и дни', () => {
    expect(metric(last, 'norm.01NORMSWEET')).toEqual({
      key: 'norm.01NORMSWEET',
      label: 'Норма: Сладкое',
      value: { verdict: 'failed' },
      basis: 'не больше 2 дней: 3 дня с записью, 2 без записей',
    })
  })

  it('идущая — не ясна, пока исход зависит от дней впереди', () => {
    expect(metric(current, 'norm.01NORMSWEET')).toMatchObject({
      value: { verdict: 'open' },
      basis: 'не больше 2 дней: 1 день с записью, 5 без записей или не закончились',
    })
  })

  it('понедельник утром: завтрак не проваливает «не меньше 7» — ни у недели, ни у месяца — Р-74', () => {
    const daily: Norm = { id: '01NORMSOUP', updatedAt: at, name: 'Супы', categoryIds: ['cat:Супы'], minDays: 7, order: 0 }
    const monday = '2026-02-09'
    const [, week, , month] = summary({ ...data, norms: [daily], intake: [eaten(monday, 'breakfast', 'Сырок')] }, monday).periods
    expect(metric(week, 'norm.01NORMSOUP')).toMatchObject({
      value: { verdict: 'open' },
      basis: 'не меньше 7 дней: 0 дней с записью, 7 без записей или не закончились',
    })
    expect(metric(month, 'norm.01NORMSOUP')).toMatchObject({ value: { unknown: UNKNOWN.notEnough } })
    expect(metric(month, 'norm.01NORMSOUP').basis).toContain('идущая неделя пока не ясна')
  })

  it('воскресенье без сладкого — ещё не закончилось; в понедельник неделя судится, как прежде — Р-74', () => {
    const days = ['09', '10', '11', '12', '13', '14', '15']
    const full = { ...data, intake: days.map((day, index) => eaten(`2026-02-${day}`, 'lunch', index < 2 ? 'Торт' : 'Щи')) }
    expect(metric(summary(full, '2026-02-15').periods[1], 'norm.01NORMSWEET')).toMatchObject({
      value: { verdict: 'open' },
      basis: 'не больше 2 дней: 2 дня с записью, 1 без записей или не закончился',
    })
    expect(metric(summary(full, '2026-02-16').periods[0], 'norm.01NORMSWEET')).toMatchObject({
      value: { verdict: 'met' },
      basis: 'не больше 2 дней: 2 дня с записью',
    })
  })

  it('идущая судится досрочно, когда исход уже ясен', () => {
    const sweet = [eaten('2026-02-09', 'lunch', 'Торт'), eaten('2026-02-10', 'lunch', 'Торт'), eaten('2026-02-11', 'lunch', 'Торт')]
    const week = summary({ ...data, intake: sweet }, DAY).periods[1]
    expect(metric(week, 'norm.01NORMSWEET').value).toEqual({ verdict: 'failed' })
  })

  it('удалённой нормы нет', () => {
    expect(metricsOf(last).some((each) => each.key === 'norm.01NORMGONE')).toBe(false)
  })
})

describe('месяц — дни по календарю, нормы — неделями с воскресеньем в нём (Р-61, Р-72)', () => {
  // Февраль: недели норм — 26 января – 22 февраля; идёт третья, четвёртая впереди.
  const [, , previous, current] = summary(data, DAY).periods

  it('концы — календарные, как дало ядро; дни — из наступивших в месяце', () => {
    expect(current).toMatchObject({ from: '2026-02-01', to: '2026-02-28', through: DAY })
    expect(metric(current, 'intake.logged')).toMatchObject({ value: { n: 7, unit: 'days' }, basis: 'Из 11 наступивших дней' })
    expect(metric(current, 'intake.records')).toMatchObject({ value: { n: 9 }, basis: 'Учёт в 7 днях из 11 наступивших' })
  })

  it('28–31 декабря — в декабре и 31-го, и 1-го; январь пуст', () => {
    const late = { ...data, intake: ['28', '29', '30', '31'].map((day) => eaten(`2026-12-${day}`, 'lunch', 'Щи')) }

    const running = summary(late, '2026-12-31').periods[3]
    expect(running).toMatchObject({ from: '2026-12-01', to: '2026-12-31', through: '2026-12-31' })
    expect(metric(running, 'intake.logged')).toMatchObject({ value: { n: 4 }, basis: 'Из 31 наступившего дня' })
    expect(metric(running, 'intake.records').value).toMatchObject({ n: 4 })
    expect(metric(running, 'kcal.perDay').value).toMatchObject({ n: 200 })

    const [, , december, january] = summary(late, '2027-01-01').periods
    expect(december).toMatchObject({ from: '2026-12-01', through: null })
    expect(metric(december, 'intake.logged')).toMatchObject({ value: { n: 4 }, basis: 'Из 31 дня' })
    expect(metric(december, 'norm.01NORMSWEET').basis).toMatch(/; недели 30 ноября – 27 декабря 2026$/)
    expect(january?.metrics).toEqual({
      unknown: UNKNOWN.noData,
      text: 'За месяц ни одной записи: «не ел» и «не записывал» учёт не различает',
    })
  })

  it('идущий после своей последней недели — всё ещё из наступивших', () => {
    const month = summary(data, '2026-02-23').periods[3]
    expect(metric(month, 'intake.logged').basis).toBe('Из 23 наступивших дней')
  })

  it('ккал в среднем на день учёта — по скольким записям', () => {
    expect(metric(current, 'kcal.perDay')).toMatchObject({
      value: { n: 257, unit: 'kcal' },
      basis: 'В среднем за 7 дней учёта, по 7 из 9 записей',
    })
  })

  it('норма — числом выполненных недель, с правилом, неделями вне счёта и их днями', () => {
    expect(metric(current, 'norm.01NORMSWEET')).toEqual({
      key: 'norm.01NORMSWEET',
      label: 'Норма: Сладкое',
      value: { n: 0, unit: 'count' },
      basis:
        'не больше 2 дней в неделю: выполнена в 0 неделях из 1 · 1 неделя без записей · идущая неделя пока не ясна; недели 26 января – 22 февраля 2026',
    })
    expect(metricsOf(current).some((each) => each.key === 'norm.01NORMGONE')).toBe(false)
  })

  it('недель в счёт нет — not-enough со словами, а не ноль', () => {
    const month = summary({ ...data, intake: [eaten('2026-02-10', 'lunch', 'Торт')] }, DAY).periods[3]
    expect(metric(month, 'norm.01NORMSWEET').value).toMatchObject({ unknown: UNKNOWN.notEnough })
  })

  it('закончившийся — из всех дней месяца', () => {
    const february = summary(data, '2026-03-04').periods[2]
    expect(february).toMatchObject({ from: '2026-02-01', through: null })
    expect(metric(february, 'intake.logged').basis).toBe('Из 28 дней')
  })

  it('месяц без записей — no-data целиком', () => {
    expect(previous?.metrics).toMatchObject({ unknown: UNKNOWN.noData })
  })

  it('ккал не известны ни у одной — no-kcal', () => {
    const month = summary({ ...data, intake: [eaten('2026-02-10', 'lunch', 'Сырок')] }, DAY).periods[3]
    expect(metric(month, 'kcal.perDay').value).toMatchObject({ unknown: NO_KCAL })
  })
})

describe('«требует внимания» — вчерашние пропуски (Р-55, Я-19 п. 2; Р-59)', () => {
  const only = (records: Intake[], more: Partial<Pick<DigestData, 'skips' | 'meals'>> = {}) => ({
    intake: records,
    skips: [],
    meals: [],
    ...more,
  })

  it('вчера без ужина — один приём, день — вчера, ссылка — день на «Сегодня»', () => {
    expect(attentionOf(only(intake), DAY)).toEqual([
      {
        key: 'meals.missed',
        label: 'Приёмы без записи',
        count: 1,
        day: '2026-02-10',
        link: '/?day=2026-02-10',
        basis: 'Нет ни записи, ни отметки «Не было»: ужин',
      },
    ])
  })

  it('пустой вчерашний день — все три основных приёма', () => {
    expect(attentionOf(only(intake), '2026-02-12')[0]).toMatchObject({ count: 3, day: '2026-02-11' })
  })

  it('перерыв: три пустых дня названы, дальше — и через три недели — пусто; вернулся — тоже — Р-80', () => {
    const counts = ['2026-02-12', '2026-02-13', '2026-02-14', '2026-02-15', '2026-03-03'].map(
      (day) => attentionOf(only(intake), day)[0]?.count ?? 0,
    )
    expect(counts).toEqual([3, 3, 3, 0, 0])
    const back = [...intake, eaten('2026-03-03', 'lunch', 'Щи')]
    expect(attentionOf(only(back), '2026-03-04')).toEqual([])
    expect(attentionOf(only(back), '2026-03-05')[0]).toMatchObject({ count: 3, day: '2026-03-04' })
  })

  it('перед вчера — только «Не было»: учёт шёл — Р-80', () => {
    const skip = { id: '01SKIP', updatedAt: at, date: '2026-02-09', meal: 'dinner' as const }
    expect(attentionOf(only([], { skips: [skip] }), DAY)[0]).toMatchObject({ count: 3, day: '2026-02-10' })
  })

  it('перекус не в счёт; все три записаны — пункта нет', () => {
    const main: Intake['meal'][] = ['breakfast', 'lunch', 'dinner']
    const full = [eaten(DAY, 'snack', 'Сырок'), ...main.map((meal) => eaten('2026-02-10', meal, 'Щи'))]
    expect(attentionOf(only(full), DAY)).toEqual([])
  })

  it('до первой записи вообще — пункта нет: учёт не начат', () => {
    expect(attentionOf(only(intake), '2026-02-02')).toEqual([])
    expect(attentionOf(only([]), DAY)).toEqual([])
  })

  it('удалённая запись приём не закрывает', () => {
    const gone = [eaten('2026-02-09', 'lunch', 'Щи'), eaten('2026-02-10', 'breakfast', 'Щи', { deleted: true })]
    expect(attentionOf(only(gone), DAY)[0]?.count).toBe(3)
  })

  it('«Не было» — не пропуск; снятая отметка — снова пропуск — Р-59', () => {
    const skip = { id: '01SKIP', updatedAt: at, date: '2026-02-10', meal: 'dinner' as const, reason: 'не успел' }
    expect(attentionOf(only(intake, { skips: [skip] }), DAY)).toEqual([])
    expect(attentionOf(only(intake, { skips: [{ ...skip, deleted: true }] }), DAY)[0]?.count).toBe(1)
  })

  it('снятый в «Основных приёмах» — не пропуск, основание называет основные — Р-59', () => {
    const lunchOnly = [{ id: 'meals:main', updatedAt: at, meals: ['lunch' as const] }]
    expect(attentionOf(only(intake, { meals: lunchOnly }), DAY)).toEqual([])
    const noBreakfast = [{ id: 'meals:main', updatedAt: at, meals: ['lunch' as const, 'dinner' as const] }]
    expect(attentionOf(only(intake, { meals: noBreakfast }), '2026-02-12')[0]).toMatchObject({
      count: 2,
      basis: 'Нет ни записи, ни отметки «Не было»: обед, ужин; основные приёмы — обед, ужин',
    })
  })

  it('причина «Не было» в срез не идёт — это свободный текст (Я-14)', () => {
    const skip = { id: '01SKIP', updatedAt: at, date: '2026-02-03', meal: 'dinner' as const, reason: NOTE }
    expect(JSON.stringify(summary({ ...data, skips: [skip] }, DAY))).not.toContain(NOTE)
  })
})
