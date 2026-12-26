/**
 * Снимки всех экранов на демо-данных и замер вёрстки.
 *
 * Прогон (`smoke.mjs`) отвечает, работает ли приложение; этот скрипт — как
 * оно выглядит. Он кладёт в `shots/` картинку каждого экрана на телефоне
 * и на компьютере и на шести ширинах окна ищет вылезшее: прокрутку страницы
 * вбок, элемент за краем окна, надпись шире своего места, кнопку формы за её
 * рамкой или ниже касания.
 *
 * Запуск: `npm run shots` — все экраны, `npm run shots -- week` — только те,
 * чьё имя начинается с `week`. Картинка — `<экран>-<вид>-<ширина>.png`; вид
 * `start` — как экран открылся, `open` — все блоки развёрнуты. Код выхода 1 —
 * новое нарушение, ошибка в консоли или экран не открылся; известные
 * нарушения — в `KNOWN`.
 *
 * Данные — только демо (Я-44 «FamilyCore») в пустом временном профиле. Наружу
 * браузер не ходит вовсе: чужие адреса не разрешаются, а попытка — ошибка.
 *
 * Два запуска подряд дают те же картинки: часы страницы стоят на `NOW`, дата
 * сборки в «Настройках» — та же, и каждый экран начинает с чистого профиля —
 * что развернули на одном, не видно на другом.
 *
 * Обвязка браузера — короткая копия из `smoke.mjs`: он — отдельный сценарий
 * и отсюда не зависит (Р-48).
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SHOTS = join(ROOT, 'shots')

/** Свой порт отладки: у прогона — 9333, и они не должны мешать друг другу. */
const DEBUG_PORT = 9334

/**
 * Часы страницы. Суббота, вечер, конец месяца: неделя и месяц почти полные,
 * обед не записан, а ужин уже идёт — на «Сегодня» виден и блок «Как обычно?».
 */
const TIMEZONE = 'Europe/Moscow'
const NOW = '2026-11-28T19:30:00+03:00'
const YESTERDAY = '2026-11-27'
/** Прошлый день демо, у которого калории известны все и норма выполнена. */
const KCAL_MET_DAY = '2026-11-21'
const MONTH = '2026-11'

/** Ширины замера и те из них, на которых снимают. До `DESKTOP` — телефон и планшет. */
const WIDTHS = [320, 360, 390, 768, 1280, 1920]
const PHONE_SHOT = 360
const DESKTOP_SHOT = 1280
const DESKTOP = 1280
const WINDOW_HEIGHT = 800

/** Сколько ждать появления экрана, мс. Дольше — это поломка, а не медленный сервер. */
const WAIT_MS = 20000

/**
 * Нарушения, которые уже есть: они печатаются, но не валят запуск. Чинят их
 * отдельными задачами и убирают отсюда. Строка — `{ screen, width, element }`,
 * `element` — как в выводе скрипта.
 */
const KNOWN = []

// ─── Экраны ────────────────────────────────────────────────────────────────

const exists = (selector) => `document.querySelector(${JSON.stringify(selector)}) !== null`

/** Тап по первому подходящему элементу; нет его — экран не тот, это ошибка. */
const tap = (selector, text) => async () => {
  await run(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((each) => each.textContent.trim().startsWith(${JSON.stringify(text ?? '')}))
    if (!el) throw new Error('нет элемента ' + ${JSON.stringify(`${selector} ${text ?? ''}`)})
    el.click()
  })()`)
}

/** Выбор в списке по надписи; нет такой — это ошибка. */
const choose = (name, label) => async () => {
  await run(`(() => {
    const select = document.querySelector('[name="${name}"]')
    const option = [...select.options].find((each) => each.textContent.trim() === ${JSON.stringify(label)})
    if (!option) throw new Error('в списке ${name} нет ' + ${JSON.stringify(label)})
    select.value = option.value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
}

/** Стирает поле раскрытого блюда — так, чтобы это увидел React. */
const clear = (name) => async () => {
  await run(`(() => {
    const input = document.querySelector('.cat__body [name="${name}"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
}

/** Выход из демо на пустую свою базу. Полоса уходит раньше перезагрузки, поэтому ждать — новой страницы. */
async function leaveDemo() {
  await run(`window.confirm = () => true; window.__inDemo = true`)
  await tap('.demo-bar__leave')()
  await waitFor(`!window.__inDemo && document.readyState === 'complete'`, 'страница после выхода из демо')
}

/** Та же страница неделю спустя: записи демо кончились семь дней назад. Часы сдвинуты только у неё. */
async function weekLater() {
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `{
      const later = ${Date.parse(NOW) + 7 * 24 * 60 * 60 * 1000}
      globalThis.Date = class extends Date {
        constructor(...args) {
          super(...(args.length === 0 ? [later] : args))
        }
        static now() {
          return later
        }
      }
    }`,
  })
  await run(`window.__before = true`)
  await send('Page.reload')
  await waitFor(`!window.__before && document.readyState === 'complete' && ${exists('.meal')}`, '«Сегодня» неделю спустя')
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
}

/** Набирает в поле — так, чтобы это увидел React. */
const type = (name, text) => async () => {
  await run(`(() => {
    const input = document.querySelector('[name="${name}"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
}

/** На открытой странице прошло `days` суток, и к ней вернулись из фона (Р-94). Перезагрузка возвращает часы на `NOW`. */
const daysPass = (days) => async () => {
  await run(`(() => {
    const later = ${Date.parse(NOW)} + ${days} * 24 * 60 * 60 * 1000
    globalThis.Date = class extends Date {
      constructor(...args) {
        super(...(args.length === 0 ? [later] : args))
      }
      static now() {
        return later
      }
    }
    document.dispatchEvent(new Event('visibilitychange'))
  })()`)
}

const headSays = (text) => `document.querySelector('.screen-head').textContent.includes(${JSON.stringify(text)})`

/** Отметка «куплено» сделана двумя неделями раньше: день сдвинут в базе демо, страница открыта заново (Р-89). */
async function oldTrip() {
  await run(`new Promise((done, fail) => {
    const request = indexedDB.open('trapeza-demo')
    request.onerror = () => fail(request.error)
    request.onsuccess = () => {
      const tx = request.result.transaction('settings', 'readwrite')
      tx.objectStore('settings').put({ key: 'shoppingBoughtDay', value: '2026-11-14' })
      tx.oncomplete = () => { request.result.close(); done(true) }
      tx.onerror = () => fail(tx.error)
    }
  })`)
  await run(`window.__before = true`)
  await send('Page.reload')
}

/**
 * Правка соседнего окна, пока форма открыта (Р-93): `work` меняет хранилище базы
 * демо мимо страницы. Следом в поле формы набрано `text`, и нажато «Сохранить».
 */
const editedElsewhere = (store, work, form, name, text) => async () => {
  await run(`new Promise((done, fail) => {
    const request = indexedDB.open('trapeza-demo')
    request.onerror = () => fail(request.error)
    request.onsuccess = () => {
      const tx = request.result.transaction('${store}', 'readwrite')
      const store = tx.objectStore('${store}')
      ;${work}
      tx.oncomplete = () => { request.result.close(); done(true) }
      tx.onerror = () => fail(tx.error)
    }
  })`)
  await run(`(() => {
    const input = document.querySelector('[name="${name}"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${text}')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await waitFor(`document.querySelector('[name="${name}"]').value === '${text}'`, `набранное в поле ${name}`)
  await tap(`${form} button[type="submit"]`, 'Сохранить')()
}

/** Меняет все нормы недели: какая из них открыта, снаружи не видно. */
const everyNorm = (change) =>
  `store.getAll().onsuccess = ({ target }) => target.result.forEach((norm) => store.put({ ...norm, ${change} }))`

/** Ответ ИИ с блюдами — в поле импорта, и «Разобрать». */
const answer = (dishes) => async () => {
  await run(`(() => {
    const field = document.querySelector('.import__text')
    const text = ${JSON.stringify(JSON.stringify({ format: 'trapeza-import', version: 1, dishes }))}
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await waitFor(`[...document.querySelectorAll('.import button')].some((el) => el.textContent.trim() === 'Разобрать' && !el.disabled)`, '«Разобрать»')
  await tap('.import button', 'Разобрать')()
}

/** Выход из демо со включённым звонком и сервером, до которого не достучаться. */
async function turnBellOn() {
  await send('Browser.grantPermissions', { origin: new URL(app).origin, permissions: ['notifications'] })
  // Живёт до конца запуска: снимай после этого демо-экран, и он скрыл бы вызов сервера из демо.
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `{
      const real = globalThis.fetch
      globalThis.fetch = (input, init) =>
        String(input).includes('//zvonok.') ? Promise.reject(new TypeError('нет сети')) : real(input, init)
    }`,
  })
  await run(`new Promise((done, fail) => {
    const request = indexedDB.open('zvonok', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('kv')
    request.onerror = () => fail(request.error)
    request.onsuccess = () => {
      const tx = request.result.transaction('kv', 'readwrite')
      tx.objectStore('kv').put(true, 'trapeza:on')
      tx.oncomplete = () => { request.result.close(); done(true) }
    }
  })`)
  await leaveDemo()
}

/** Поле под палец: подпись есть, высота — не ниже 44 px. */
const fieldFits = (name) => `(() => {
  const el = document.querySelector('[name="${name}"]')
  return el?.closest('label.field') != null && el.getBoundingClientRect().height >= 44
})()`

/**
 * `title` — заголовок экрана: чужой адрес уводит на «Сегодня», и без него
 * снялся бы не тот экран. `ready` — признак, что данные уже нарисованы.
 * `steps` — что нажать до снимка: действие и чего после него ждать.
 */
const SCREENS = [
  { name: 'today', route: '/', title: 'Сегодня', ready: exists('.meal__records') },
  {
    name: 'today-edit',
    route: '/',
    title: 'Сегодня',
    ready: exists('.meal__records'),
    steps: [[tap('[aria-label^="Поправить: "]'), exists('[name="intake-portions"]')]],
  },
  {
    // Полночь прошла, а в правке записи набрано (Р-94): день прежний, под датой — строка о новом.
    name: 'today-held',
    route: '/',
    title: 'Сегодня',
    ready: exists('.meal__records'),
    steps: [
      [tap('[aria-label^="Поправить: "]'), exists('[name="intake-note"]')],
      [type('intake-note', 'без сахара'), `document.querySelector('[name="intake-note"]').value === 'без сахара' && history.state?.leaveGuard !== undefined`],
      [daysPass(1), `${headSays('Наступил новый день')} && document.querySelector('[name="intake-note"]').value === 'без сахара'`],
    ],
  },
  {
    // Завтрак очищен: с обедом ждут двое — под ними «Записать все» (Р-80).
    name: 'today-usual',
    route: '/',
    title: 'Сегодня',
    ready: exists('.usual__row'),
    steps: [
      [
        async () => {
          await run(`window.confirm = () => true`)
          await tap('.meal button', 'Очистить')()
        },
        exists('.usual__all'),
      ],
    ],
  },
  {
    // Через неделю после последней записи: норма калорий есть, а блока «Калории» и вопросов нет (Р-80).
    name: 'today-quiet',
    route: '/',
    title: 'Сегодня',
    ready: exists('.meal__records'),
    steps: [[weekLater, `!window.__before && ${exists('.quiet')}`]],
  },
  { name: 'yesterday', route: `/?day=${YESTERDAY}`, title: 'День', ready: exists('.meal__records') },
  // Норма калорий (Р-78): день с «✓», форма на «Сегодня» и раздел «Настроек».
  { name: 'kcal-met', route: `/?day=${KCAL_MET_DAY}`, title: 'День', ready: exists('.kcal__bar') },
  {
    name: 'kcal-form',
    route: '/',
    title: 'Сегодня',
    ready: exists('.kcal'),
    steps: [[tap('.kcal .link-btn', 'Поменять норму'), `${fieldFits('kcal-min')} && ${fieldFits('kcal-max')}`]],
  },
  {
    name: 'kcal-settings',
    route: '/settings',
    title: 'Настройки',
    ready: exists('.fold__btn'),
    steps: [
      [tap('.fold__btn', 'Норма калорий'), `[...document.querySelectorAll('.link-btn')].some((el) => /норму калорий/.test(el.textContent))`],
    ],
  },
  { name: 'week', route: '/week', title: 'Неделя', ready: exists('.norm--kcal') },
  {
    // Наступил понедельник, а в форме нормы набрано (Р-94); год с опечаткой — отказ под полями.
    name: 'week-held',
    route: '/week',
    title: 'Неделя',
    ready: exists('[aria-label^="Поправить норму: "]'),
    steps: [
      [tap('[aria-label^="Поправить норму: "]'), fieldFits('norm-since')],
      [type('norm-since', '0202-02-02'), `document.querySelector('[name="norm-since"]').value === '0202-02-02' && history.state?.leaveGuard !== undefined`],
      [daysPass(2), headSays('Началась новая неделя')],
      [tap('.norm__categories ~ .form__actions button[type="submit"]', 'Сохранить'), `/похоже на опечатку/.test(document.querySelector('.form .error')?.textContent ?? '')`],
    ],
  },
  {
    // Норма калорий правится с «Недели» (Р-83): тап по первой строке «Норм».
    name: 'week-kcal-form',
    route: '/week',
    title: 'Неделя',
    ready: exists('.norm--kcal'),
    steps: [[tap('.norm--kcal button', 'Калории'), `${fieldFits('kcal-min')} && ${fieldFits('kcal-max')}`]],
  },
  {
    // Норму поправили в другом окне, пока форма открыта (Р-93): записано, и сказано, что осталось своё.
    name: 'week-norm-over',
    route: '/week',
    title: 'Неделя',
    ready: exists('[aria-label^="Поправить норму: "]'),
    steps: [
      [tap('[aria-label^="Поправить норму: "]'), fieldFits('norm-name')],
      [editedElsewhere('norms', everyNorm(`name: 'Из другого окна'`), '.norm__categories ~ .form__actions', 'norm-name', 'Моё название'), exists('.form [role="alert"]')],
    ],
  },
  {
    // Норму удалили в другом окне: ничего не записано, вернуть её или нет — решает человек.
    name: 'week-norm-gone',
    route: '/week',
    title: 'Неделя',
    ready: exists('[aria-label^="Поправить норму: "]'),
    steps: [
      [tap('[aria-label^="Поправить норму: "]'), fieldFits('norm-name')],
      [editedElsewhere('norms', everyNorm('deleted: true'), '.norm__categories ~ .form__actions', 'norm-name', 'Моё название'), exists('.form [role="alert"] .error')],
    ],
  },
  {
    // В другом окне подняли «не меньше», здесь опустили «не больше»: отказ с нынешними числами.
    name: 'week-kcal-clash',
    route: '/week',
    title: 'Неделя',
    ready: exists('.norm--kcal'),
    steps: [
      [tap('.norm--kcal button', 'Калории'), fieldFits('kcal-max')],
      [
        editedElsewhere(
          'meals',
          `store.put({ id: 'kcal:${NOW.slice(0, 10)}', since: '${NOW.slice(0, 10)}', updatedAt: '${new Date(NOW).toISOString()}', min: 2400 })`,
          '.kcal__form',
          'kcal-max',
          '2000',
        ),
        exists('.kcal__form .error'),
      ],
    ],
  },
  { name: 'month', route: `/week?m=${MONTH}`, title: 'Месяц', ready: exists('.norm') },
  { name: 'dishes', route: '/dishes', title: 'Блюда', ready: exists('.dish-group') },
  {
    name: 'dishes-card',
    route: '/dishes',
    title: 'Блюда',
    ready: exists('.dish-group'),
    // Борщ: у него есть и рецепт, и длинный состав.
    steps: [
      [tap('.fold__btn', 'Супы'), exists('.cat__name')],
      [tap('.cat__name', 'Борщ'), exists('.cat__body')],
    ],
  },
  {
    name: 'dishes-remove',
    route: '/dishes',
    title: 'Блюда',
    ready: exists('.dish-group'),
    // Борщ → Котлета: у неё нет рецепта и состава, а калорийность другая — видны обе фразы (Р-73).
    steps: [
      [tap('.fold__btn', 'Супы'), exists('.cat__name')],
      [tap('.cat__name', 'Борщ'), exists('.cat__body')],
      [tap('.cat__remove .btn--danger'), exists('[name="dish-move-target"]')],
      [choose('dish-move-target', 'Котлета'), `${fieldFits('dish-move-target')} && /там пусто/.test(document.querySelector('.cat__remove').textContent)`],
    ],
  },
  {
    // «Заполнить с ИИ» (Р-79): чего не хватает, чипы, «Скопировать»; ответу в демо — «импорта нет».
    name: 'dishes-fill',
    route: '/dishes',
    title: 'Блюда',
    ready: exists('.dish-group'),
    steps: [
      [tap('.fold__btn', 'Заполнить с ИИ'), exists('.fill-parts')],
      [tap('.fill-parts .chip', 'Состав'), `document.querySelectorAll('.fill-parts .chip--on').length === 2`],
    ],
  },
  {
    // То же с ответом ИИ и сводкой. В демо импорта нет, поэтому — на пустой настоящей базе:
    // блюда заводятся тем же импортом, через «Настройки».
    name: 'dishes-fill-answer',
    route: '/settings',
    title: 'Настройки',
    ready: exists('.fold__btn'),
    steps: [
      [leaveDemo, `!${exists('.demo-bar')} && ${exists('.fold__btn')}`],
      [tap('.fold__btn', 'Экспорт и импорт'), `[...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim() === 'Импорт записей')`],
      [tap('.fold__btn', 'Импорт записей'), exists('.import__text')],
      [answer(['Чай', 'Вода', 'Борщ', 'Гречневая каша'].map((name) => ({ name }))), exists('.import__plan .btn--primary:enabled')],
      [tap('.import__plan .btn--primary'), `!${exists('.import__plan')}`],
      [() => run(`location.hash = '/dishes'`), `[...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim() === 'Заполнить с ИИ')`],
      [tap('.fold__btn', 'Заполнить с ИИ'), exists('[name="fill-answer"]')],
      [
        answer([
          { name: 'Чай', kcalPortion: 2 },
          { name: 'Вода', kcalPortion: 0 },
          { name: 'Борщ', portionGrams: 300, kcal100: 50 },
          { name: 'Гречка', portionGrams: 200, kcal100: 110 },
        ]),
        exists('.import__plan .btn--primary:enabled'),
      ],
    ],
  },
  { name: 'dishes-templates', route: '/dishes?v=templates', title: 'Блюда', ready: exists('.cat') },
  {
    // «Набранное не сохранено» (Р-91): название шаблона набрано, тап по вкладке — вопрос поверх экрана.
    name: 'leave',
    route: '/dishes?v=templates',
    title: 'Блюда',
    ready: exists('.cat'),
    steps: [
      [tap('.cat__name'), exists('[name="template-rename"]')],
      [
        () =>
          run(`(() => {
            const input = document.querySelector('[name="template-rename"]')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Воскресный завтрак')
            input.dispatchEvent(new Event('input', { bubbles: true }))
          })()`),
        `document.querySelector('[name="template-rename"]').value === 'Воскресный завтрак' && history.state?.leaveGuard !== undefined`,
      ],
      [tap('.tabs a', 'Неделя'), exists('dialog.leave[open]')],
    ],
  },
  { name: 'dishes-categories', route: '/dishes?v=categories', title: 'Блюда', ready: exists('.cat') },
  // «Кафе» (Р-84): список с «Другим местом», запись с места со звёздами, поиск с «Завести» под найденным.
  { name: 'dishes-cafe', route: '/dishes?v=cafe', title: 'Блюда', ready: exists('.cafe .fold__btn') },
  {
    name: 'dishes-cafe-record',
    route: '/dishes?v=cafe',
    title: 'Блюда',
    ready: exists('.cafe .fold__btn'),
    steps: [
      [tap('.cafe .fold__btn', 'Кофейня'), exists('.cafe section .btn')],
      [tap('.cafe section .btn','Записать здесь'), exists('.cafe-here > .chips:not([role]) .chip')],
      [tap('.cafe-here > .chips:not([role]) .chip'), exists('.cafe-here__last .star-btn')],
      [tap('.cafe-here__last [aria-label^="4 "]'), exists('.cafe-here__last [aria-pressed="true"]')],
    ],
  },
  {
    name: 'dishes-cafe-new',
    route: '/dishes?v=cafe&place=%D0%91%D1%83%D0%BB%D0%BE%D1%87%D0%BD%D0%B0%D1%8F',
    title: 'Блюда',
    ready: exists('.cafe-here .search'),
    steps: [
      [
        () =>
          run(`(() => {
            const input = document.querySelector('.cafe-here .search')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'кофе')
            input.dispatchEvent(new Event('input', { bubbles: true }))
          })()`),
        `${exists('.cafe-here .pick__found')} && ${exists('.cafe-here .pick__new')}`,
      ],
    ],
  },
  {
    // Записано найденное поиском, тапом со дна списка: поиск пуст, «записано» и звёзды — над панелью вкладок.
    name: 'dishes-cafe-found',
    route: '/dishes?v=cafe',
    title: 'Блюда',
    ready: exists('.cafe .fold__btn'),
    steps: [
      [tap('.cafe .fold__btn', 'Кофейня'), exists('.cafe section .btn')],
      [tap('.cafe section .btn', 'Записать здесь'), exists('.cafe-here .search')],
      [() => resize(PHONE_SHOT, 640), `innerHeight === 640`],
      [
        () =>
          run(`(() => {
            const input = document.querySelector('.cafe-here .search')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'а')
            input.dispatchEvent(new Event('input', { bubbles: true }))
          })()`),
        `document.querySelectorAll('.cafe-here .pick__found .chip').length > 10`,
      ],
      [
        () =>
          run(`(() => {
            scrollTo(0, document.documentElement.scrollHeight)
            const found = [...document.querySelectorAll('.cafe-here .pick__found .chip')]
            found.at(-1).click()
          })()`),
        `(() => {
          const stars = document.querySelector('.cafe-here__last .stars')?.getBoundingClientRect()
          const said = document.querySelector('.cafe-here__last p')?.getBoundingClientRect()
          const roof = document.querySelector('.demo-bar').getBoundingClientRect().bottom
          return document.querySelector('.cafe-here .search').value === '' && said?.top >= roof &&
            stars?.bottom <= document.querySelector('.tabs').getBoundingClientRect().top
        })()`,
      ],
    ],
  },
  {
    name: 'dishes-categories-remove',
    route: '/dishes?v=categories',
    title: 'Блюда',
    ready: exists('.cat'),
    steps: [
      [tap('.cat__name', 'Супы'), exists('.cat__body')],
      [tap('.cat__remove .btn--danger'), exists('[name="category-move-target"]')],
      [choose('category-move-target', 'Каши'), fieldFits('category-move-target')],
    ],
  },
  // «На выбранное» (Р-82) открыто само: в демо на неделю выбран куриный суп.
  { name: 'shopping', route: '/shopping', title: 'Покупки', ready: `${exists('.shop-pick')} && ${exists('.shop-item')}` },
  { name: 'shopping-usual', route: '/shopping?v=usual', title: 'Покупки', ready: `${exists('.shop__basis')} && ${exists('.shop-item')}` },
  {
    // Галочка с прошлого похода снята (Р-89): строка о ней и «Вернуть» над отделами.
    name: 'shopping-past',
    route: '/shopping',
    title: 'Покупки',
    ready: exists('.shop-item'),
    steps: [
      // Отметка и её день пишутся друг за другом: сдвигать день раньше, чем он записан, нельзя.
      [tap('.shop-item .check-btn'), `${exists('.shop-item--done')} && new Promise((done) => setTimeout(() => done(true), 500))`],
      [oldTrip, `!window.__before && ${exists('.shop__past')}`],
    ],
  },
  {
    // Выбраны ещё плов и лазанья: у неё нет состава — названа строкой, а не порциями.
    name: 'shopping-picked',
    route: '/shopping?v=cook',
    title: 'Покупки',
    ready: `${exists('.cook__week')} && ${exists('.cook__ideas .cook__row')}`,
    steps: [
      [tap('.cook__ideas .cook__pick'), `document.querySelectorAll('.cook__week .cook__row').length === 2`],
      [tap('.fold__btn', 'Есть рецепт, но ещё не ели'), `document.querySelectorAll('.cook__pick').length === 1`],
      [tap('.cook__pick'), `document.querySelectorAll('.cook__week .cook__row').length === 3`],
      [tap('.shop-views .chip', 'Покупки'), `document.querySelectorAll('.shop-pick').length === 2 && ${exists('.shop-picks .shop__dish')}`],
    ],
  },
  {
    // Выбранного нет: «Как обычно» без чипов вида и ссылка «Выбрать блюда на неделю».
    name: 'shopping-none',
    route: '/shopping?v=cook',
    title: 'Покупки',
    ready: exists('.cook__week'),
    steps: [
      [tap('.cook__drop'), `!${exists('.cook__week')}`],
      [tap('.shop-views .chip', 'Покупки'), `${exists('.shop__choose')} && ${exists('.shop-item')}`],
    ],
  },
  {
    name: 'shopping-grams',
    route: '/dishes',
    title: 'Блюда',
    ready: exists('.dish-group'),
    // В демо вес порции есть у всех; у гречки он стёрт формой — её записи в граммах названы на «Покупках».
    steps: [
      [tap('.fold__btn', 'Каши'), exists('.cat__name')],
      [tap('.cat__name', 'Гречка'), exists('.cat__body [name="dish-portionGrams"]')],
      [clear('dish-portionGrams'), `document.querySelector('.cat__body [name="dish-portionGrams"]').value === ''`],
      [tap('.cat__body button[type="submit"]', 'Сохранить'), `!${exists('.cat__body')}`],
      [
        () => run(`location.hash = '/shopping?v=usual'`),
        `${exists('.shop-item')} && [...document.querySelectorAll('.fold__btn')].some((el) => /в граммах без веса порции/.test(el.textContent))`,
      ],
    ],
  },
  {
    // Компот без состава убран в архив (Р-92): в списке без состава — с пометкой, под ссылкой — строка об архиве.
    name: 'shopping-archived',
    route: '/dishes?q=%D0%9A%D0%BE%D0%BC%D0%BF%D0%BE%D1%82',
    title: 'Блюда',
    ready: exists('.cat__name'),
    steps: [
      [tap('.cat__name', 'Компот'), exists('.cat__body')],
      [tap('.cat__body button', 'В архив'), `!${exists('.cat__body')}`],
      [
        () => run(`location.hash = '/shopping?v=usual'`),
        `${exists('.shop-item')} && [...document.querySelectorAll('.fold__btn')].some((el) => /без состава/.test(el.textContent))`,
      ],
      [
        () =>
          run(`[...document.querySelectorAll('.fold__btn')].find((el) => /без состава/.test(el.textContent)).click()`),
        `[...document.querySelectorAll('.shop__missing .shop__dish')].some((el) => el.textContent.trim() === 'Компот (в архиве)')`,
      ],
    ],
  },
  {
    // «Что приготовить» (Р-81): список недели, давний плов с раскрытым рецептом, лазанья — в блоке «ещё не ели».
    name: 'shopping-cook',
    route: '/shopping?v=cook',
    title: 'Покупки',
    ready: `${exists('.cook__week')} && ${exists('.cook__ideas .cook__row')}`,
    steps: [[tap('.cook__ideas .cook__open', 'Плов'), exists('.cook__recipe')]],
  },
  {
    // Плов выбран, а блюдо ищут поиском: в найденном — и выбранное, и без состава.
    name: 'shopping-cook-search',
    route: '/shopping?v=cook',
    title: 'Покупки',
    ready: `${exists('.cook__week')} && ${exists('.cook__ideas .cook__row')}`,
    steps: [
      [tap('.cook__ideas .cook__pick'), `document.querySelectorAll('.cook__week .cook__row').length === 2`],
      [
        () =>
          run(`(() => {
            const input = document.querySelector('.cook .search')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'к')
            input.dispatchEvent(new Event('input', { bubbles: true }))
          })()`),
        `${exists('.cook__picked')} && !${exists('.cook__ideas')}`,
      ],
    ],
  },
  { name: 'feed', route: '/feed', title: 'Лента', ready: exists('.feed__row') },
  { name: 'settings', route: '/settings', title: 'Настройки', ready: exists('.fold__btn') },
  {
    name: 'settings-deleted',
    route: '/',
    title: 'Сегодня',
    ready: exists('.meal__records'),
    // Очищенный приём и удалённое блюдо — строка с несколькими записями и строка с одной.
    steps: [
      [
        async () => {
          await run(`window.confirm = () => true`)
          await tap('.meal button', 'Очистить')()
        },
        // `p` — полоса демо тоже role="status".
        `/очищен/.test(document.querySelector('p[role="status"]')?.textContent ?? '')`,
      ],
      [() => run(`location.hash = '/settings'`), `document.querySelector('h1')?.textContent.trim() === 'Настройки'`],
      [tap('.fold__btn', 'Недавно удалённое'), exists('.deleted__row')],
    ],
  },
  { name: 'help', route: '/help', title: 'Справка', ready: exists('.fold__btn') },
  {
    name: 'ai',
    route: '/ai',
    title: 'Спросить ИИ',
    // «Собираю записи…» сменилось размером текста.
    ready: `/знак/.test(document.querySelector('#root')?.textContent ?? '')`,
  },
  {
    // «Напоминания» с включённым звонком (Р-77). В демо звонка нет, поэтому экран — на пустой
    // настоящей базе: признак «включён» кладётся в базу клиента, а сервер «не отвечает» —
    // так видна и строка об этом. Последним: `turnBellOn` подменяет сеть до конца запуска.
    name: 'settings-reminders',
    route: '/settings',
    title: 'Настройки',
    ready: exists('.fold__btn'),
    steps: [
      // Итог «включены» — раздел дочитал своё состояние: раньше тап по нему пропал бы.
      [turnBellOn, `!${exists('.demo-bar')} && /включены, в \\d/.test(document.querySelector('#root')?.textContent ?? '')`],
      [tap('.fold__btn', 'Напоминания'), exists('input[type="time"]')],
    ],
  },
]

// ─── Браузер ───────────────────────────────────────────────────────────────

const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function findBrowser() {
  const found = BROWSERS.find((path) => path && existsSync(path))
  if (!found) throw new Error('Браузер на Chromium не найден. Укажите путь в переменной CHROME_PATH.')
  return found
}

/**
 * Собирает и поднимает просмотр. Сборка — во временную папку, а не в `dist`:
 * дата в ней ненастоящая, и попасть в просмотр или на сайт она не должна.
 */
async function startServer(outDir) {
  await build({
    root: ROOT,
    logLevel: 'warn',
    define: { __BUILD_TIME__: JSON.stringify(new Date(NOW).toISOString()) },
    build: { outDir, emptyOutDir: true },
  })
  const started = await preview({ root: ROOT, build: { outDir } })
  const url = started.resolvedUrls?.local?.[0]
  if (!url) {
    await started.close()
    throw new Error('Сервер просмотра не назвал адрес')
  }
  return { server: started, url }
}

async function pageSocket() {
  for (let i = 0; i < 40; i++) {
    try {
      const tabs = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json())
      const page = tabs.find((tab) => tab.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // Браузер ещё не открыл порт.
    }
    await sleep(250)
  }
  throw new Error('Браузер не отдал порт отладки')
}

/** Ошибки запуска: консоль, не открывшийся экран, запрос наружу. Любая — код 1. */
const problems = []

/** Что снимается сейчас — чтобы ошибка консоли называла свой экран. */
let current = 'запуск'
const problem = (text) => problems.push(`${current}: ${text}`)

let app = ''
let socket
let seq = 0
const waiting = new Map()

function connect(url) {
  socket = new WebSocket(url)
  socket.onmessage = (event) => {
    const { id, method, params, result, error } = JSON.parse(event.data)
    if (id !== undefined) {
      waiting.get(id)?.({ result, error })
      waiting.delete(id)
      return
    }
    if (method === 'Runtime.exceptionThrown') {
      problem(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      problem(params.args.map((arg) => arg.value ?? arg.description).join(' '))
    }
    if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      problem(`${params.entry.text} ${params.entry.url ?? ''}`.trim())
    }
    if (method === 'Network.requestWillBeSent') {
      const { protocol, origin } = new URL(params.request.url)
      if (protocol.startsWith('http') && origin !== new URL(app).origin) problem(`запрос наружу: ${params.request.url}`)
    }
  }
  return new Promise((done, fail) => {
    socket.onopen = done
    socket.onerror = () => fail(new Error('Браузер не принял соединение'))
  })
}

/** Команда браузеру. Без ответа за минуту — ошибка: упавшая вкладка молчит вечно. */
function send(method, params = {}) {
  const id = ++seq
  return new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`браузер не ответил на ${method}`)), 60000)
    waiting.set(id, ({ result, error }) => {
      clearTimeout(timer)
      if (error) fail(new Error(`${method}: ${error.message}`))
      else done(result)
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

/** Выполняет выражение на странице; исключение там — исключение здесь. */
async function run(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

/** Ждёт, пока выражение не станет истинным. Ошибка посреди перезагрузки — не конец: опрос идёт дальше. */
async function waitFor(expression, what) {
  const until = Date.now() + WAIT_MS
  while (Date.now() < until) {
    if ((await run(expression).catch(() => false)) === true) return
    await sleep(100)
  }
  throw new Error(`не дождался за ${WAIT_MS / 1000} с: ${what}`)
}

/** Шрифты загружены, а текст и высота страницы перестали меняться. */
async function settled() {
  await run(`(async () => {
    await document.fonts.ready
    const look = () => document.documentElement.scrollHeight + document.querySelector('#root').innerText
    let last = look()
    let same = 0
    for (let i = 0; i < 100 && same < 4; i++) {
      await new Promise((done) => setTimeout(done, 60))
      const now = look()
      same = now === last ? same + 1 : 0
      last = now
    }
    if (same < 4) throw new Error('экран не перестаёт меняться')
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  })()`)
}

// ─── Замер ─────────────────────────────────────────────────────────────────

/** Надписи, которым нельзя быть шире своего места: кнопки, чипы, вкладки, подписи, заголовки. */
const CAPTIONS = 'button, a, label, label > span, legend, th, dt, h1, h2, h3, .chip, .btn, .fold__summary, .pick__label'

/**
 * Считается на странице. Ширина окна — `clientWidth`, а не `innerWidth`:
 * на телефоне вылезшее вбок уменьшает страницу, и `innerWidth` растёт вместе
 * с ним. Внутри блока, который листается вбок намеренно, край не проверяется.
 * Из вложенных за краем назван внешний, из надписей — самая внутренняя.
 */
const MEASURE = `(() => {
  const page = document.documentElement
  const width = page.clientWidth
  const root = document.querySelector('#root')
  const found = []
  const named = (el) => {
    const text = (el.textContent.trim() || el.getAttribute('aria-label') || el.getAttribute('name') || '').replace(/\\s+/g, ' ')
    const classes = (el.getAttribute('class') ?? '').trim().split(/\\s+/).filter(Boolean)
    return [el.tagName.toLowerCase(), ...classes].join('.') + ' «' + (text.length > 60 ? text.slice(0, 60) + '…' : text) + '»'
  }
  const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  const scrolls = (el) => /auto|scroll/.test(getComputedStyle(el).overflowX)
  const inScroller = (el) => {
    for (let up = el.parentElement; up && up !== page; up = up.parentElement) if (scrolls(up)) return true
    return false
  }

  const sideways = page.scrollWidth - width
  if (sideways > 0) found.push({ what: 'страница листается вбок', element: 'страница', by: sideways })

  const out = new Set()
  for (const el of root.querySelectorAll('*')) {
    if (!visible(el)) continue
    const box = el.getBoundingClientRect()
    const by = Math.max(box.right - width, -box.left)
    if (box.width === 0 || box.height === 0 || by <= 0.5) continue
    out.add(el)
    let nested = false
    for (let up = el.parentElement; up && !nested; up = up.parentElement) nested = out.has(up)
    if (!nested && !inScroller(el)) found.push({ what: 'за краем окна', element: named(el), by: Math.ceil(by) })
  }

  // Рамка формы стоит с отступом от края окна: вылезшее из неё за край может и не выйти.
  for (const el of root.querySelectorAll('.form .btn')) {
    if (!visible(el)) continue
    const box = el.getBoundingClientRect()
    const frame = el.closest('.form').getBoundingClientRect()
    const by = Math.max(box.right - frame.right, frame.left - box.left)
    if (by > 0.5) found.push({ what: 'за рамкой формы', element: named(el), by: Math.ceil(by) })
    if (box.height < 44) found.push({ what: 'ниже 44 px', element: named(el), by: Math.ceil(44 - box.height) })
  }

  // Блок «Калории», норма и дни калорий на «Неделе», «Заполнить с ИИ», «Как обычно?», карточка после перерыва, «Кафе», «Покупки» на выбранное, «Что приготовить» и вопрос «Набранное не сохранено»: кнопки, поля и ссылки — под палец.
  for (const el of root.querySelectorAll('.leave button, .cafe button, .cafe input, .cafe-here button, .cafe-here input, .kcal a, .kcal button, .kcal input, .norm--kcal button, .week-kcal a, .import button, .import textarea, .usual__row button, .usual__all, .quiet a, .shop-views button, .shop-kinds button, .shop-picks button, .shop-picks a, .shop__choose, .shop__past button, .cook button, .cook input, .cook__fill, .shop__fill, .shop__missing a')) {
    const { height } = el.getBoundingClientRect()
    if (visible(el) && height < 44) found.push({ what: 'ниже 44 px', element: named(el), by: Math.ceil(44 - height) })
  }

  const wide = []
  for (const el of [...root.querySelectorAll(${JSON.stringify(CAPTIONS)})].reverse()) {
    if (!visible(el) || getComputedStyle(el).display === 'inline' || scrolls(el)) continue
    const by = el.scrollWidth - el.clientWidth
    if (by <= 0 || wide.some((inner) => el.contains(inner))) continue
    wide.push(el)
    found.push({ what: 'надпись шире места', element: named(el), by })
  }
  return found
})()`

/** Нарушения, которых нет в `KNOWN`, и известные: строка → сколько таких же элементов на экране. */
const fresh = new Map()
const known = new Map()
const seenKnown = new Set()

async function measure(screen, view, width) {
  for (const each of await run(MEASURE)) {
    const row = `${screen}, ${view}, ${width} px: ${each.what} на ${each.by} px — ${each.element}`
    const entry = KNOWN.find((one) => one.screen === screen && one.width === width && one.element === each.element)
    if (entry) seenKnown.add(entry)
    const list = entry ? known : fresh
    list.set(row, (list.get(row) ?? 0) + 1)
  }
}

// ─── Снимок ────────────────────────────────────────────────────────────────

const resize = (width, height) =>
  send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: width < DESKTOP ? 2 : 1,
    mobile: width < DESKTOP,
  })

let taken = 0

/**
 * Вся высота страницы. Окно вытягивается до высоты документа, а не склеивается
 * из прокрутки: закреплённые полоса демо и вкладки встают по краям снимка.
 */
async function shoot(name, width) {
  const height = await run('document.documentElement.scrollHeight')
  await resize(width, height)
  await settled()
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height, scale: 1 },
  })
  writeFileSync(join(SHOTS, `${name}-${width}.png`), Buffer.from(data, 'base64'))
  taken++
}

/** Замер на всех ширинах и снимки на своих — одного вида экрана. */
async function capture(screen, view, shotWidths) {
  for (const width of WIDTHS) {
    await resize(width, WINDOW_HEIGHT)
    await settled()
    await measure(screen, view, width)
    if (shotWidths.includes(width)) await shoot(`${screen}-${view}`, width)
  }
}

/**
 * Разворачивает всё, что свёрнуто, — вложенное тоже. Приём на «Сегодня» открыт
 * всегда один: открытый остаётся, нет открытого — открывается первый.
 */
async function unfoldAll() {
  await run(`(() => {
    const meals = [...document.querySelectorAll('.meal > .fold__head > .fold__btn')]
    if (meals.every((el) => el.getAttribute('aria-expanded') === 'false')) meals[0]?.click()
  })()`)
  for (let depth = 0; depth < 10; depth++) {
    await settled()
    const opened = await run(`(() => {
      const closed = [...document.querySelectorAll('.fold__btn[aria-expanded="false"]')]
        .filter((el) => !el.matches('.meal > .fold__head > .fold__btn'))
      closed.forEach((el) => el.click())
      return closed.length
    })()`)
    if (opened === 0) return
  }
  throw new Error('блоки не разворачиваются до конца')
}

/**
 * Чистый профиль и вход в демо предложением первого запуска. Работник сайта
 * должен встать до входа: иначе он досчитывается после перезагрузки и может
 * перезагрузить страницу ещё раз — посреди снимка.
 */
async function enterDemo() {
  await send('Page.navigate', { url: 'about:blank' })
  await send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'all' })
  await resize(PHONE_SHOT, WINDOW_HEIGHT)
  await send('Page.navigate', { url: app })
  await waitFor(exists('.demo-offer .btn--primary'), 'предложение «Открыть демо»')
  await waitFor(`navigator.serviceWorker.ready.then((each) => each.active?.state === 'activated')`, 'работник сайта')
  await tap('.demo-offer .btn--primary')()
  await waitFor(`${exists('.demo-bar')} && ${exists('.meal')}`, 'приёмы на «Сегодня» в демо')

  // «Понятно» — у «Что нового» и приветствия: они встают над приёмами. В демо их нет (Я-64 «FamilyCore»),
  // но появятся — закрываются, как это делает человек; сам список виден в «Настройках».
  const news = `[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Понятно')`
  await settled()
  if (!(await run(news))) return
  await tap('button', 'Понятно')()
  await waitFor(`!${news}`, '«Сегодня» без «Понятно»')
}

async function take({ name, route, title, ready, steps = [] }) {
  await enterDemo()
  await run(`location.hash = ${JSON.stringify(route)}`)
  await waitFor(
    `document.querySelector('h1')?.textContent.trim() === ${JSON.stringify(title)} && (${ready})`,
    `экран «${title}»`,
  )
  for (const [act, until] of steps) {
    await act()
    await waitFor(until, `экран «${title}» после нажатия`)
  }

  await capture(name, 'start', [PHONE_SHOT, DESKTOP_SHOT])
  if (await run(exists('.fold__btn'))) {
    await unfoldAll()
    await capture(name, 'open', [PHONE_SHOT])
  }
}

// ─── Запуск ────────────────────────────────────────────────────────────────

const only = process.argv[2]
const screens = only ? SCREENS.filter((screen) => screen.name.startsWith(only)) : SCREENS
if (screens.length === 0) {
  console.log(`Экрана «${only}» нет. Есть: ${SCREENS.map((screen) => screen.name).join(', ')}`)
  process.exit(1)
}

let server
let browser
const temp = mkdtempSync(join(tmpdir(), 'trapeza-shots-'))

try {
  const started = await startServer(join(temp, 'dist'))
  server = started.server
  app = started.url

  browser = spawn(
    findBrowser(),
    [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      // Пустой временный профиль: настоящих данных в нём нет и быть не должно.
      `--user-data-dir=${join(temp, 'profile')}`,
      // Наружу — никуда, в том числе самому браузеру.
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      '--lang=ru-RU',
      '--hide-scrollbars',
      '--no-first-run',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore', env: { ...process.env, LANGUAGE: 'ru' } },
  )

  await connect(await pageSocket())
  for (const domain of ['Runtime', 'Page', 'Log', 'Network']) await send(`${domain}.enable`)
  await send('Emulation.setTimezoneOverride', { timezoneId: TIMEZONE })
  await send('Emulation.setLocaleOverride', { locale: 'ru-RU' })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `{
      // Экран бывает снят с начатой формой: дальше — без вопроса браузера о несохранённом. Раньше приложения:
      // слушатели окна идут по порядку.
      addEventListener('beforeunload', (event) => event.stopImmediatePropagation())
      const now = ${Date.parse(NOW)}
      globalThis.Date = class extends Date {
        constructor(...args) {
          super(...(args.length === 0 ? [now] : args))
        }
        static now() {
          return now
        }
      }
    }`,
  })

  // Полный запуск начинает с пустой папки: снимок убранного экрана в ней не живёт.
  if (!only) rmSync(SHOTS, { recursive: true, force: true })
  mkdirSync(SHOTS, { recursive: true })

  for (const screen of screens) {
    current = screen.name
    try {
      await take(screen)
      console.log(`  снят ${screen.name}`)
    } catch (failure) {
      problem(failure instanceof Error ? failure.message : String(failure))
      console.log(`НЕТ  ${screen.name}`)
    }
  }
} catch (failure) {
  problem(failure instanceof Error ? failure.message : String(failure))
} finally {
  socket?.close()
  browser?.kill()
  await server?.close()
}

// Браузер отпускает профиль не мгновенно, и на Windows удаление сразу после
// kill падает. Не удалось — не беда: это папка во временных.
await sleep(500)
try {
  rmSync(temp, { recursive: true, force: true })
} catch {
  // Останется до следующей уборки временных файлов.
}

const gone = KNOWN.filter((entry) => screens.some((screen) => screen.name === entry.screen) && !seenKnown.has(entry))
const print = (title, rows) => {
  if (rows.length > 0) console.log(`\n${title}\n${rows.map((row) => `  ${row}`).join('\n')}`)
}
const counted = (list) => [...list].map(([row, times]) => (times > 1 ? `${row} — таких ${times}` : row))
print('Известные нарушения (KNOWN):', counted(known))
// Не встретилось — не ошибка: на другом компьютере другой шрифт, и надпись может поместиться.
print('Есть в KNOWN, но не встретились — если починены, уберите:', gone.map((each) => `${each.screen}, ${each.width} px — ${each.element}`))
print('Новые нарушения вёрстки:', counted(fresh))
print('Ошибки:', problems)

const bad = fresh.size > 0 || problems.length > 0
console.log(
  `\n${bad ? 'Не прошло' : 'Готово'}: экранов ${screens.length}, снимков ${taken} в shots/, ` +
    `нарушений новых ${fresh.size}, известных ${known.size}, ошибок ${problems.length}`,
)
process.exit(bad ? 1 : 0)
