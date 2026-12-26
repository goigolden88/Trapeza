/**
 * Прогон собранного приложения в настоящем браузере.
 *
 * Зачем он есть. Тестов React-экранов в проекте нет и не будет: сломанный
 * экран виден в тот же день, а тесты экранов — самый хрупкий их вид. Но
 * «виден в тот же день» — это день, потраченный на выяснение, вместо минуты
 * до пуша. Этот скрипт закрывает разрыв: он не проверяет вёрстку и не
 * заменяет тесты расчёта, он отвечает на один вопрос — открывается ли
 * приложение и не падает ли оно на обычном пути.
 *
 * Почему не Playwright. Ради одного сценария он тянет свой Chromium
 * и сотню мегабайт в devDependencies. Здесь — уже установленный браузер
 * и протокол отладки поверх WebSocket, встроенного в Node 22+.
 * Ни одной зависимости.
 *
 * Данные не трогает: браузер запускается с пустым временным профилем,
 * и IndexedDB у него свой. На базу в твоём обычном браузере он повлиять
 * не может.
 *
 * Запуск: `npm run smoke`. Собирает сам, поэтому проверяет ровно тот код,
 * который лежит в `src/` сейчас. Падает с ненулевым кодом, если браузер
 * сообщил об ошибке или проверка не сошлась.
 *
 * Сценарии идут частями — несколько браузеров разом (`smoke-parts.mjs`), у
 * каждой части своя пустая база. Состав частей — `PARTS` внизу файла; новый
 * сценарий вписать туда, иначе прогон упадёт. Одна часть: `npm run smoke -- place`.
 *
 * Обвязка — из «Делу Время» с d86f0aa как есть (Р-06); сценарий — этого
 * проекта. Проверки прибавляются вместе с экранами, по этапам (Р-16).
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { build, preview } from 'vite'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportPart, runSteps, splitRun } from './smoke-parts.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Копия настоящих данных для прогона экранов:
 * `npm run smoke -- --data <файл>`. Путь — от того места, где набрали
 * команду. Нет ключа — обычный сценарий.
 */
const DATA_AT = process.argv.indexOf('--data')
const DATA =
  DATA_AT === -1 ? null : resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[DATA_AT + 1] ?? '')

/**
 * Начала первых строк двух последних записей «Что нового» — из исходника:
 * проверка «копия без прочитанного видит только последнюю» не устаревает
 * с каждой новой записью. Из прогона «Делу Время» с d86f0aa.
 */
const [PREVIOUS_CHANGE, LATEST_CHANGE] = (() => {
  const source = readFileSync(join(ROOT, 'src/changes.ts'), 'utf8')
  const firsts = source
    .split('lines: [')
    .slice(1)
    .map((block) => /'([^']+)'/.exec(block)?.[1] ?? '')
  return firsts.slice(-2).map((text) => text.slice(0, 40))
})()

/** Адрес собранного приложения. Заполняется, когда поднимется сервер. */
let APP = ''

/**
 * Где искать браузер. Годится любой на Chromium: Chrome, Edge, Chromium.
 * Свой путь задаётся переменной CHROME_PATH.
 */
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

/** Отладочный вывод: `SMOKE_DEBUG=1 npm run smoke`. Без переменной молчит. */
const debug = (text) => {
  if (process.env.SMOKE_DEBUG) console.log(`[debug] ${text}`)
}

// ─── Запуск ────────────────────────────────────────────────────────────────

function findBrowser() {
  const found = BROWSERS.find((path) => path && existsSync(path))
  if (!found) {
    throw new Error(
      'Браузер на Chromium не найден. Укажите путь в переменной CHROME_PATH.',
    )
  }
  return found
}

/**
 * Поднимает просмотр собранного приложения.
 *
 * Через API Vite, а не отдельным процессом `npm run preview`: на Windows
 * Node не запускает `.cmd` без оболочки, а с оболочкой ругается на
 * аргументы. Заодно адрес берётся у самого сервера — вместе с `base`
 * из vite.config.ts, и держать его копию здесь не нужно.
 */
async function startServer() {
  // Порт — любой свободный: части идут разом, и рядом может идти другой прогон.
  const server = await preview({ root: ROOT, preview: { port: 0 } })
  const url = server.resolvedUrls?.local?.[0]
  if (!url) {
    await server.close()
    throw new Error('Сервер просмотра не назвал адрес')
  }

  APP = url
  return server
}

/** Адрес вкладки в протоколе отладки. Порт браузер выбирает сам и пишет в профиль. */
async function pageSocket() {
  for (let i = 0; i < 120; i++) {
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const page = tabs.find((tab) => tab.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // Браузер ещё не открыл порт.
    }
    await sleep(250)
  }
  throw new Error('Браузер не отдал порт отладки')
}

// ─── Разговор с браузером ──────────────────────────────────────────────────

/** Ошибки, о которых сообщил сам браузер. Любая из них валит прогон. */
const problems = []

/** Проверки сценария: что должно было оказаться на экране. */
const checks = []

function check(what, passed, seen = '') {
  checks.push({ what, passed, seen })}

let socket
let seq = 0
const waiting = new Map()

function connect(url) {
  socket = new WebSocket(url)

  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)

    if (message.id !== undefined) {
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
      return
    }

    // Запрос страницы к GitHub — отвечает подставной репозиторий прогона.
    if (message.method === 'Fetch.requestPaused') {
      void onGitHub(message.params)
      return
    }

    // Звонок в прогоне не включают (Р-77): страница, позвавшая сервер, — ошибка, в демо тоже.
    if (message.method === 'Network.requestWillBeSent' && message.params.request.url.includes('//zvonok.')) {
      problems.push(`запрос к серверу звонков: ${message.params.request.url}`)
    }

    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails
      problems.push(details.exception?.description ?? details.text)
    }

    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '))
    }
  }

  return new Promise((done, fail) => {
    socket.onopen = done
    socket.onerror = fail
  })
}

function send(method, params = {}) {
  const id = ++seq
  return new Promise((done) => {
    waiting.set(id, (message) => done(message.result))
    socket.send(JSON.stringify({ id, method, params }))
  })
}

/**
 * Выполняет выражение на странице.
 *
 * Исключение здесь — тоже ошибка прогона: если сценарий не нашёл кнопку,
 * значит экран не тот, каким его считали.
 */
async function run(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    problems.push(result.exceptionDetails.exception?.description ?? 'ошибка в сценарии')
    return null
  }
  return result.result.value
}

/**
 * Помощники, доступные внутри каждого шага сценария.
 *
 * `set` пишет в поле так, как это делает человек: React слушает не
 * присваивание `value`, а событие с нативного сеттера. `blur` через
 * focusout по той же причине — обычный blur не всплывает, и onBlur
 * его не увидит.
 */
const HELPERS = `
  const set = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const blur = (el) => {
    el.blur()
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  }
  const byText = (tag, label) =>
    [...document.querySelectorAll(tag)].find((el) => el.textContent.trim() === label)
  const startsWith = (tag, prefix) =>
    [...document.querySelectorAll(tag)].find((el) => el.textContent.trim().startsWith(prefix))
`

// Точка с запятой между помощниками и шагом: шаг, начатый с `[` или `(`,
// иначе склеился бы с последней строкой помощников в одно выражение.
const act = (body) => run(`(() => {${HELPERS};\n${body}\n})()`)

/** Текст всего экрана. По нему и делаются проверки. */
const screen = () => run('document.querySelector("#root")?.innerText ?? ""')

/**
 * Есть ли на экране такой текст.
 *
 * Сравнение без учёта регистра и неразрывных пробелов. Заголовки блоков
 * рисуются капителью средствами CSS, и `innerText` отдаёт их прописными;
 * суммы пишутся с неразрывным пробелом между разрядами. Ни то ни другое
 * к смыслу проверки отношения не имеет, а ловушка тут злая: проверка вида
 * «этого текста больше нет» проходит ложно просто потому, что регистр
 * оказался другим.
 */
function has(text, needle) {
  const flat = (value) => value.replace(/\u00A0/g, ' ').toLowerCase()
  return flat(text).includes(flat(needle))
}

/** Переход по хеш-роутингу с ожиданием перерисовки. */
async function go(hash) {
  await run(`location.hash = ${JSON.stringify(hash)}`)
  await sleep(700)
}

/** Разворачивает блок по заголовку, если он свёрнут. */
async function unfold(title) {
  await act(`
    const button = [...document.querySelectorAll('.fold__btn')]
      .find((el) => el.textContent.trim() === ${JSON.stringify(title)})
    if (button?.getAttribute('aria-expanded') === 'false') button.click()
  `)
  await sleep(400)
}

/**
 * Тап по блюду в открытом приёме (Р-26). Блюда нет на виду — оно в свёрнутой
 * категории: категории выбора разворачиваются, как это сделал бы человек.
 */
async function tapChip(name) {
  const find = `[...document.querySelectorAll('.meal__pick .chip')].find((el) => el.textContent.trim() === ${JSON.stringify(name)})`
  if (!(await run(`${find} !== undefined`))) {
    await act(`document.querySelectorAll('.meal__pick .fold__btn[aria-expanded="false"]').forEach((el) => el.click())`)
    await sleep(400)
  }
  await act(`${find}?.click()`)
}

/** Одно измерение на телефонах разной ширины; потом — окно как было. */
async function atWidths(widths, expression) {
  const found = []
  for (const width of widths) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 2, mobile: true })
    await sleep(500)
    found.push({ width, seen: await run(expression) })
  }
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(500)
  return found
}

/**
 * Выражение: помещаются ли видимые элементы — чьи надписи вылезли (`cut`),
 * кто за краем окна (`outside`), какие кнопки ниже 44 пикселей (`small`),
 * сколько страница листается вбок (`sideways`).
 */
const fitOf = (selector) => `(() => {
  const list = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => el.offsetParent !== null)
  const names = (each) => each.map((el) => el.textContent.trim())
  const box = (el) => el.getBoundingClientRect()
  return {
    count: list.length,
    cut: names(list.filter((el) => el.scrollWidth > el.clientWidth)),
    outside: names(list.filter((el) => box(el).left < 0 || box(el).right > innerWidth)),
    small: names(list.filter((el) => el.tagName === 'BUTTON' && box(el).height < 44)),
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }
})()`

/** Измеренное `fitOf` — без нарушений, и было что мерить. */
const fits = (seen) =>
  seen?.count > 0 && seen.cut.length === 0 && seen.outside.length === 0 && seen.small.length === 0 && seen.sideways === 0

/** Сколько ждать появления проверяемого, мс. Дольше — это уже поломка, а не медленный сервер. */
const WAIT_MS = 20000

/**
 * Ждёт, пока выражение на странице не станет истинным, но не дольше `WAIT_MS`.
 *
 * Фиксированная пауза после загрузки ломается на медленных серверах CI:
 * экран появляется позже, и проверка читает ещё пустую страницу. Здесь
 * ждут самого проверяемого. Ошибка выполнения посреди перезагрузки
 * (контекст страницы ушёл) — не конец: опрос продолжается.
 *
 * Истечение срока валит прогон отдельной ошибкой: иначе проверка вида
 * «этого текста нет» прошла бы ложно на странице, которая так и не открылась.
 */
async function waitFor(expression, what) {
  const until = Date.now() + WAIT_MS
  while (Date.now() < until) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true })
    if (result?.result?.value === true) return true
    await sleep(100)
  }
  problems.push(`не дождался за ${WAIT_MS / 1000} с: ${what}`)
  return false
}

/** Приложение нарисовало «Сегодня» с данными: приёмы выводятся только после чтения базы. */
const TODAY_READY = `document.querySelector('.meal') !== null`

/**
 * Ждёт, пока откроется новая страница: старая отдаёт метку `__smokeOld`,
 * у новой её нет. Затем — загрузка закончена, в корне есть текст и,
 * если задано, выполняется `until` (выражение на странице).
 */
async function loaded(until = 'true', what = 'страница') {
  await waitFor(
    `!window.__smokeOld && document.readyState === 'complete' &&
      (document.querySelector('#root')?.innerText ?? '').trim() !== '' && (${until})`,
    what,
  )
}

/** Помечает текущую страницу, чтобы `loaded` отличил её от новой. */
const markOld = () => send('Runtime.evaluate', { expression: 'window.__smokeOld = true' })

/**
 * Полная загрузка страницы по адресу — как её открывает Android
 * из ярлыка. Адрес должен отличаться от текущего не только
 * хешем: иначе браузер сменит хеш без загрузки, и приём проверен не будет.
 * Возвращает управление, когда виден `until` (по умолчанию — «Сегодня» с приёмами).
 */
async function open(url, until = TODAY_READY, what = 'приёмы на «Сегодня»') {
  await markOld()
  await send('Page.navigate', { url })
  await loaded(until, what)
}

/** Перезагрузка страницы с ожиданием того же, что у `open`. */
async function reload(until = TODAY_READY, what = 'приёмы на «Сегодня»') {
  await markOld()
  await send('Page.reload')
  await loaded(until, what)
}

/**
 * Короткая выдержка для проверок «этого нет на экране»: у такого признака
 * положительного знака нет, и приёмы на экране ещё не значат, что
 * приветствие и «Что нового» дочитали свои ключи из базы. Они читают её
 * в тот же момент, что и приёмы, — хватает малого запаса, не секунд.
 */
const settle = () => sleep(300)

/** Сеть вкл/выкл — для проверки работы из кеша service worker. */
async function offline(on) {
  await send('Network.enable')
  await send('Network.emulateNetworkConditions', {
    offline: on,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
}

// ─── Подставной GitHub ─────────────────────────────────────────────────────

/**
 * Репозиторий данных в памяти прогона (Этап 2). Блок взят из прогона
 * «Делу Время» с d86f0aa; своё — только имя репозитория. Запросы страницы
 * к api.github.com перехватываются протоколом отладки и обслуживаются
 * здесь: сеть не нужна, настоящий репозиторий не трогается.
 *
 * Отвечает теми кодами, что GitHub: 409 «Git Repository is empty» у пустого
 * репозитория — ровно на нём споткнулась первая интеграция «Дневников»,
 * 422 на сдвиг ветки не с головы, 401 на чужой токен. Отпечаток файла —
 * настоящий git blob sha: по нему приложение решает, что скачивать
 * и что отправлять.
 */
const GOOD_TOKEN = 'github_pat_smoke'
const REPO = 'me/trapeza-data'
const TOKEN_EXPIRES = '2027-09-01 12:00:00 +0300'

const github = {
  /** Голова ветки main. Null — в репозитории ни одного коммита. */
  head: null,
  /** sha коммита → { tree, parent, message } */
  commits: new Map(),
  /** sha дерева → Map путь → sha файла */
  trees: new Map(),
  /** sha файла → содержимое */
  blobs: new Map(),
  /** Токен не принимается — 401 на всё. */
  reject: false,
  /** Связи нет — запрос обрывается, как без сети. */
  down: false,
  /** Сколько запросов страницы перехвачено: в демо их не должно прибавиться. */
  requests: 0,
  seq: 0,
}

function blobSha(content) {
  const body = Buffer.from(content, 'utf8')
  return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest('hex')
}

function nextSha(kind) {
  github.seq += 1
  return createHash('sha1').update(`${kind}:${github.seq}`).digest('hex')
}

function putBlob(content) {
  const sha = blobSha(content)
  github.blobs.set(sha, content)
  return sha
}

function putTree(files) {
  const sha = nextSha('tree')
  github.trees.set(sha, files)
  return sha
}

function putCommit(tree, parent, message) {
  const sha = nextSha('commit')
  github.commits.set(sha, { tree, parent, message })
  return sha
}

/** Файлы дерева — по sha дерева или коммита: GitHub принимает оба. */
function filesAt(sha) {
  return github.trees.get(sha) ?? github.trees.get(github.commits.get(sha)?.tree) ?? new Map()
}

/** Файлы на голове ветки: путь → содержимое. */
function repoFiles() {
  return Object.fromEntries([...filesAt(github.head)].map(([path, sha]) => [path, github.blobs.get(sha)]))
}

/** Записи файла на голове ветки. Нет файла — пусто, не JSON — null. */
function repoRecords(path) {
  try {
    return JSON.parse(repoFiles()[path] ?? '[]')
  } catch {
    return null
  }
}

function commitCount() {
  let count = 0
  for (let sha = github.head; sha; sha = github.commits.get(sha)?.parent ?? null) count += 1
  return count
}

/** Коммит «с другого устройства» — прямо в ветку, мимо приложения. */
function commitFromOtherDevice(changes) {
  const files = new Map(filesAt(github.head))
  for (const [path, records] of Object.entries(changes)) {
    files.set(path, putBlob(`${JSON.stringify(records, null, 2)}\n`))
  }
  github.head = putCommit(putTree(files), github.head, 'Другое устройство')
}

/** Ответ на запрос приложения: { status, body }. */
function answer(request, text) {
  const auth = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
  if (github.reject || auth !== `Bearer ${GOOD_TOKEN}`) return { status: 401, body: { message: 'Bad credentials' } }

  const method = request.method
  const path = new URL(request.url).pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '')
  const data = text ? JSON.parse(text) : {}
  let match

  if (method === 'GET' && path === '') {
    return {
      status: 200,
      body: { full_name: REPO, private: true, default_branch: 'main', permissions: { push: true } },
    }
  }

  if (method === 'GET' && path === '/git/ref/heads/main') {
    return github.head
      ? { status: 200, body: { object: { sha: github.head } } }
      : { status: 409, body: { message: 'Git Repository is empty.' } }
  }

  if (method === 'PUT' && path.startsWith('/contents/')) {
    if (github.head) return { status: 422, body: { message: 'Invalid request. "sha" wasn\'t supplied.' } }
    const file = decodeURIComponent(path.slice('/contents/'.length))
    const content = Buffer.from(data.content, 'base64').toString('utf8')
    github.head = putCommit(putTree(new Map([[file, putBlob(content)]])), null, data.message)
    return { status: 201, body: { commit: { sha: github.head } } }
  }

  if (method === 'GET' && (match = /^\/git\/trees\/(\w+)$/.exec(path))) {
    const files = filesAt(match[1])
    // Как у GitHub: с recursive=1 в дереве и каталоги — приложение их отбрасывает.
    const dirs = [...new Set([...files.keys()].filter((each) => each.includes('/')).map((each) => each.split('/')[0]))]
    return {
      status: 200,
      body: {
        tree: [
          ...dirs.map((dir) => ({ path: dir, sha: nextSha('dir'), type: 'tree' })),
          ...[...files].map(([file, sha]) => ({ path: file, sha, type: 'blob' })),
        ],
        truncated: false,
      },
    }
  }

  if (method === 'GET' && (match = /^\/git\/blobs\/(\w+)$/.exec(path))) {
    const content = github.blobs.get(match[1])
    return content === undefined
      ? { status: 404, body: { message: 'Not Found' } }
      : { status: 200, body: { content: Buffer.from(content, 'utf8').toString('base64'), encoding: 'base64' } }
  }

  if (method === 'POST' && path === '/git/trees') {
    const files = new Map(filesAt(data.base_tree))
    for (const entry of data.tree) files.set(entry.path, putBlob(entry.content))
    return { status: 201, body: { sha: putTree(files) } }
  }

  if (method === 'POST' && path === '/git/commits') {
    return { status: 201, body: { sha: putCommit(data.tree, data.parents[0] ?? null, data.message) } }
  }

  if (method === 'PATCH' && path === '/git/refs/heads/main') {
    const commit = github.commits.get(data.sha)
    if (!commit || commit.parent !== github.head) {
      return { status: 422, body: { message: 'Update is not a fast forward' } }
    }
    github.head = data.sha
    return { status: 200, body: { object: { sha: data.sha } } }
  }

  return { status: 404, body: { message: `Подставной GitHub не знает ${method} ${path}` } }
}

const CORS = [
  { name: 'Access-Control-Allow-Origin', value: '*' },
  { name: 'Access-Control-Expose-Headers', value: 'github-authentication-token-expiration' },
]

/**
 * Перехваченный запрос. Отвечает всегда: запрос без ответа повис бы,
 * и прогон ждал бы его молча.
 */
async function onGitHub({ requestId, request }) {
  debug(`перехвачен ${request.method} ${request.url}`)
  github.requests += 1
  if (github.down) {
    await send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' })
    return
  }

  if (request.method === 'OPTIONS') {
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 204,
      responseHeaders: [
        ...CORS,
        { name: 'Access-Control-Allow-Methods', value: 'GET, POST, PATCH, PUT' },
        { name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type, Accept, X-GitHub-Api-Version' },
      ],
    })
    return
  }

  let reply
  let text = ''
  try {
    text =
      request.postData ??
      (request.postDataEntries ?? []).map((entry) => Buffer.from(entry.bytes ?? '', 'base64').toString('utf8')).join('')
    reply = answer(request, text)
  } catch (failure) {
    reply = { status: 500, body: { message: `Подставной GitHub упал: ${failure}` } }
  }
  debug(`github ${request.method} ${request.url} → ${reply.status}; тело ${text.length}, hasPostData ${request.hasPostData}`)

  await send('Fetch.fulfillRequest', {
    requestId,
    responseCode: reply.status,
    responseHeaders: [
      ...CORS,
      { name: 'Content-Type', value: 'application/json; charset=utf-8' },
      { name: 'github-authentication-token-expiration', value: TOKEN_EXPIRES },
    ],
    body: Buffer.from(JSON.stringify(reply.body), 'utf8').toString('base64'),
  })
}

/** Месяц `ГГГГ-ММ` по часам этого компьютера — как `today()` в приложении. */
function localMonth() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

// ─── Сценарий ──────────────────────────────────────────────────────────────

/** Базовый адрес сайта (Р-10). С ним согласованы манифест и работник. */
const BASE = '/Trapeza/'

/** Начало любой части: страница сообщает об ошибках, скачанное — в профиль. */
async function listen() {
  await send('Runtime.enable')
  await send('Page.enable')
  // Скачанное — во временный профиль, который удаляется после прогона.
  // Без этого безголовый Chrome клал выгрузку в «Загрузки» человека.
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: profile })
  // Сеть есть — и её события видны: запрос к серверу звонков ловится в любой части (`connect`).
  await offline(false)
}

/**
 * Каркас Этапа 0: сайт по своему адресу, манифест с ярлыком, «Сегодня»,
 * настройки, копия файлом туда и обратно, блюда и записи. Любая ошибка
 * в консоли валит прогон.
 */
async function scenario() {
  // ─ Манифест и base. Главный тихий риск каркаса: сборка зелёная,
  // страница белая. Проверяется собранное, а не исходник.
  const base = new URL(APP).pathname
  check(`приложение отдаётся по ${BASE}`, base === BASE, APP)

  const manifest = await fetch(new URL('manifest.webmanifest', APP)).then((r) => r.json())
  const shortcutIcons = (manifest.shortcuts ?? []).flatMap((each) => each.icons ?? [])
  const paths = [
    manifest.id,
    manifest.start_url,
    manifest.scope,
    ...manifest.icons.map((icon) => icon.src),
    ...(manifest.shortcuts ?? []).map((each) => each.url),
    ...shortcutIcons.map((icon) => icon.src),
  ]
  const outside = paths.filter((path) => typeof path !== 'string' || !path.startsWith(BASE))
  check(`в манифесте id, start_url, scope, иконки и ярлыки — под ${BASE}`, outside.length === 0, outside.join(', '))
  check('в манифесте имя «Трапеза»', manifest.name === 'Трапеза' && manifest.short_name === 'Трапеза', manifest.name)

  const icons = [...new Set([...manifest.icons, ...shortcutIcons].map((icon) => icon.src))]
  const served = await Promise.all(
    icons.map((src) => fetch(new URL(src, APP)).then((r) => `${src} ${r.status}`)),
  )
  check('иконки манифеста отдаются', served.every((each) => each.endsWith(' 200')), served.join('; '))

  check(
    'ярлык один — «Записать» на ?go=write — Р-16',
    (manifest.shortcuts ?? []).map((each) => `${each.name} ${each.url}`).join('; ') === `Записать ${BASE}?go=write`,
    (manifest.shortcuts ?? []).map((each) => `${each.name} ${each.url}`).join('; '),
  )
  check('«Поделиться» не объявлено', manifest.share_target === undefined, JSON.stringify(manifest.share_target))

  // ─ Первый запуск.
  await open(
    APP,
    `${TODAY_READY} && document.querySelector('#root').innerText.toLowerCase().includes('с чего начать')`,
    'приветствие на пустой базе',
  )
  // Предложение демо ждёт ещё и общую базу семьи: токена нет — предлагает.
  await waitFor(`document.querySelector('.demo-offer') !== null`, 'предложение демо на пустой базе')
  const start = await screen()
  check(
    '«Сегодня» открылось; пустая база ведёт к блюдам и импорту',
    has(start, 'Сегодня') && /(?:^|\n)Пока блюд нет\.(?:\n|$)/.test(start) && has(start, 'Импорт записей'),
    start.replace(/\s+/g, ' ').slice(0, 120),
  )
  // Р-37: поиск в приёме — и без единого блюда: им заводится первое.
  const emptyPick = await run(`[...document.querySelectorAll('.meal')]
    .filter((el) => el.querySelector('.meal__pick .search'))
    .map((el) => el.querySelector('.fold__btn').textContent.trim())`)
  check(
    'на пустой базе приёмы на месте, в открытом — поиск — Р-37',
    emptyPick?.length === 1 && (await run(`document.querySelectorAll('.meal').length`)) === 4,
    JSON.stringify(emptyPick),
  )
  check(
    'на пустой базе — приветствие «Трапезы» с установкой и справкой; «Что нового» свежей установке не показано',
    has(start, 'С чего начать') && has(start, 'Установка') && has(start, 'учёт еды по блюдам') &&
      has(start, 'справка') && !has(start, 'Делу Время') && !has(start, 'Что нового'),
    line(start, 'учёт еды'),
  )
  check(
    'пустая база без токена — «Посмотреть на демо-данных?» с «Открыть демо» и «Нет, начну своё» — Я-45 «FamilyCore»',
    has(start, 'Посмотреть на демо-данных?') && has(start, 'Открыть демо') && has(start, 'Нет, начну своё'),
    line(start, 'демо'),
  )
  await act(`byText('button', 'Нет, начну своё')?.click()`)
  await sleep(400)
  await act(`byText('button', 'Понятно')?.click()`)
  await sleep(400)
  await reload()
  await settle()
  const declined = await screen()
  check('«Понятно» убирает приветствие и после перезапуска', !has(declined, 'С чего начать'))
  check('«Нет, начну своё» — предложение демо больше не появляется', !has(declined, 'Посмотреть на демо-данных'))
  const database = await run(`indexedDB.databases().then((list) => list.map((each) => each.name).sort().join(', '))`)
  check(
    'база данных называется trapeza, рядом — общие базы семьи family и nearby и база клиента «Звонка» (Р-10, Р-77, Я-35, Я-58 «FamilyCore»)',
    database === 'family, nearby, trapeza, zvonok',
    `базы: ${database}`,
  )

  // ─ Ярлык: адрес с ?go=, а не с #.
  await open(`${APP}?go=write`)
  const writeAt = await run('({ hash: location.hash, search: location.search })')
  check(
    'ярлык «Записать» открывает «Сегодня», ?go из адреса ушёл',
    writeAt?.hash === '#/' && writeAt?.search === '' && has(await screen(), 'Сегодня'),
    JSON.stringify(writeAt),
  )
  await open(`${APP}?go=nowhere`)
  const unknownHash = await run('location.hash')
  check('ярлык на незнакомый экран открывает главный, а не пустоту', unknownHash === '#/', `хеш ${unknownHash}`)

  // ─ Настройки: шестерёнкой, разделы свёрнуты, у свёрнутой копии — итог.
  await act(`document.querySelector('[aria-label="Настройки"]')?.click()`)
  await sleep(700)
  const settings = await screen()
  check(
    'настройки открываются шестерёнкой, разделы свёрнуты',
    has(settings, 'О приложении') && has(settings, 'Экспорт и импорт') && !has(settings, 'Версия схемы'),
    settings.replace(/\s+/g, ' ').slice(0, 160),
  )
  check('у свёрнутого «Экспорт и импорт» видно, что копии нет', has(settings, 'копии нет'))
  check('в «Настройках» есть «Демо-данные» — вход в демо после отказа', has(settings, 'Демо-данные'))
  check(
    'в «Настройках» синхронизация — первым разделом',
    settings.indexOf('СИНХРОНИЗАЦИЯ') !== -1 && settings.indexOf('СИНХРОНИЗАЦИЯ') < settings.indexOf('ЭКСПОРТ И ИМПОРТ'),
    settings.replace(/\s+/g, ' ').slice(0, 120),
  )

  await unfold('О приложении')
  const about = await screen()
  check(
    'в «О приложении» — схема, сборка и семь хранилищ',
    has(about, 'Версия схемы') &&
      has(about, 'Сборка') &&
      ['Категории', 'Блюда', 'Шаблоны приёмов', 'Нормы недели', 'Записи еды', 'Основные приёмы', 'Отметки «Не было»'].every(
        (label) => has(about, label),
      ),
    line(about, 'Записи еды'),
  )
  check(
    'в «О приложении» — как установить',
    has(about, 'Установка') && (has(about, 'Установить') || has(about, 'меню браузера')),
    about.replace(/\s+/g, ' ').slice(0, 200),
  )
  await unfold('Что нового')
  check('«Что нового» — история «Трапезы», а не «Делу Время»', has(await screen(), 'Первая сборка «Трапезы»'))

  // ─ Копия файлом: туда и обратно.
  await unfold('Экспорт и импорт')
  await act(`byText('button', 'Сохранить в файл')?.click()`)
  await sleep(1500)
  check('копия сохраняется в файл', has(await screen(), 'Файл сохранён'))

  const saved = readdirSync(profile).find((name) => /^trapeza-\d{4}-\d{2}-\d{2}\.json$/.test(name))
  let snapshot = null
  try {
    snapshot = saved ? JSON.parse(readFileSync(join(profile, saved), 'utf8')) : null
  } catch {
    snapshot = null
  }
  const stores = Object.keys(snapshot?.data ?? {}).sort().join(', ')
  check(
    'в файле копии — схема 2 и семь хранилищ, токена нет — Р-59',
    snapshot?.schemaVersion === 2 &&
      stores === 'categories, dishes, intake, meals, norms, skips, templates' &&
      !JSON.stringify(snapshot).includes('syncToken'),
    saved ? `${saved}: ${stores}` : `файла нет: ${readdirSync(profile).filter((name) => name.endsWith('.json')).join(', ')}`,
  )

  // Запись с другого устройства — тем же путём, что у человека,
  // «Восстановить из копии». Экрана записей ещё нет: видно по счётчику.
  const restore = join(profile, 'restore.json')
  writeFileSync(
    restore,
    JSON.stringify({
      schemaVersion: 1,
      exportedAt: '2026-02-03T10:00:00.000Z',
      data: {
        dishes: [{ id: 'dish:борщ', updatedAt: '2026-02-03T10:00:00.000Z', name: 'Борщ' }],
        intake: [
          {
            id: '01JKXAMPLE0000000000000000',
            updatedAt: '2026-02-03T10:00:00.000Z',
            date: '2026-02-03',
            meal: 'lunch',
            dishId: 'dish:борщ',
          },
        ],
      },
    }),
  )
  const { root } = await send('DOM.getDocument')
  // Поле копии: у него в списке типов есть text/plain. У поля импорта записей — нет.
  const { nodeId } = await send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'input[type=file][accept*="text/plain"]',
  })
  await send('DOM.setFileInputFiles', { nodeId, files: [restore] })
  await sleep(1000)
  const restored = await screen()
  check('копия восстанавливается из файла', has(restored, 'Загружено записей: 2'), line(restored, 'Загружено'))
  check(
    'после восстановления — в базе блюдо и запись',
    /Блюда\s*1/.test(restored.replace(/ /g, ' ')) && /Записи еды\s*1/.test(restored.replace(/ /g, ' ')),
    `${line(restored, 'Блюда')}; ${line(restored, 'Записи еды')}`,
  )

  // ─ Импорт записей текстом, как ответ ИИ: в блоке ```json. Борщ уже есть —
  // пропуск; категория из того же файла заводится один раз (02-Хранение).
  await unfold('Импорт записей')
  const importFile = {
    format: 'trapeza-import',
    version: 1,
    categories: [{ name: 'Супы', group: 'Первое' }],
    dishes: [
      // Без полей: порцию, калории и категорию импорт дописал бы (Р-79), а борщ нужен пустым.
      { name: 'борщ' },
      { name: 'Компот', category: 'Напитки', kcalPortion: 80 },
    ],
    intake: [
      { date: '2026-02-02', meal: 'lunch', dish: 'Компот' },
      { date: '2026-02-04', meal: 'lunch', dish: 'Компот', portions: 2 },
    ],
  }
  const importText = `Вот файл:\n\`\`\`json\n${JSON.stringify(importFile)}\n\`\`\``
  await act(`
    set(document.querySelector('.import__text'), ${JSON.stringify(importText)})
    byText('button', 'Разобрать')?.click()
  `)
  await sleep(700)
  const planned = await screen()
  check(
    'импорт: до записи — сводка, уже имеющееся названо',
    has(planned, 'Добавится: 2 категории, 1 блюдо, 2 записи еды') && has(planned, 'пропущено, не перезаписано: 1'),
    `${line(planned, 'Добавится')}; ${line(planned, 'пропущено')}`,
  )
  await act(`startsWith('button', 'Загрузить')?.click()`)
  await sleep(1000)
  const imported = await screen()
  // Строка счётчика — название и число в начале строки: в тексте импорта
  // выше те же слова встречаются в предложении.
  const counts = (text) =>
    ['Категории', 'Блюда', 'Записи еды'].map(
      (label) => `${label} ${new RegExp(`(?:^|\\n)${label}\\s+(\\d+)`).exec(text)?.[1] ?? '?'}`,
    )
  check('импорт записывает по кнопке', has(imported, 'Загружено записей: 5'), line(imported, 'Загружено'))
  check(
    'после импорта — две категории, два блюда, три записи',
    counts(imported).join('; ') === 'Категории 2; Блюда 2; Записи еды 3',
    counts(imported).join('; '),
  )

  // ─ Р-66: тот же импорт дописывает заведённым блюдам пустой состав; повтор
  // файла — дописывать нечего. Состав виден в карточке борща ниже, на «Блюдах».
  const fillText = JSON.stringify({
    format: 'trapeza-import',
    version: 1,
    dishes: [
      {
        name: 'Борщ',
        ingredients: [
          { product: 'Свёкла', amount: 100, unit: 'г', aisle: 'Овощи и фрукты' },
          { product: 'Соль', aisle: 'Бакалея' },
        ],
      },
      { name: 'Компот', ingredients: [] },
    ],
  })
  const parse = async () => {
    await act(`
      set(document.querySelector('.import__text'), ${JSON.stringify(fillText)})
      byText('button', 'Разобрать')?.click()
    `)
    await sleep(700)
    return screen()
  }
  const fillPlan = await parse()
  await act(`startsWith('button', 'Загрузить')?.click()`)
  await sleep(1000)
  const filledNote = await screen()
  const fillAgain = await parse()
  await act(`byText('button', 'Отмена')?.click()`)
  await sleep(300)
  check(
    'импорт дописывает пустой состав заведённым блюдам, повтор файла — «Добавлять нечего» — Р-66',
    has(fillPlan, 'Изменится: 2 блюда') &&
      has(filledNote, 'Загружено записей: 2') &&
      has(fillAgain, 'Добавлять нечего') &&
      has(fillAgain, 'пропущено, не перезаписано: 2'),
    `${line(fillPlan, 'Изменится')}; ${line(filledNote, 'Загружено')}; ${line(fillAgain, 'пропущено')}`,
  )
  await unfold('Как подготовить файл')
  await unfold('Показать промпт')
  const prompt = await screen()
  check('промпт — «Трапезы», с разделами еды', has(prompt, '"format": "trapeza-import"') && has(prompt, '"dishes" —'))

  // ─ «Блюда»: вкладка, блюда по категориям, новое блюдо формой.
  await act(`byText('a', 'Блюда')?.click()`)
  await sleep(700)
  const dishesScreen = await screen()
  check(
    '«Блюда» открываются вкладкой: итог и блоки категорий',
    has(dishesScreen, '2 блюда · 2 категории') && has(dishesScreen, 'Напитки') && has(dishesScreen, 'Без категории'),
    dishesScreen.replace(/\s+/g, ' ').slice(0, 160),
  )
  // ─ Р-64, Р-70: переключатель «Блюда · Шаблоны · Категории · Кафе», выбраны «Блюда».
  const toggle = await run(
    `[...document.querySelectorAll('.screen-head .chip')].map((el) => [el.textContent.trim(), el.getAttribute('aria-pressed')])`,
  )
  check(
    '«Блюда»: переключатель из четырёх, выбраны «Блюда» — Р-64, Р-70',
    JSON.stringify(toggle) ===
      JSON.stringify([['Блюда', 'true'], ['Шаблоны', 'false'], ['Категории', 'false'], ['Кафе', 'false']]),
    JSON.stringify(toggle),
  )
  // Надписи переключателя целиком, вбок не листается ни на какой ширине;
  // с 360 пикселей — в одну строку, на 320 — не больше двух.
  const toggleFits = await atWidths([320, 360, 390], `(() => {
    const chips = [...document.querySelectorAll('.screen-head .chip')]
    return {
      rows: new Set(chips.map((el) => el.getBoundingClientRect().top)).size,
      ...(${fitOf('.screen-head .chip')}),
    }
  })()`)
  check(
    'переключатель «Блюд»: с 360 пикселей в одну строку, на 320 — не больше двух; надписи целиком, без прокрутки вбок — Р-64, Р-70',
    toggleFits.every(({ width, seen }) => seen?.rows >= 1 && seen.rows <= (width >= 360 ? 1 : 2) && fits(seen)),
    JSON.stringify(toggleFits),
  )
  // Пустое «Кафе»: мест ещё нет ни у одной записи — начать можно с «Другого места».
  await act(`[...document.querySelectorAll('.screen-head .chip')].find((el) => el.textContent.trim() === 'Кафе')?.click()`)
  await sleep(500)
  const cafeEmpty = await run(`({
    hash: location.hash,
    text: document.querySelector('.cafe')?.textContent ?? '',
    field: document.querySelector('.cafe [name="cafe-place"]')?.closest('label').querySelector('span').textContent.trim() ?? '',
    disabled: document.querySelector('.cafe__other button')?.disabled,
  })`)
  check(
    'пустое «Кафе»: «Другое место» с полем названия, без названия не нажать; старые заметки не попадают — Р-70, Р-84',
    cafeEmpty?.hash === '#/dishes?v=cafe' &&
      cafeEmpty.field === 'Другое место' &&
      cafeEmpty.disabled === true &&
      has(cafeEmpty.text, 'Мест пока нет') &&
      has(cafeEmpty.text, 'Старые заметки «в кафе» сюда не попадают'),
    JSON.stringify(cafeEmpty),
  )
  await go('/dishes')
  await unfold('Новое блюдо')
  await act(`
    set(document.querySelector('[name="dish-name"]'), 'Щи')
    const select = document.querySelector('[name="dish-category"]')
    select.value = 'cat:супы'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    set(document.querySelector('[name="dish-portionGrams"]'), '350')
    set(document.querySelector('[name="dish-kcal100"]'), '32,5')
  `)
  // Состав нового блюда (Р-66): три строки, средняя пустая — сохраняются две.
  // Блок свёрнут, пока его не тронули; в сводке — «не заполнен».
  const newFold = await run(`(() => {
    const fold = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Состав — на одну порцию')
    return { expanded: fold?.getAttribute('aria-expanded') ?? '', summary: fold?.closest('section')?.querySelector('.fold__summary')?.textContent.trim() ?? '' }
  })()`)
  await unfold('Состав — на одну порцию')
  for (let i = 0; i < 3; i++) {
    await act(`byText('button', '+ продукт')?.click()`)
    await sleep(200)
  }
  await act(`
    const rows = [...document.querySelectorAll('.ingredient-row')]
    const fill = (row, product, amount, unit, aisle) => {
      set(row.querySelector('[name="ingredient-product"]'), product)
      set(row.querySelector('[name="ingredient-amount"]'), amount)
      for (const [name, value] of [['unit', unit], ['aisle', aisle]]) {
        const select = row.querySelector('[name="ingredient-' + name + '"]')
        select.value = value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }
    }
    fill(rows[0], 'Капуста', '150', 'g', 'produce')
    fill(rows[2], 'Картофель', '1,5', 'pcs', 'produce')
  `)
  await sleep(300)
  // На 360×640 строка состава: продукт во всю ширину, количество, единица и
  // отдел — второй строкой в ряд; касания не ниже 44; вбок не листается.
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(500)
  const rowFit = await run(`(() => {
    const row = document.querySelector('.ingredient-row')
    if (!row) return null
    const box = (el) => el.getBoundingClientRect()
    const product = row.querySelector('[name="ingredient-product"]')
    const line = ['amount', 'unit', 'aisle'].map((name) => row.querySelector('[name="ingredient-' + name + '"]'))
    const touch = [...row.querySelectorAll('input, select, button')].filter((el) => el.offsetParent !== null)
    const labels = [...row.querySelectorAll('.field > span')]
    return {
      productFull: Math.round(box(product).width) >= Math.round(box(row).width) - 1,
      oneLine: new Set(line.map((el) => Math.round(box(el).top))).size === 1 && box(line[0]).top > box(product).bottom,
      small: touch.filter((el) => box(el).height < 44).map((el) => el.name || el.textContent.trim()),
      outside: touch.filter((el) => box(el).left < 0 || box(el).right > innerWidth).map((el) => el.name || el.textContent.trim()),
      cut: labels.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent.trim()),
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(500)
  check(
    'на 360×640 строка состава: продукт во всю ширину, количество, единица и отдел — второй строкой, касания от 44 — Р-66',
    rowFit?.productFull === true &&
      rowFit.oneLine === true &&
      rowFit.small.length === 0 &&
      rowFit.outside.length === 0 &&
      rowFit.cut.length === 0 &&
      rowFit.sideways === 0,
    JSON.stringify(rowFit),
  )
  await act(`byText('button', 'Добавить')?.click()`)
  await sleep(700)
  await unfold('Супы')
  const withShchi = await screen()
  check(
    'новое блюдо заводится формой, в свою категорию, с калорийностью',
    has(withShchi, '3 блюда') && has(withShchi, 'Щи · порция 350 г · 32,5 ккал/100 г'),
    line(withShchi, 'Щи'),
  )
  // Категории — под заголовками групп (Р-15): «Супы» из импорта — в «Первом»,
  // «Напитки» без группы — последней группой; заголовок группы не кнопка.
  const dishGroups = await run(`[...document.querySelectorAll('.dish-group')].map((el) => [
    el.querySelector('.dish-group__title')?.textContent.trim(),
    el.querySelector('.dish-group__title button') === null,
    [...el.querySelectorAll('.fold__btn')].map((btn) => btn.textContent.trim()),
  ])`)
  check(
    '«Блюда»: категории под заголовками групп, «Без группы» в конце, заголовок не сворачивается — Р-64',
    JSON.stringify(dishGroups) === JSON.stringify([['Первое', true, ['Супы']], ['Без группы', true, ['Напитки']]]),
    JSON.stringify(dishGroups),
  )

  // ─ Рецепт блюда (Р-39): заготовка по кнопке, текст сохраняется у блюда,
  // в списке — пометка, промпт называет блюдо. Ккал из рецепта не считаются.
  // Всё — внутри открытой формы блюда: такой же блок есть у «Нового блюда».
  const row = `document.querySelector('.cat__body')`
  await act(`startsWith('.cat__name', 'Щи')?.click()`)
  await sleep(500)
  await act(`
    const fold = [...document.querySelectorAll('.cat__body .fold__btn')].find((el) => el.textContent.trim() === 'Рецепт')
    if (fold?.getAttribute('aria-expanded') === 'false') fold.click()
  `)
  await sleep(400)
  await act(`[...document.querySelectorAll('.cat__body button')].find((el) => el.textContent.trim() === 'Заготовка')?.click()`)
  await sleep(300)
  const template = await run(`${row}?.querySelector('[name="dish-recipe"]')?.value ?? ''`)
  const recipeText = [
    'Порций: 6',
    'Время: 40 минут',
    '',
    'Ингредиенты',
    '- Капуста 300 г',
    '',
    'Как готовить',
    '1. Варить',
    '',
    'Заметки',
  ].join('\n')
  await act(`set(document.querySelector('.cat__body [name="dish-recipe"]'), ${JSON.stringify(recipeText)})`)
  await act(`
    const fold = [...document.querySelectorAll('.cat__body .fold__btn')].find((el) => el.textContent.trim() === 'Показать промпт')
    if (fold?.getAttribute('aria-expanded') === 'false') fold.click()
  `)
  await sleep(400)
  const promptText = await run(`${row}?.querySelector('.prompt')?.innerText ?? ''`)
  await act(`[...document.querySelectorAll('.cat__body button')].find((el) => el.textContent.trim() === 'Сохранить')?.click()`)
  await sleep(800)
  await act(`startsWith('.cat__name', 'Щи')?.click()`)
  await sleep(500)
  const savedRecipe = await run(`${row}?.querySelector('[name="dish-recipe"]')?.value ?? ''`)
  await act(`startsWith('.cat__name', 'Щи')?.click()`)
  await sleep(400)
  const withRecipe = await screen()
  check(
    'рецепт блюда: заготовка кнопкой, текст сохраняется, в списке пометка, промпт зовёт блюдо по имени — Р-39',
    template.startsWith('Порций:') &&
      ['Ингредиенты', 'Как готовить', 'Заметки'].every((part) => template.includes(part)) &&
      savedRecipe === recipeText &&
      has(withRecipe, 'Щи · порция 350 г · 32,5 ккал/100 г · рецепт') &&
      promptText.includes('«Щи»') &&
      promptText.includes('≈ N ккал на 100 г'),
    `заготовка ${JSON.stringify(template.slice(0, 20))}; сохранено ${savedRecipe === recipeText}; ${line(withRecipe, 'Щи ·')}; промпт ${JSON.stringify(promptText.slice(0, 60))}`,
  )

  // ─ Состав блюда (Р-66): у борща и компота — дописанный импортом выше, у щей —
  // заведённый формой и переживший сохранение рецепта. В списке — пометка,
  // в форме блюда — строки полями по порядку; `[]` — флажок «Не готовится дома»,
  // строки спрятаны. Состав борща переживёт и слияние с пустым «БОРЩом» ниже (Р-73).
  const card = async (name) => {
    const rowOf = `startsWith('.cat__name', ${JSON.stringify(name)})?.closest('.cat')`
    // Блок «Состав» именно этого блюда: открытой может быть и другая карточка.
    const foldOf = `[...(${rowOf}?.querySelectorAll('.fold__btn') ?? [])].find((el) => el.textContent.trim() === 'Состав — на одну порцию')`
    await act(`startsWith('.cat__name', ${JSON.stringify(name)})?.click()`)
    await sleep(500)
    await act(`
      const fold = ${foldOf}
      if (fold?.getAttribute('aria-expanded') === 'false') fold.click()
    `)
    await sleep(400)
    const seen = await act(`
      const section = ${foldOf}?.closest('section')
      return {
        summary: section?.querySelector('.fold__summary')?.textContent.trim() ?? '',
        notAtHome: section?.querySelector('[name="dish-not-at-home"]')?.checked ?? null,
        rows: [...(section?.querySelectorAll('.ingredient-row') ?? [])].map((el) =>
          ['product', 'amount', 'unit', 'aisle'].map((key) => el.querySelector('[name="ingredient-' + key + '"]')?.value ?? null),
        ),
      }
    `)
    await act(`startsWith('.cat__name', ${JSON.stringify(name)})?.click()`)
    await sleep(400)
    return seen
  }
  await unfold('Напитки')
  await unfold('Без категории')
  const withIngredients = await screen()
  const borschCard = await card('Борщ')
  const compotCard = await card('Компот')
  const shchiCard = await card('Щи')
  check(
    'состав в форме блюда: блок свёрнут; борщ из импорта, щи — две строки из трёх, пустая отброшена; компот — «Не готовится дома» — Р-66',
    newFold?.expanded === 'false' &&
      newFold.summary === '· не заполнен' &&
      ['Борщ', 'Компот', 'Щи'].every((name) => has(line(withIngredients, `${name} ·`), '· состав')) &&
      JSON.stringify(borschCard?.rows) ===
        JSON.stringify([['Свёкла', '100', 'g', 'produce'], ['Соль', '', '', 'grocery']]) &&
      borschCard.summary === '· 2 продукта' &&
      JSON.stringify(shchiCard?.rows) ===
        JSON.stringify([['Капуста', '150', 'g', 'produce'], ['Картофель', '1,5', 'pcs', 'produce']]) &&
      shchiCard.notAtHome === false &&
      compotCard?.notAtHome === true &&
      compotCard.rows.length === 0 &&
      compotCard.summary === '· не готовится дома',
    JSON.stringify({ newFold, borschCard, shchiCard, compotCard }),
  )

  // Правка руками: у щей — количество капусты, флажок у борща туда и обратно
  // строк не стирает; кривое количество — отказ с номером строки.
  await act(`startsWith('.cat__name', 'Щи')?.click()`)
  await sleep(500)
  await act(`set(document.querySelector('.cat__body [name="ingredient-amount"]'), '0')`)
  await act(`[...document.querySelectorAll('.cat__body button')].find((el) => el.textContent.trim() === 'Сохранить')?.click()`)
  await sleep(500)
  const refused = await run(`document.querySelector('.cat__body .error')?.textContent.trim() ?? ''`)
  await act(`set(document.querySelector('.cat__body [name="ingredient-amount"]'), '200')`)
  await act(`document.querySelector('.cat__body [name="dish-not-at-home"]')?.click()`)
  await sleep(300)
  const hidden = await run(`document.querySelectorAll('.cat__body .ingredient-row').length`)
  await act(`document.querySelector('.cat__body [name="dish-not-at-home"]')?.click()`)
  await sleep(300)
  await act(`[...document.querySelectorAll('.cat__body button')].find((el) => el.textContent.trim() === 'Сохранить')?.click()`)
  await sleep(800)
  const shchiEdited = await card('Щи')
  check(
    'правка состава: кривое количество — отказ «Состав, строка 1», флажок прячет строки и возвращает, новое количество сохранилось — Р-66',
    refused === 'Состав, строка 1: количество — число больше нуля' &&
      hidden === 0 &&
      JSON.stringify(shchiEdited?.rows?.[0]) === JSON.stringify(['Капуста', '200', 'g', 'produce']) &&
      shchiEdited.rows.length === 2,
    `${refused}; спрятано строк ${hidden}; ${JSON.stringify(shchiEdited)}`,
  )

  // ─ Слияние одноимённых (Р-12): «БОРЩ» с другого устройства, пришедший
  // копией, сливается с «Борщом» сам — содержимое от поздней правки, а чего
  // в ней нет — состава, — остаётся от прежнего (Р-73).
  await go('/settings')
  const twin = join(profile, 'twin.json')
  writeFileSync(
    twin,
    JSON.stringify({
      schemaVersion: 1,
      exportedAt: '2026-09-01T10:00:00.000Z',
      data: {
        dishes: [{ id: 'dish:борщ:01TWIN', updatedAt: '2030-01-01T00:00:00.000Z', name: 'БОРЩ', kcal100: 55 }],
      },
    }),
  )
  const doc = await send('DOM.getDocument')
  const copyField = await send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: 'input[type=file][accept*="text/plain"]',
  })
  await send('DOM.setFileInputFiles', { nodeId: copyField.nodeId, files: [twin] })
  await sleep(3000)
  await go('/dishes')
  await act(`document.querySelector('.search') && set(document.querySelector('.search'), 'борщ')`)
  await sleep(500)
  const merged = await screen()
  check(
    'одноимённое блюдо из копии слилось само — одно, с калорийностью поздней правки, состав на месте — Р-12, Р-73',
    /Найдено 1 из 3 блюд(?!а)/.test(merged) && has(merged, 'БОРЩ · 55 ккал/100 г · состав'),
    `${line(merged, 'Найдено')}; ${line(merged, 'борщ')}`,
  )

  // ─ «Сегодня»: запись тапом по блюду в открытом текущем приёме (Р-11).
  // Какой приём текущий — по часам машины, поэтому ищется открытый список.
  await act(`byText('a', 'Сегодня')?.click()`)
  await sleep(700)
  const openMeals = await run(`[...document.querySelectorAll('.meal')]
    .filter((el) => el.querySelector('.meal__pick'))
    .map((el) => el.querySelector('.fold__btn').textContent.trim())`)
  check('на «Сегодня» открыт ровно один приём — текущий, не перекус', openMeals?.length === 1 && openMeals[0] !== 'Перекус', JSON.stringify(openMeals))
  // Выбор блюда (Р-26): категории — в ручном порядке, свёрнуты, «Без
  // категории» — последней; блюдо, не бывшее в приёме, — только в категории.
  const pickFolds = await run(`[...document.querySelectorAll('.meal__pick .fold__btn')]
    .map((el) => el.textContent.trim() + ' ' + el.getAttribute('aria-expanded'))`)
  const shchiShown = await run(`[...document.querySelectorAll('.meal__pick .chip')].some((el) => el.textContent.trim() === 'Щи')`)
  check(
    'выбор блюда: категории по порядку и свёрнуты, без категории — последней — Р-26',
    JSON.stringify(pickFolds) === JSON.stringify(['Супы false', 'Напитки false', 'Без категории false']) && shchiShown === false,
    `${JSON.stringify(pickFolds)}; Щи ${shchiShown ? 'на виду' : 'в категории'}`,
  )
  // Р-37: блюд три — поиск всё равно над списком, и ненайденное предлагает
  // «Завести и записать». Не нажимается: счёт записей ниже на это не рассчитан.
  const pickSearch = `document.querySelector('.meal__pick .search')`
  await act(`${pickSearch} && set(${pickSearch}, 'Пицца прогона')`)
  await sleep(500)
  const fewOffer = await run(`document.querySelector('.meal__pick .pick__new')?.textContent.trim() ?? ''`)
  const fewFound = /(?:^|\n)(Найдено \d+ из \d+)(?:\n|$)/.exec(await screen())?.[1] ?? ''
  await act(`${pickSearch} && set(${pickSearch}, '')`)
  await sleep(400)
  check(
    'поиск в приёме при трёх блюдах: ненайденное — «Завести и записать» — Р-37',
    fewOffer === 'Завести «Пицца прогона» и записать' && fewFound === 'Найдено 0 из 3',
    `«${fewOffer}»; ${fewFound || 'нет строки «Найдено»'}`,
  )
  // Р-84: решает точное название, а не число найденного; «Завести» — под найденным.
  const offerFor = async (text) => {
    await act(`${pickSearch} && set(${pickSearch}, ${JSON.stringify(text)})`)
    await sleep(400)
    return run(`(() => {
      const chip = document.querySelector('.meal__pick .pick__found .chip')
      const button = document.querySelector('.meal__pick .pick__new')
      return {
        found: chip?.textContent.trim() ?? '',
        offer: button?.textContent.trim() ?? '',
        below: chip && button ? button.getBoundingClientRect().top >= chip.getBoundingClientRect().bottom : null,
      }
    })()`)
  }
  const partOffer = await offerFor('щ')
  const exactOffer = await offerFor(' ЩИ ')
  await act(`${pickSearch} && set(${pickSearch}, '')`)
  await sleep(400)
  check(
    'поиск в приёме: точного названия нет — «Завести» под найденным; есть — кнопки нет — Р-84',
    JSON.stringify(partOffer) === JSON.stringify({ found: partOffer?.found, offer: 'Завести «щ» и записать', below: true }) &&
      partOffer.found !== '' &&
      JSON.stringify(exactOffer) === JSON.stringify({ found: 'Щи', offer: '', below: null }),
    `${JSON.stringify(partOffer)}; ${JSON.stringify(exactOffer)}`,
  )
  await unfold('Супы')
  const soups = await run(`[...document.querySelectorAll('.meal__pick .fold__btn')].find((el) => el.textContent.trim() === 'Супы')
    ?.closest('section')?.querySelectorAll('.chip').length`)
  check('категория выбора разворачивается тапом — в ней её блюдо', soups === 1, `кнопок ${soups}`)
  const tapShchi = () => tapChip('Щи')
  await tapShchi()
  await sleep(700)
  const recorded = await screen()
  check('тап по блюду записывает — одно действие', has(recorded, `${openMeals?.[0]}: Щи`) && has(recorded, '1 блюдо'), line(recorded, ': Щи'))
  await tapShchi()
  await sleep(700)
  check('повторный тап прибавляет порцию к той же записи', has(await screen(), 'Щи · 2 порции'), line(await screen(), 'Щи ·'))

  // Правка: шаг ½ вниз, время.
  await act(`document.querySelector('[aria-label="Поправить: Щи"]')?.click()`)
  await sleep(400)
  await act(`
    document.querySelector('[aria-label="Меньше на половину"]')?.click()
  `)
  await sleep(200)
  await act(`
    set(document.querySelector('[name="intake-at"]'), '14:05')
    byText('button', 'Сохранить')?.click()
  `)
  await sleep(700)
  const edited = await screen()
  check('правка записи: порции шагом ½ и время', has(edited, 'Щи · 1,5 порции · 14:05'), line(edited, 'Щи ·'))

  // Оценка (Р-65): только в правке записи — тап по звезде ставит, по
  // выбранной снимает; в строке записи «★3», на «Блюдах» — средняя с основанием.
  const starsOf = `[...document.querySelectorAll('.stars .star-btn')].map((el) => el.textContent.trim()).join('')`
  await act(`document.querySelector('[aria-label="Поправить: Щи"]')?.click()`)
  await sleep(400)
  const starsBefore = await run(starsOf)
  await act(`document.querySelector('.stars [aria-label="3 из 5"]')?.click()`)
  await sleep(200)
  const starsPut = await run(starsOf)
  await act(`document.querySelector('.stars [aria-label="3 из 5"]')?.click()`)
  await sleep(200)
  const starsCleared = await run(starsOf)
  await act(`document.querySelector('.stars [aria-label="3 из 5"]')?.click()`)
  await sleep(200)
  const starSizes = await run(`[...document.querySelectorAll('.stars .star-btn')].map((el) => Math.round(el.getBoundingClientRect().height))`)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(700)
  const rated = await screen()
  check(
    'оценка в правке записи: звезда ставит, повторный тап снимает; в строке записи «★3» — Р-65',
    starsBefore === '☆☆☆☆☆' && starsPut === '★★★☆☆' && starsCleared === '☆☆☆☆☆' &&
      has(rated, 'Щи · 1,5 порции · 14:05 · ★3') && starSizes?.every((size) => size >= 44),
    `${starsBefore} → ${starsPut} → ${starsCleared}; высоты ${JSON.stringify(starSizes)}; ${line(rated, 'Щи ·')}`,
  )
  await go('/dishes')
  await unfold('Супы')
  const ratedRow = await run(`[...document.querySelectorAll('.cat__name')].find((el) => el.textContent.trim().startsWith('Щи'))?.textContent.trim() ?? ''`)
  await act(`startsWith('.cat__name', 'Щи')?.click()`)
  await sleep(500)
  const ratedCard = await run(`document.querySelector('.cat__body')?.innerText ?? ''`)
  await act(`startsWith('.cat__name', 'Щи')?.click()`)
  await sleep(400)
  check(
    '«Блюда»: у блюда с оценкой — средняя в строке и с основанием в карточке — Р-65, Р-01',
    has(ratedRow, '★ 3,0 (1)') && has(ratedCard, 'Оценка 3,0 из 5 — по 1 записи из 1'),
    `${ratedRow}; ${line(ratedCard, 'Оценка')}`,
  )
  await go('/')

  // Перезагрузка — запись на месте: полная загрузка по ярлыку, адрес
  // отличается не только хешем. Прошлый день — из адреса.
  await open(`${APP}?go=write`)
  check('после перезагрузки запись на месте', has(await screen(), 'Щи · 1,5 порции'))
  const shortcutMeals = await run(`[...document.querySelectorAll('.meal')]
    .filter((el) => el.querySelector('.meal__pick'))
    .map((el) => el.querySelector('.fold__btn').textContent.trim())`)
  check(
    'ярлык «Записать» открывает список текущего приёма — Р-16',
    JSON.stringify(shortcutMeals) === JSON.stringify(openMeals),
    JSON.stringify(shortcutMeals),
  )
  await go('/?day=2026-02-04')
  const past = await screen()
  check(
    'прошлый день по адресу: записи того дня, приёмы закрыты, есть «К сегодняшнему дню»',
    has(past, '4 февраля 2026') && has(past, 'Компот · 2 порции') && has(past, 'К сегодняшнему дню') &&
      (await run(`document.querySelectorAll('.meal__pick').length`)) === 0,
    line(past, 'Компот'),
  )

  // ─ Повтор приёма (Р-08, Р-17): на следующий день обед — «как вчера»,
  // и в списке обеда первым стоит то, что было в обеде.
  await go('/?day=2026-02-05')
  await act(`byText('button', 'Обед')?.click()`)
  await sleep(400)
  // До 5 февраля в обеде: компот — два дня (2-го и 4-го), борщ — один (3-го,
  // из копии). По алфавиту борщ был бы первым — порядок проверяет частоту.
  // Щи записаны в сентябре: позже дня, в «Частые» не идут (Р-26).
  const chips = await run(`[...document.querySelectorAll('.meal__pick .pick__frequent .chip')].map((el) => el.textContent.trim())`)
  check(
    '«Частые» по частоте: бывшее в обеде до этого дня, записанное позже — нет — Р-26',
    JSON.stringify(chips) === JSON.stringify(['Компот', 'БОРЩ']),
    JSON.stringify(chips),
  )
  await act(`document.querySelector('.meal__repeat')?.click()`)
  await sleep(700)
  const repeated = await screen()
  check(
    '«как вчера» ставит вчерашний обед одним тапом, с порциями, и кнопка уходит',
    has(repeated, 'Компот · 2 порции') && (await run(`document.querySelectorAll('.meal__repeat').length`)) === 0,
    line(repeated, 'Компот'),
  )

  // ─ Итог дня (Р-01, Р-18): порции по категориям, калории с основанием.
  // Компот — 80 ккал на порцию, две порции.
  check(
    'итог дня: порции, категория, ккал с основанием',
    has(repeated, 'Итог дня') &&
      has(repeated, '2 порции в 1 записи') &&
      has(repeated, '160 ккал по 1 из 1 записи') &&
      /(?:^|\n)Напитки\s+2(?:\n|$)/.test(repeated),
    `${line(repeated, 'в 1 записи')}; ${line(repeated, 'ккал по')}`,
  )

  // К 4 марта за месяц в обеде один компот (4 и 5 февраля), борщ — 3-го,
  // раньше окна: ряд он дополняет, а не пропадает (Р-88).
  await go('/?day=2026-03-04')
  await act(`byText('button', 'Обед')?.click()`)
  await sleep(400)
  const refilled = await run(`[...document.querySelectorAll('.meal__pick .pick__frequent .chip')].map((el) => el.textContent.trim())`)
  check(
    '«Частые»: за месяц одно блюдо — за ним бывшее в обеде раньше — Р-88',
    JSON.stringify(refilled) === JSON.stringify(['Компот', 'БОРЩ']),
    JSON.stringify(refilled),
  )
}

/** Работа без сети. После `syncScenario`: семь записей — те, что оставил он. */
async function offlineScenario() {
  // ─ Service worker: без него нет ни офлайна, ни автообновления.
  const worker = await run(`Promise.race([
    navigator.serviceWorker.ready.then((r) => r.active?.state ?? 'нет'),
    new Promise((done) => setTimeout(() => done('не дождался'), 5000)),
  ])`)
  check('service worker встал и активен', worker === 'activated', `состояние ${worker}`)

  // ─ Без сети. Проверяется и то, что страницу отдал работник: иначе при
  // непойманном офлайне проверка прошла бы на обычной загрузке из сети.
  await offline(true)
  await open(`${APP}?go=write`)
  const cached = await screen()
  const controlled = await run('navigator.serviceWorker.controller !== null')
  check(
    'без сети приложение открывается из кеша, по ярлыку',
    has(cached, 'Сегодня') && controlled === true,
    `работник ${controlled ? 'управляет' : 'не управляет'} страницей`,
  )
  await go('/settings')
  await unfold('О приложении')
  const offlineAbout = await screen()
  check(
    'без сети данные на месте',
    /(?:^|\n)Записи еды\s*7/.test(offlineAbout.replace(/ /g, ' ')),
    /(?:^|\n)(Записи еды\s*\d+)/.exec(offlineAbout)?.[1] ?? '',
  )
  await offline(false)
}

/**
 * Действие `work` над хранилищем `store` базы `base` — прямо в браузере, мимо
 * приложения. Без номера версии, как общие базы ядра (`openShared`): базы ещё
 * нет — заводится с этим хранилищем.
 */
const inBase = (base, store, work) =>
  run(`new Promise((done, fail) => {
    const request = indexedDB.open(${JSON.stringify(base)})
    request.onupgradeneeded = () => request.result.createObjectStore(${JSON.stringify(store)}, { keyPath: 'key' })
    request.onerror = () => fail(request.error)
    request.onsuccess = () => {
      const tx = request.result.transaction(${JSON.stringify(store)}, 'readwrite')
      const store = tx.objectStore(${JSON.stringify(store)})
      tx.oncomplete = () => { request.result.close(); done(true) }
      tx.onerror = () => fail(tx.error)
      // Брошенное в обработчике события до обещания не дошло бы, и прогон ждал бы вечно.
      try {
        ;(() => { ${work} })()
      } catch (failure) {
        fail(failure)
      }
    }
  })`)

/** Сосед, который зовёт, — строкой в общей базе; убирает его конец `demoScenario`. */
const NEIGHBOUR = 'avto'

/** Кладёт соседа в общую базу; части `demo` он нужен тоже. */
async function neighbourCalls() {
  const today = await daysAgo(0)
  await inBase(
    'nearby',
    'apps',
    `store.put({ key: '${NEIGHBOUR}', value: { name: 'Авто', path: '/Avto/', computedOn: '${today}',
      attention: [{ label: 'Штрафы не оплачены', count: 1, day: '${today}', link: '/' }] } })`,
  )
}

/** Блоки «Сегодня» вокруг записи (Р-87): что на экране и где стоит. */
const around = () =>
  run(`(() => {
    const flat = (el) => el.textContent.replace(/\\u00A0/g, ' ').replace(/\\s+/g, ' ').trim()
    const order = [...document.querySelectorAll('.meal, .nearby, .day-sum, .then')]
      .map((el) => ['meal', 'nearby', 'day-sum', 'then'].find((name) => el.classList.contains(name)))
    return {
      title: document.querySelector('h1')?.textContent.trim(),
      order: order.filter((name, at) => name !== order[at - 1]).join(', '),
      nearby: [...document.querySelectorAll('.nearby__row')].map((el) => [flat(el), new URL(el.href).pathname + new URL(el.href).hash]),
      then: [...document.querySelectorAll('.then')].map((el) => flat(el.querySelector('.then__when'))),
      rows: [...document.querySelectorAll('.then__row')].map((el) => [...el.children].map(flat)),
    }
  })()`)

/** Высоты строк — под палец ли. */
const lowest = (selector) => `Math.min(...[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.getBoundingClientRect().height))`

/**
 * «Рядом» и «В этот день» (Р-87) на настоящей базе: сосед — строкой в общей
 * базе, еда с местом — в это же число прошлого месяца, а числа там нет —
 * прошлого года. Записи за собой убирает, соседа оставляет.
 */
async function aroundScenario() {
  const place = 'Кофейня прогона'
  const [label, then] = await run(`(() => {
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const back = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate())
    const month = back.getDate() === now.getDate()
    const day = month ? back : new Date(now.getFullYear() - 1, now.getMonth(), now.getDate())
    return [month ? 'Месяц назад' : 'Год назад', day.getFullYear() + '-' + pad(day.getMonth() + 1) + '-' + pad(day.getDate())]
  })()`)
  await neighbourCalls()
  const ids = ['01SMOKETHEN000000000000001', '01SMOKETHEN000000000000002']
  await inBase(
    'trapeza',
    'intake',
    `const both = { updatedAt: new Date().toISOString(), date: '${then}', meal: 'lunch', place: '${place}' }
      store.put({ id: '${ids[0]}', dishId: 'dish:щи', rating: 5, ...both })
      store.put({ id: '${ids[1]}', dishId: 'dish:компот', rating: 4, ...both })`,
  )

  await go('/')
  const both = `${TODAY_READY} && document.querySelector('.nearby__row') !== null && document.querySelector('.then__row') !== null`
  await reload(both, '«Рядом» и «В этот день» на «Сегодня»')
  const seen = await around()
  check(
    '«Рядом» под приёмами — строка соседа ведёт на его экран; «В этот день» последним — место и что там ели, со звёздами — Р-87',
    JSON.stringify(seen?.nearby.map(([text, to]) => [text.replace(/ ?›$/, ''), to])) ===
      JSON.stringify([['Авто: штрафы не оплачены · 1', '/Avto/#/']]) &&
      /^meal, nearby, (day-sum, )?then$/.test(seen.order) &&
      seen.then.length === 1 &&
      seen.then[0].startsWith(`${label}, `) &&
      JSON.stringify(seen.rows) === JSON.stringify([[place, 'Щи ★5, Компот ★4']]),
    JSON.stringify(seen),
  )
  const fit = await atWidths([320, 360, 768], fitOf('.nearby__row, .nearby__row > *, .then__row, .then__row > *'))
  const heights = await atWidths([320, 360, 768], lowest('.nearby__row, .then__row'))
  check(
    '«Рядом» и «В этот день» на 320, 360 и 768: строки от 44, надписи целиком, без прокрутки вбок — Р-87',
    fit.every((each) => fits(each.seen)) && heights.every((each) => each.seen >= 44),
    `${JSON.stringify(fit)}; ${JSON.stringify(heights)}`,
  )

  // ─ Тап со дна экрана: тот день, и с начала.
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(500)
  const from = await run(`(() => { window.scrollTo(0, document.documentElement.scrollHeight); return window.scrollY })()`)
  await act(`document.querySelector('.then__row')?.click()`)
  await waitFor(`document.querySelector('[aria-label="Поправить: Щи"]') !== null && document.querySelector('h1')?.textContent.trim() === 'День'`, 'день из «В этот день»')
  await settle()
  const past = await around()
  const opened = await run(`({ hash: location.hash, top: window.scrollY })`)
  await run('history.back()')
  await waitFor(both, '«Сегодня» после «Назад»')
  const back = await run('location.hash')
  await go(`/?day=${then}`)
  await act(`byText('button', 'К сегодняшнему дню')?.click()`)
  await waitFor(both, '«Сегодня» после «К сегодняшнему дню»')
  const returned = await run('location.hash')
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(500)
  check(
    'тап в «В этот день» открывает тот день сверху; в прошлом дне ни «Рядом», ни «В этот день»; «Назад» и «К сегодняшнему дню» — на «Сегодня» — Р-87',
    from > 0 &&
      opened?.hash === `#/?day=${then}` &&
      opened.top === 0 &&
      past?.nearby.length === 0 &&
      past.rows.length === 0 &&
      back === '#/' &&
      returned === '#/',
    `листали до ${from}; ${JSON.stringify(opened)}; ${JSON.stringify(past)}; «Назад» ${back}; «К сегодняшнему» ${returned}`,
  )

  // ─ Выключатель: раздел свёрнут, сразу за «Напоминаниями»; помнит устройство.
  const toggle = `[...document.querySelectorAll('.check')].find((el) => el.textContent.trim().startsWith('Показывать на главном экране'))?.querySelector('input')`
  const titles = async () => {
    await go('/settings')
    const found = await foldTitles()
    await unfold('Рядом')
    return found ?? []
  }
  const sections = await titles()
  const settings = await screen()
  await act(`${toggle}?.click()`)
  await sleep(500)
  await go('/')
  await reload(`${TODAY_READY} && document.querySelector('.then__row') !== null`, '«Сегодня» без «Рядом»')
  await settle()
  const off = await around()
  await titles()
  const kept = await run(`${toggle}?.checked`)
  await act(`${toggle}?.click()`)
  await sleep(500)
  await go('/')
  await waitFor(both, '«Рядом» снова включено')
  check(
    '«Настройки» → «Рядом» — за «Напоминаниями»: сказано, что видят соседи; выключил — блока нет и после перезагрузки — Р-87',
    sections.indexOf('Рядом') === sections.indexOf('Напоминания') + 1 &&
      has(settings, 'приёмы без записи') &&
      has(settings, 'только для этого устройства') &&
      off?.nearby.length === 0 &&
      kept === false,
    `${sections.join(', ')}; без «Рядом»: ${JSON.stringify(off?.nearby)}; галочка ${kept}`,
  )

  await inBase('trapeza', 'intake', `${JSON.stringify(ids)}.forEach((id) => store.delete(id))`)
  await reload()
}

/**
 * Форма пишет только изменённое (Р-86): пока она открыта, блюдо меняет ответ
 * ИИ, а запись — тап по тому же блюду. На своих блюдах и 14 марта, где других
 * записей нет; «Выпечка прогона» осталась от `removeScenario`.
 */
async function editScenario() {
  const soup = 'Каша прогона'
  const drink = 'Кисель прогона'
  const place = 'Выпечка прогона'
  const field = (dish, name) => `${rowOf(dish)}?.querySelector('[name="dish-${name}"]')`
  const type = (dish, name, text) => act(`set(${field(dish, name)}, ${JSON.stringify(text)})`)
  const click = (dish, label) =>
    act(`[...(${rowOf(dish)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === ${JSON.stringify(label)})?.click()`)
  const openCard = async (dish) => {
    await act(`${rowOf(dish)}?.querySelector('.cat__name').click()`)
    await sleep(500)
  }
  const rowText = (dish) => run(`${rowOf(dish)}?.querySelector('.cat__name').textContent.trim() ?? ''`)
  const isOpen = (dish) => run(`${rowOf(dish)}?.querySelector('.cat__body') != null`)
  const planText = () => run(`document.querySelector('.import__plan')?.innerText ?? ''`)
  const updatedAt = (dish) => run(`new Promise((done) => {
    const opening = indexedDB.open('trapeza')
    opening.onsuccess = () => {
      const all = opening.result.transaction('dishes').objectStore('dishes').getAll()
      all.onsuccess = () => {
        opening.result.close()
        done(all.result.find((each) => each.name === ${JSON.stringify(dish)})?.updatedAt ?? '')
      }
    }
  })`)
  const parse = async (dish) => {
    await act(`set(document.querySelector('[name="fill-answer"]'), ${JSON.stringify(JSON.stringify({ format: 'trapeza-import', version: 1, dishes: [dish] }))})`)
    await sleep(200)
    await act(`byText('button', 'Разобрать')?.click()`)
    await sleep(700)
  }
  const load = async () => {
    await act(`startsWith('button', 'Загрузить')?.click()`)
    await sleep(1000)
  }

  await go('/dishes')
  await unfold('Новое блюдо')
  for (const name of [soup, drink]) {
    await act(`set(document.querySelector('[name="dish-name"]'), ${JSON.stringify(name)})`)
    await sleep(200)
    await act(`byText('button', 'Добавить')?.click()`)
    await sleep(700)
  }
  await unfold('Без категории')
  await unfold('Заполнить с ИИ')

  // ─ 1. Карточка открыта, порция вписана, ИИ дописал остальное — и категорию: блюдо переехало.
  await openCard(soup)
  await type(soup, 'portionGrams', '300')
  await sleep(200)
  await parse({ name: soup, category: place, kcal100: 90, ingredients: [{ product: 'Пшено', amount: 50, unit: 'г' }] })
  await load()
  const shown = await run(`({
    portion: ${field(soup, 'portionGrams')}?.value,
    kcal: ${field(soup, 'kcal100')}?.value,
    category: ${field(soup, 'category')}?.selectedOptions[0]?.textContent.trim(),
  })`)
  const loaded = has(await screen(), 'Дописано: 1 блюдо')
  await click(soup, 'Сохранить')
  await sleep(800)
  const saved = await rowText(soup)
  const closed = !(await isOpen(soup))
  check(
    'карточка открыта, ИИ дописал калории, состав и категорию: карточка их показывает, вписанная порция цела, «Сохранить» ничего не стёр — Р-86',
    loaded &&
      shown?.portion === '300' &&
      shown.kcal === '90' &&
      shown.category === place &&
      saved === `${soup} · порция 300 г · 90 ккал/100 г · состав` &&
      closed,
    `${JSON.stringify(shown)}; «${saved}»`,
  )

  // ─ Ничего не менял — запись в базу не ушла.
  const before = await updatedAt(soup)
  await openCard(soup)
  await click(soup, 'Сохранить')
  await sleep(800)
  const after = await updatedAt(soup)
  check(
    '«Сохранить» без изменений закрывает карточку, а блюдо не переписывает — Р-86',
    before !== '' && before === after && !(await isOpen(soup)),
    `${before} → ${after}`,
  )

  // ─ 2. Наоборот: ответ разобран, блюдо поправлено в карточке, потом «Загрузить».
  await parse({ name: drink, portionGrams: 200, kcal100: 500 })
  const firstPlan = await planText()
  await openCard(drink)
  await type(drink, 'kcal100', '40')
  await type(drink, 'portionGrams', '250')
  await sleep(200)
  await click(drink, 'Сохранить')
  await sleep(1000)
  const secondPlan = await planText()
  // Заполнено всё, что было в ответе; порцию стёрли — ответу снова есть что дописать.
  await openCard(drink)
  await type(drink, 'portionGrams', '')
  await sleep(200)
  await click(drink, 'Сохранить')
  await sleep(1000)
  const thirdPlan = await planText()
  await load()
  const kept = await rowText(drink)
  check(
    'блюдо поправили после «Разобрать»: сводка уже новая, «Загрузить» правку не стирает, «Дописано» на месте — Р-86',
    has(firstPlan, 'Изменится: 1 блюдо') &&
      has(secondPlan, 'Добавлять нечего') &&
      has(thirdPlan, 'Изменится: 1 блюдо') &&
      kept === `${drink} · порция 200 г · 40 ккал/100 г` &&
      has(await screen(), 'Дописано: 1 блюдо') &&
      (await planText()) === '',
    `«${line(firstPlan, 'Изменится')}» → «${line(secondPlan, 'нечего')}» → «${line(thirdPlan, 'Изменится')}»; «${kept}»`,
  )

  // ─ 4. «В архив»: с ошибкой — отказ, текст цел; без неё — уходит вместе с рецептом.
  await openCard(soup)
  await act(`[...(${rowOf(soup)}?.querySelectorAll('.fold__btn[aria-expanded="false"]') ?? [])].find((el) => el.textContent.trim() === 'Рецепт')?.click()`)
  await sleep(400)
  await type(soup, 'recipe', 'Пшено залить молоком')
  await sleep(200)
  await type(soup, 'portionGrams', 'много')
  await sleep(200)
  await click(soup, 'В архив')
  await sleep(800)
  const refused = await run(`({
    problem: ${rowOf(soup)}?.querySelector('.error')?.textContent.trim(),
    recipe: ${field(soup, 'recipe')}?.value,
  })`)
  await type(soup, 'portionGrams', '300')
  await sleep(200)
  await click(soup, 'В архив')
  await sleep(800)
  const gone = (await rowText(soup)) === ''
  await unfold('Архив')
  await act(`[...document.querySelectorAll('li.cat__head')].find((el) => el.querySelector('.cat__name')?.textContent.trim() === ${JSON.stringify(soup)})
    ?.querySelector('button')?.click()`)
  await sleep(800)
  const restored = await rowText(soup)
  check(
    '«В архив» сохраняет дописанный рецепт; набрано с ошибкой — причина под формой, блюдо не в архиве, текст цел — Р-86',
    refused?.problem === 'Порция — число больше нуля' &&
      refused.recipe === 'Пшено залить молоком' &&
      gone &&
      restored === `${soup} · порция 300 г · 90 ккал/100 г · рецепт · состав`,
    `${JSON.stringify(refused)}; из списка ${gone ? 'ушло' : 'не ушло'}; после «Вернуть» «${restored}»`,
  )

  // ─ 3. Правка записи открыта, то же блюдо тапнули ещё раз.
  await go('/?day=2026-03-14')
  await openMeal('Обед')
  await tapChip('Щи')
  await sleep(800)
  await editRecord('Щи')
  await tapChip('Щи')
  await sleep(800)
  const portions = await run(`document.querySelector('[name="intake-portions"]')?.value ?? ''`)
  await rateAndSave(4)
  const record = await run(`document.querySelector('[aria-label="Поправить: Щи"]')?.textContent.trim() ?? ''`)
  check(
    'правка записи открыта, тап прибавил порцию: форма показывает две, звёзды сохранились поверх — Р-86',
    portions === '2' && record === 'Щи · 2 порции · ★4',
    `в форме «${portions}»; «${record}»`,
  )
  await act(`window.confirm = () => true`)
  await clickInMeal('Обед', 'Очистить')
  await sleep(1000)
}

/**
 * Отметки «Покупок» — поверх свежих, архивное без состава названо (Р-92). Второе
 * окно — запись в `settings` мимо экрана. Капуста и картофель — из щей 10 марта,
 * без состава в окне — кисель и торт: они и уходят в архив.
 */
async function marksScenario() {
  const today = await daysAgo(0)
  /** Настройка базы — как её оставило бы соседнее окно. */
  const put = (key, value) => inBase('trapeza', 'settings', `store.put(${JSON.stringify({ key, value })})`)
  const inSettings = (key) => run(`new Promise((done, fail) => {
    const opening = indexedDB.open('trapeza')
    opening.onerror = () => fail(opening.error)
    opening.onsuccess = () => {
      const row = opening.result.transaction('settings').objectStore('settings').get(${JSON.stringify(key)})
      row.onsuccess = () => { opening.result.close(); done(row.result?.value ?? null) }
    }
  })`)
  const bought = async () => (await inSettings('shoppingBought'))?.slice().sort().join()
  const item = (name) => `[...document.querySelectorAll('.shop-item')]
    .find((el) => el.querySelector('.shop-item__text')?.firstChild?.textContent === ${JSON.stringify(name)})`
  const done = () => run(`[...document.querySelectorAll('.shop-item--done .shop-item__text')].map((el) => el.firstChild.textContent).sort().join()`)
  const tick = async (...names) => {
    await act(names.map((name) => `;${item(name)}?.querySelector('.check-btn')?.click()`).join('\n'))
    await sleep(500)
  }
  const focus = async () => {
    await run(`window.dispatchEvent(new Event('focus'))`)
    await sleep(500)
  }

  // ─ Капусту отметили в соседнем окне, картофель — здесь.
  await go('/shopping')
  await waitFor(`${item('Капуста')} !== undefined && ${item('Картофель')} !== undefined`, 'капуста и картофель в «Покупках»')
  await put('shoppingBought', ['капуста|g'])
  await put('shoppingBoughtDay', today)
  const before = await done()
  await tick('Картофель')
  const both = await bought()
  await focus()
  const seen = await done()
  check(
    'отмеченное в соседнем окне не стёрто отметкой здесь: в базе оба, после возврата в окно на экране оба — Р-92',
    before === '' && both === 'капуста|g,картофель|pcs' && seen === 'Капуста,Картофель',
    JSON.stringify({ before, both, seen }),
  )

  // ─ Соседнее окно сняло картофель и убрало соль «всегда дома»; здесь — только вернулись.
  await put('shoppingBought', ['капуста|g'])
  await put('shoppingHome', ['соль'])
  await focus()
  const synced = await done()
  await act(`${item('Картофель')}?.querySelector('.shop-item__home')?.click()`)
  await sleep(500)
  const home = (await inSettings('shoppingHome'))?.join()
  await put('shoppingHome', [])
  await focus()
  check(
    'возврат в окно показывает снятое в соседнем; «всегда дома» — тоже поверх свежего — Р-92',
    synced === 'Капуста' && home === 'соль,картофель' && (await run(`${item('Картофель')} !== undefined`)),
    JSON.stringify({ synced, home }),
  )

  // ─ «Новый список» очищает и отмеченное в соседнем окне; два тапа подряд друг друга не стирают.
  await put('shoppingBought', ['капуста|g', 'картофель|pcs'])
  await act(`byText('button', 'Новый список')?.click()`)
  await sleep(500)
  const cleared = await bought()
  await tick('Капуста', 'Картофель')
  const quick = await bought()
  check(
    '«Новый список» очищает лежащее сейчас; два тапа подряд — в базе оба — Р-92',
    cleared === '' && quick === 'капуста|g,картофель|pcs' && (await done()) === 'Капуста,Картофель',
    JSON.stringify({ cleared, quick }),
  )

  // ─ Не записалось: строка ошибки, на экране — то, что в базе.
  await run(`(() => {
    window.__put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'settings') throw new Error('место кончилось')
      return window.__put.apply(this, args)
    }
  })()`)
  await tick('Капуста')
  const failed = { error: await run(`document.querySelector('.error')?.textContent.trim() ?? ''`), done: await done(), base: await bought() }
  await run(`(() => { IDBObjectStore.prototype.put = window.__put })()`)
  await tick('Капуста')
  const later = { error: await run(`document.querySelector('.error')?.textContent.trim() ?? ''`), done: await done() }
  check(
    'отметка не записалась — ошибка на экране, а отмечено то, что лежит в базе; следующий тап проходит — Р-92',
    failed.error !== '' &&
      failed.done === 'Капуста,Картофель' &&
      failed.base === 'капуста|g,картофель|pcs' &&
      later.error === '' &&
      later.done === 'Картофель',
    JSON.stringify({ failed, later }),
  )
  await act(`byText('button', 'Новый список')?.click()`)
  await sleep(500)

  // ─ Блюда без состава: одно в архиве — пометка и ссылка, оба — ссылки нет.
  const archive = async (name) => {
    await go(`/dishes?q=${encodeURIComponent(name)}`)
    await waitFor(`${rowOf(name)} !== undefined`, `${name} на «Блюдах»`)
    await act(`${rowOf(name)}?.querySelector('.cat__name').click()`)
    await sleep(500)
    await act(`[...(${rowOf(name)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'В архив')?.click()`)
    await sleep(800)
  }
  const missing = async () => {
    await go('/shopping')
    await waitFor(`document.querySelector('.shop__basis') !== null`, 'основание «Как обычно»')
    await unfold(await run(`[...document.querySelectorAll('.fold__btn')].map((el) => el.textContent.trim()).find((text) => text.includes('без состава')) ?? ''`))
    return run(`({
      dishes: [...document.querySelectorAll('.shop__missing .shop__dish')].map((el) => el.textContent.trim()),
      link: [...document.querySelectorAll('.shop__fill')].some((el) => el.textContent.trim() === 'Заполнить все с ИИ'),
      note: document.querySelector('#root').innerText.includes('Блюда из архива ИИ не спрашивает'),
    })`)
  }
  const none = await missing()
  await archive('Торт')
  const one = await missing()
  const fit = await atWidths([320, 360, 768], fitOf('.shop__missing a, .shop__fill, .shop__basis'))
  await archive('Кисель')
  const all = await missing()
  const same = (state, dishes, link, note) =>
    JSON.stringify(state) === JSON.stringify({ dishes, link, note })
  check(
    'без состава и в архиве — пометка и строка, что ИИ не спрашивает; одни архивные — «Заполнить все с ИИ» нет — Р-92',
    same(none, ['Кисель', 'Торт'], true, false) &&
      same(one, ['Кисель', 'Торт (в архиве)'], true, true) &&
      same(all, ['Кисель (в архиве)', 'Торт (в архиве)'], false, true) &&
      fit.every(({ seen: each }) => fits(each)),
    JSON.stringify({ none, one, all, fit }),
  )
}

/** Открыт ли вопрос «Набранное не сохранено» (Я-64 «FamilyCore»). */
const leaveAsked = () => run(`document.querySelector('dialog.leave[open]') !== null`)

/** Ответ на вопрос; дольше остальных пауз: треть секунды после «Уйти» формы ещё не в счёт. */
async function answerLeave(label) {
  await act(`[...document.querySelectorAll('dialog.leave[open] button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)})?.click()`)
  await sleep(1200)
}

/** «Назад» браузера — и спросило ли приложение. */
async function backAsked() {
  await run('history.back()')
  await sleep(700)
  return leaveAsked()
}

const STAY = 'Остаться'
const LEAVE = 'Уйти без сохранения'

/**
 * Набранное не пропадает молча (Р-91) — сторож двенадцати форм: новая форма
 * без `useUnsaved` теряет, как раньше, и её место — в списке `forms`. На своих
 * блюдах и 15 марта, где других записей нет; сегодняшнее за собой убирает.
 */
async function leaveScenario() {
  const dish = 'Рагу прогона'
  const other = 'Кисель прогона'
  const category = 'Уход прогона'
  const template = 'Обед ухода'
  const norm = 'Проба прогона'
  const DAY = '/?day=2026-03-15'
  const NORMS = '/week?w=2026-02-18'
  const AWAY = '/feed'

  const named = (name) => `document.querySelector('[name="${name}"]')`
  const inRow = (name, field) => `${rowOf(name)}?.querySelector('[name="${field}"]')`
  const gap = `[...document.querySelectorAll('.kcal__gap')].find((el) => el.querySelector('.kcal__dish').textContent.trim() === ${JSON.stringify(dish)})`
  const type = async (field, text) => {
    await act(`set(${field}, ${JSON.stringify(text)})`)
    await sleep(200)
  }
  const valueOf = (field) => run(`${field}?.value ?? null`)
  const press = async (label, wait = 800) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const pressIn = async (name, label) => {
    await act(`[...(${rowOf(name)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === ${JSON.stringify(label)})?.click()`)
    await sleep(800)
  }
  const tapName = async (name) => {
    await act(`${rowOf(name)}?.querySelector('.cat__name').click()`)
    await sleep(500)
  }
  const tapNorm = async (name) => {
    await act(`document.querySelector('[aria-label=${JSON.stringify(`Поправить норму: ${name}`)}]')?.click()`)
    await sleep(400)
  }
  const parse = async (fields) => {
    await type(named('fill-answer'), JSON.stringify({ format: 'trapeza-import', version: 1, dishes: [{ name: dish, ...fields }] }))
    await press('Разобрать', 700)
  }
  const reach = async (at) => {
    await go(AWAY)
    await go(at)
  }
  const hash = () => run('location.hash')

  await go(DAY)
  await openMeal('Обед')
  for (const name of ['Щи', 'Компот']) {
    await tapChip(name)
    await sleep(800)
  }

  // ─ Каждая форма: открыть, набрать, «Назад» — вопрос; «Остаться» — на месте; записать, «Назад» — ушли молча.
  const answer = JSON.stringify({ format: 'trapeza-import', version: 1, dishes: [{ name: dish, kcal100: 90, category }] })
  const forms = [
    { what: 'новое блюдо', at: '/dishes', open: () => unfold('Новое блюдо'), field: named('dish-name'), text: dish, save: () => press('Добавить') },
    {
      what: 'карточка блюда',
      at: '/dishes',
      open: async () => {
        await unfold('Без категории')
        await tapName(dish)
      },
      field: inRow(dish, 'dish-portionGrams'),
      text: '250',
      save: () => pressIn(dish, 'Сохранить'),
    },
    { what: 'новая категория', at: '/dishes?v=categories', open: () => settle(), field: named('category-name'), text: category, save: () => press('Добавить категорию') },
    {
      // Двойной пробел запись убирает: с набранным она уже не совпадёт буква в букву.
      what: 'категория',
      at: '/dishes?v=categories',
      open: () => tapName(category),
      field: inRow(category, 'category-regroup'),
      text: 'Группа  прогона',
      save: () => pressIn(category, 'Сохранить'),
    },
    {
      // Записали и открыли снова: в поле прежнее имя, но набранным оно уже не считается.
      what: '«Сохранить как шаблон», и открытый снова после записи',
      at: DAY,
      open: () => clickInMeal('Обед', 'Сохранить как шаблон').then(() => sleep(400)),
      field: named('template-name'),
      text: template,
      save: async () => {
        await press('Сохранить')
        await clickInMeal('Обед', 'Сохранить как шаблон')
        await sleep(400)
      },
    },
    {
      what: 'название шаблона',
      at: '/dishes?v=templates',
      open: () => tapName(template),
      field: named('template-rename'),
      text: `${template} новый`,
      save: () => press('Сохранить'),
    },
    { what: 'правка записи', at: DAY, open: () => editRecord('Щи'), field: named('intake-note'), text: 'без соли', save: () => press('Сохранить') },
    {
      what: '«Не было» с причиной',
      at: DAY,
      open: () => clickInMeal('Ужин', 'Не было').then(() => sleep(400)),
      field: named('skip-reason'),
      text: 'не успел',
      save: () => press('Готово'),
    },
    {
      what: 'норма недели',
      at: NORMS,
      open: async () => {
        await unfold('Нормы')
        await press('Новая норма', 400)
      },
      field: named('norm-name'),
      text: norm,
      save: async () => {
        for (const at of [0, 1]) {
          await act(`document.querySelectorAll('[name="norm-category"]')[${at}].click()`)
          await sleep(200)
        }
        await type(named('norm-max'), '3')
        await press('Сохранить', 900)
      },
    },
    {
      what: 'норма калорий',
      at: '/settings',
      open: async () => {
        await unfold('Норма калорий')
        await press('Поставить норму калорий', 400)
      },
      field: named('kcal-min'),
      text: '9000',
      save: () => press('Сохранить'),
    },
    {
      what: 'калорийность в блоке «Калории»',
      at: '/',
      open: async () => {
        const meal = await run(`[...document.querySelectorAll('.meal')].find((el) => el.querySelector('.meal__pick'))?.querySelector('.fold__btn').textContent.trim() ?? ''`)
        await openMeal(meal || 'Обед')
        await tapChip(dish)
        await sleep(800)
      },
      field: `${gap}?.querySelector('input')`,
      text: '120',
      save: async () => {
        await act(`${gap}?.querySelector('button').click()`)
        await sleep(900)
      },
    },
    {
      // Разобран, но не загружен: сводка с делом внутри — терять есть что.
      what: '«Заполнить с ИИ» — ответ разобран',
      at: '/dishes',
      open: () => unfold('Заполнить с ИИ'),
      field: named('fill-answer'),
      text: answer,
      typed: () => press('Разобрать', 700),
      save: async () => {
        await act(`startsWith('button', 'Загрузить')?.click()`)
        await sleep(1000)
      },
    },
  ]
  for (const { what, at, open: openForm, field, text, typed, save } of forms) {
    await reach(at)
    await openForm()
    await type(field, text)
    await typed?.()
    const asked = await backAsked()
    await answerLeave(STAY)
    const stayed = { hash: await hash(), value: await valueOf(field), asked: await leaveAsked() }
    await save()
    const again = await backAsked()
    const left = await hash()
    if (again) await answerLeave(LEAVE)
    check(
      `${what}: набрано — «Назад» спрашивает, «Остаться» — набранное на месте; записано — уходит без вопроса — Р-91`,
      asked && stayed.hash === `#${at}` && stayed.value === text && !stayed.asked && !again && left === `#${AWAY}`,
      `спросило ${asked}; ${JSON.stringify(stayed)}; после записи спросило ${again}, экран ${left}`,
    )
  }

  // ─ Терять нечего — вопроса нет.
  await reach('/dishes')
  await unfold(category)
  await tapName(dish)
  await act(`[...(${rowOf(dish)}?.querySelectorAll('.fold__btn[aria-expanded="false"]') ?? [])].find((el) => el.textContent.trim().startsWith('Состав'))?.click()`)
  await sleep(400)
  await pressIn(dish, '+ продукт')
  const emptyRow = await run(`${rowOf(dish)}?.querySelectorAll('.ingredient-row').length`)
  const rowAsked = await backAsked()

  await reach('/dishes')
  await parse({ kcal100: 500 })
  const nothing = await run(`document.querySelector('.import__plan')?.innerText ?? ''`)
  const spentAsked = await backAsked()

  await reach(NORMS)
  await tapNorm(norm)
  const checked = () => run(`[...document.querySelectorAll('[name="norm-category"]:checked')].length`)
  const boxes = await checked()
  for (let time = 0; time < 2; time++) {
    await act(`document.querySelectorAll('[name="norm-category"]')[0].click()`)
    await sleep(300)
  }
  const boxesAfter = await checked()
  const boxAsked = await backAsked()
  check(
    'вопроса нет: пустая строка состава, пустая сводка ответа ИИ, снятая и возвращённая галочка нормы — Р-91',
    emptyRow === 1 && rowAsked === false && has(nothing, 'Добавлять нечего') && spentAsked === false && boxes === 2 && boxesAfter === 2 && boxAsked === false,
    `строк состава ${emptyRow}, вопрос ${rowAsked}; «${line(nothing, 'нечего')}», вопрос ${spentAsked}; галочек ${boxes} → ${boxesAfter}, вопрос ${boxAsked}`,
  )

  // ─ Блюдо: соседняя строка, своё название, свёрнутая категория, другая вкладка.
  await reach('/dishes')
  await act(`set(document.querySelector('.search'), 'прогона')`)
  await sleep(500)
  await tapName(dish)
  await tapName(other)
  const cleanSwitch = !(await leaveAsked()) && (await run(`${inRow(other, 'dish-name')} != null && ${inRow(dish, 'dish-name')} == null`))
  await type(inRow(other, 'dish-portionGrams'), '777')
  await tapName(dish)
  const rowSwitch = await leaveAsked()
  await answerLeave(STAY)
  const rowKept = await valueOf(inRow(other, 'dish-portionGrams'))
  await tapName(other)
  const ownName = await leaveAsked()
  await answerLeave(STAY)
  await tapName(dish)
  await answerLeave(LEAVE)
  const switched = await run(`${inRow(dish, 'dish-name')} != null && ${inRow(other, 'dish-name')} == null`)
  check(
    'другое блюдо списка и тап по названию открытого: набрано — спрашивает, «Остаться» — на месте, «Уйти» — открыто другое; не набрано — без вопроса — Р-91',
    cleanSwitch && rowSwitch && rowKept === '777' && ownName && switched,
    `чистая ${cleanSwitch}; соседняя ${rowSwitch}, «${rowKept}»; своё название ${ownName}; после «Уйти» открыто другое ${switched}`,
  )

  await type(inRow(dish, 'dish-portionGrams'), '888')
  await act(`set(document.querySelector('.search'), '')`)
  await sleep(500)
  await unfold(category)
  await act(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === ${JSON.stringify(category)})?.click()`)
  await sleep(400)
  const hidden = !(await leaveAsked()) && (await run(`${rowOf(dish)} === undefined`))
  const hiddenAsked = await backAsked()
  const dialogFit = await atWidths([320, 360], fitOf('dialog.leave[open] h2, dialog.leave[open] p, dialog.leave[open] button'))
  await answerLeave(STAY)
  await unfold(category)
  const hiddenKept = await valueOf(inRow(dish, 'dish-portionGrams'))
  check(
    'набрано в карточке, категория свёрнута: сворачивается без вопроса, «Назад» спрашивает, набранное на месте — Р-91',
    hidden && hiddenAsked && hiddenKept === '888',
    `спрятано ${hidden}; спросило ${hiddenAsked}; «${hiddenKept}»`,
  )
  check(
    'вопрос на 320 и 360: надписи целиком, кнопки от 44, вбок не листается — Р-91',
    dialogFit.every(({ seen }) => seen?.count === 4 && fits(seen)),
    JSON.stringify(dialogFit),
  )
  await act(`[...document.querySelectorAll('.dish-views .chip')].find((el) => el.textContent.trim() === 'Шаблоны')?.click()`)
  await sleep(500)
  const tabAsked = await leaveAsked()
  await answerLeave(LEAVE)
  const tabHash = await hash()
  await go(AWAY)
  const tabAgain = await leaveAsked()
  check(
    'вкладка «Шаблоны» с набранным в карточке: «Уйти» увёл, с «Шаблонов» второго вопроса нет — Р-91',
    tabAsked && tabHash === '#/dishes?v=templates' && !tabAgain && (await hash()) === `#${AWAY}`,
    `спросило ${tabAsked}; ${tabHash}; второй раз ${tabAgain}`,
  )

  // ─ Запись: соседняя строка приёма и «‹» дня.
  await reach(DAY)
  await editRecord('Щи')
  await type(named('intake-note'), 'с перцем')
  await editRecord('Компот')
  const recordAsked = await leaveAsked()
  await answerLeave(STAY)
  await act(`document.querySelector('[aria-label="Предыдущий день"]')?.click()`)
  await sleep(500)
  const dayAsked = await leaveAsked()
  await answerLeave(STAY)
  const noteKept = await valueOf(named('intake-note'))
  const dayStayed = await hash()
  await act(`document.querySelector('[aria-label="Предыдущий день"]')?.click()`)
  await sleep(500)
  await answerLeave(LEAVE)
  const dayLeft = await hash()
  check(
    'правка записи: другая запись приёма и «‹» дня спрашивают, «Остаться» — заметка на месте, «Уйти» — вчерашний день — Р-91',
    recordAsked && dayAsked && noteKept === 'с перцем' && dayStayed === `#${DAY}` && dayLeft === '#/?day=2026-03-14',
    `запись ${recordAsked}; день ${dayAsked}; «${noteKept}»; ${dayStayed} → ${dayLeft}`,
  )

  // ─ Норма: другая норма, «Новая норма» и ссылка-день — она идёт мимо маршрутов.
  await reach(NORMS)
  await tapNorm(norm)
  await type(named('norm-max'), '2')
  await tapNorm('Сладкое')
  const normAsked = await leaveAsked()
  await answerLeave(STAY)
  await press('Новая норма', 400)
  const newAsked = await leaveAsked()
  await answerLeave(STAY)
  await act(`document.querySelector('.chart a.chart__col')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`)
  await sleep(700)
  const linkAsked = await leaveAsked()
  await answerLeave(STAY)
  const normKept = { max: await valueOf(named('norm-max')), hash: await hash() }
  await tapNorm('Сладкое')
  await answerLeave(LEAVE)
  const normName = await valueOf(named('norm-name'))
  check(
    '«Неделя»: другая норма, «Новая норма» и ссылка-день спрашивают, набранное на месте; «Уйти» — открыта другая — Р-91',
    normAsked && newAsked && linkAsked && normKept.max === '2' && normKept.hash === `#${NORMS}` && normName === 'Сладкое',
    `норма ${normAsked}; новая ${newAsked}; день ${linkAsked}; ${JSON.stringify(normKept)}; открыта «${normName}»`,
  )

  // ─ «Как обычно?»: «Не было» у другого приёма закрывает начатую причину. Вчерашние обед и ужин
  // прежние сценарии записали и отметили — здесь они снова ждут ответа, при любом часе прогона.
  await act(`window.confirm = () => true`)
  await go(`/?day=${await daysAgo(1)}`)
  for (const meal of ['Обед', 'Ужин']) {
    for (const label of ['Очистить', 'Снять «Не было»']) {
      await clickInMeal(meal, label)
      await sleep(800)
    }
  }
  await reach('/')
  await unfold('Как обычно?')
  const askSkip = async () => {
    await act(`[...document.querySelectorAll('.usual__row button')].find((el) => el.textContent.trim() === 'Не было')?.click()`)
    await sleep(400)
  }
  const usual = await run(`document.querySelectorAll('.usual__row').length`)
  await askSkip()
  await type(named('skip-reason'), 'гости')
  await askSkip()
  const usualAsked = await leaveAsked()
  await answerLeave(STAY)
  const reasonKept = await valueOf(named('skip-reason'))
  await press('Отмена', 400)
  check(
    '«Как обычно?»: «Не было» у другого приёма при начатой причине спрашивает — Р-91',
    usual >= 2 && usualAsked && reasonKept === 'гости',
    `строк ${usual}; спросило ${usualAsked}; «${reasonKept}»`,
  )

  // За собой: сегодняшняя запись, норма калорий, день 15 марта.
  await act(`window.confirm = () => true`)
  await editRecord(dish)
  await press('Удалить')
  await press('Поменять норму калорий', 400)
  await press('Снять норму')
  await go(DAY)
  await clickInMeal('Обед', 'Очистить')
  await sleep(1200)
}

/**
 * Полночь ждёт набранного (Р-94): часы страницы переводятся за полночь, и экран
 * узнаёт о новом дне, как после возврата из фона. «Сегодня» — правка записи,
 * «Не было», шаблон дня, новое блюдо; «Неделя» — новая норма и правка нормы.
 */
async function midnightScenario() {
  const DAY_LINE = 'Наступил новый день — экран перейдёт на него после записи.'
  const WEEK_LINE = 'Началась новая неделя — экран перейдёт на неё после записи.'
  const [day, next] = [await daysAgo(0), await daysAgo(-1)]
  const toSunday = await run(`(7 - new Date().getDay()) % 7`)
  const [week, nextWeek] = [await daysAgo(6 - toSunday), await daysAgo(-1 - toSunday)]

  /** Часы страницы: день от настоящего сегодня и время. Страница узнаёт о них, как после возврата из фона. */
  const clock = async (days, time) => {
    const [hours, minutes] = time.split(':').map(Number)
    await run(`(() => {
      const Real = (window.__realDate ??= Date)
      const at = new Real()
      const shift = new Real(at.getFullYear(), at.getMonth(), at.getDate() + ${days}, ${hours}, ${minutes}).getTime() - at.getTime()
      window.Date = class extends Real {
        constructor(...args) {
          if (args.length === 0) super(Real.now() + shift)
          else super(...args)
        }
        static now() { return Real.now() + shift }
      }
      document.dispatchEvent(new Event('visibilitychange'))
    })()`)
    await sleep(700)
  }
  /** Экран заново, в 23:40 дня `days`: приём — по этим часам. */
  const evening = async (hash, days = 0) => {
    await clock(days, '23:40')
    await go('/feed')
    await go(hash)
  }
  const midnight = (days = 0) => clock(days + 1, '00:05')

  /** Какой день или неделя на экране и как подписаны. */
  const shown = (field) =>
    run(`(() => {
      const head = document.querySelector('.screen-head').innerText
      return {
        day: ${fieldNamed(field)}?.value,
        now: head.includes('· сегодня') || head.includes('· идёт'),
        held: head.includes(${JSON.stringify(DAY_LINE)}) || head.includes(${JSON.stringify(WEEK_LINE)}),
      }
    })()`)
  const isNow = (seen, on) => seen.day === on && seen.now && !seen.held
  const isHeld = (seen, on) => seen.day === on && !seen.now && seen.held
  const lying = async (store, test) => (await baseRows(store)).filter((each) => !each.deleted && test(each))

  // ─ Ничего не набрано — новый день сразу, и правка, где ничего не меняли, его не держит.
  await evening('/')
  const before = await shown('day')
  await midnight()
  const clean = await shown('day')
  await evening('/')
  await editRecord('Щи')
  await midnight()
  const opened = await shown('day')
  check(
    'полночь, ничего не набрано: «Сегодня» сразу на новом дне, и с открытой нетронутой правкой — Р-94',
    isNow(before, day) && isNow(clean, next) && isNow(opened, next),
    JSON.stringify([before, clean, opened]),
  )

  // ─ Правка записи: две полуночи подряд день прежний; записали — в него, экран на новом.
  await evening('/')
  await editRecord('Щи')
  await typeIn('intake-note', 'полночь прогона')
  await midnight()
  const first = await shown('day')
  const fit = await atWidths([320, 360], fitOf('.screen-head p, .screen-head .link-btn'))
  await midnight(1)
  const second = await shown('day')
  const note = await valueIn('intake-note')
  await midnight()
  await pressButton('Сохранить')
  const written = await shown('day')
  const [noted] = await lying('intake', (each) => each.note === 'полночь прогона')
  check(
    'полночь при набранной заметке: всё на месте, день прежний и без «сегодня», две полуночи подряд; записали — запись в прежнем дне, экран на новом — Р-94',
    isHeld(first, day) && isHeld(second, day) && note === 'полночь прогона' && noted?.date === day && isNow(written, next),
    `${JSON.stringify([first, second, written])}; «${note}»; запись ${noted?.date}`,
  )
  check(
    'строка о новом дне на 320 и 360: надпись целиком, вбок не листается — Р-94',
    fit.every(({ seen }) => seen?.count > 0 && seen.cut.length === 0 && seen.outside.length === 0 && seen.sideways === 0),
    JSON.stringify(fit),
  )

  // ─ «К сегодняшнему дню» с удержанного дня: вопрос; адрес при этом не меняется.
  await evening('/')
  await editRecord('Щи')
  await typeIn('intake-note', 'передумали')
  await midnight()
  await pressButton('К сегодняшнему дню')
  const asked = await leaveAsked()
  await answerLeave(STAY)
  const stayed = [await shown('day'), await valueIn('intake-note')]
  await pressButton('К сегодняшнему дню')
  await answerLeave(LEAVE)
  const gone = [await shown('day'), await valueIn('intake-note')]
  check(
    '«К сегодняшнему дню» с удержанного дня: «Остаться» — заметка на месте, «Уйти» — новый день без формы — Р-94',
    asked && isHeld(stayed[0], day) && stayed[1] === 'передумали' && isNow(gone[0], next) && gone[1] === null,
    JSON.stringify([asked, ...stayed, ...gone]),
  )

  // ─ День из адреса: от полуночи не меняется, набранное на месте, строки о новом дне нет.
  await evening(`/?day=${day}`)
  await editRecord('Щи')
  await typeIn('intake-note', 'день выбран')
  await midnight()
  const chosen = [await shown('day'), await valueIn('intake-note')]
  await pressButton('Отмена')
  const chosenLeft = await shown('day')
  check(
    'день, выбранный руками, от полуночи не меняется: набранное на месте, после «Отмены» — тот же день — Р-94',
    chosen[0].day === day && !chosen[0].held && chosen[1] === 'день выбран' && chosenLeft.day === day && !chosenLeft.held,
    JSON.stringify([...chosen, chosenLeft]),
  )

  // ─ «Не было» в «Как обычно?»: строка на месте, дни — датами.
  await evening('/')
  await unfold('Как обычно?')
  await act(`document.querySelector('.usual__row .btn:not(.usual__yes)')?.click()`)
  await sleep(400)
  await typeIn('skip-reason', 'гости')
  await midnight()
  const usual = {
    ...(await shown('day')),
    reason: await valueIn('skip-reason'),
    row: await run(`document.querySelector('.usual__what')?.textContent ?? ''`),
  }
  await pressButton('Отмена')
  const usualLeft = await shown('day')
  check(
    'полночь при причине в «Как обычно?»: причина на месте, день назван датой; «Отмена» — новый день — Р-94',
    isHeld(usual, day) && usual.reason === 'гости' && /^\d+ .*, ужин/.test(usual.row) && isNow(usualLeft, next),
    JSON.stringify([usual, usualLeft]),
  )

  // ─ Название шаблона дня.
  await evening('/')
  await pressButton('Сохранить день как шаблон')
  await typeIn('template-name', 'Полночь прогона')
  await midnight()
  const template = [await shown('day'), await valueIn('template-name')]
  await pressButton('Сохранить')
  const templateLeft = await shown('day')
  const [made] = await lying('templates', (each) => each.name === 'Полночь прогона')
  check(
    'полночь при набранном названии шаблона дня: на месте; записан — из прежнего дня, экран на новом — Р-94',
    isHeld(template[0], day) && template[1] === 'Полночь прогона' && made?.items.length === 2 && isNow(templateLeft, next),
    `${JSON.stringify([...template, templateLeft])}; блюд в шаблоне ${made?.items.length}`,
  )

  // ─ Причина «Не было» у текущего приёма: ужин после полуночи остаётся ужином.
  await evening('/')
  await clickInMeal('Ужин', 'Не было')
  await sleep(400)
  await typeIn('skip-reason', 'не успел до полуночи')
  await midnight()
  const skipping = [await shown('day'), await valueIn('skip-reason')]
  await pressButton('Готово')
  const skipLeft = await shown('day')
  const [skip] = await lying('skips', (each) => each.reason === 'не успел до полуночи')
  check(
    'полночь при набранной причине «Не было»: на месте; записали — отметка у вчерашнего ужина, экран на новом — Р-94',
    isHeld(skipping[0], day) && skipping[1] === 'не успел до полуночи' && skip?.date === day && skip?.meal === 'dinner' && isNow(skipLeft, next),
    `${JSON.stringify([...skipping, skipLeft])}; отметка ${skip?.date} ${skip?.meal}`,
  )

  // ─ Новое блюдо в поиске приёма; нашлось хоть одно блюдо — это поиск, день он не держит (Р-95).
  const query = () => run(`document.querySelector('.meal__pick .search')?.value ?? null`)
  const search = async (text) => {
    await act(`set(document.querySelector('.meal__pick .search'), ${JSON.stringify(text)})`)
    await sleep(400)
  }
  await evening('/')
  await search('Кутья прогона')
  await midnight()
  const naming = [await shown('day'), await query()]
  await act(`document.querySelector('.meal__pick .pick__new')?.click()`)
  await sleep(1000)
  const namedLeft = await shown('day')
  const [dish] = await lying('dishes', (each) => each.name === 'Кутья прогона')
  const [firstEaten] = await lying('intake', (each) => each.dishId === dish?.id)
  check(
    'полночь при названии нового блюда: на месте; завели — запись во вчерашнем ужине, экран на новом — Р-94',
    isHeld(naming[0], day) && naming[1] === 'Кутья прогона' && firstEaten?.date === day && firstEaten?.meal === 'dinner' && isNow(namedLeft, next),
    `${JSON.stringify([...naming, namedLeft])}; запись ${firstEaten?.date} ${firstEaten?.meal}`,
  )

  await evening('/')
  await search('комп')
  const typed = [await query(), await run(`document.querySelectorAll('.meal__pick .pick__found .chip').length`)]
  await midnight()
  const searching = await shown('day')
  await evening('/')
  await search('комп')
  await act(`document.querySelector('.meal__pick .pick__found .chip')?.click()`)
  await sleep(1000)
  const leftover = await query()
  await midnight()
  const found = await shown('day')
  check(
    'полночь при поиске «комп»: нашёлся компот — новый день сразу, и когда ничего не нажато, и когда уже записали — Р-95',
    typed[0] === 'комп' && typed[1] > 0 && isNow(searching, next) && leftover === 'комп' && isNow(found, next),
    `«${typed[0]}», найдено ${typed[1]}; ${JSON.stringify(searching)}; после записи «${leftover}» ${JSON.stringify(found)}`,
  )

  // ─ «Неделя» в ночь на понедельник: ничего не набрано — новая сразу.
  const newNorm = async () => {
    await unfold('Нормы')
    await pressButton('Новая норма')
    await typeIn('norm-name', 'Полночь недели')
  }
  await evening('/week', toSunday)
  const weekBefore = await shown('week')
  await midnight(toSunday)
  const weekClean = await shown('week')
  check(
    'ночь на понедельник, ничего не набрано: «Неделя» сразу на новой — Р-94',
    isNow(weekBefore, week) && isNow(weekClean, nextWeek),
    JSON.stringify([weekBefore, weekClean]),
  )

  // ─ Новая норма: держит неделю; год с опечаткой не записан и неделю не отпускает.
  await evening('/week', toSunday)
  await newNorm()
  await act(`document.querySelector('[name="norm-category"]').click()`)
  await typeIn('norm-max', '3')
  await midnight(toSunday)
  const norming = [await shown('week'), await valueIn('norm-name')]
  const weekFit = await atWidths([320, 360], fitOf('.screen-head p, .screen-head .link-btn'))
  await typeIn('norm-since', '0202-02-02')
  await pressButton('Сохранить')
  const typo = {
    said: await run(`document.querySelector('.form .error')?.textContent ?? ''`),
    written: (await lying('norms', (each) => each.name === 'Полночь недели')).length,
    ...(await shown('week')),
  }
  await typeIn('norm-since', '')
  await pressButton('Сохранить')
  const normLeft = await shown('week')
  const saved = (await lying('norms', (each) => each.name === 'Полночь недели')).length
  check(
    'ночь на понедельник при новой норме: набранное и неделя на месте; записали — норма в базе, экран на новой неделе — Р-94',
    isHeld(norming[0], week) && norming[1] === 'Полночь недели' && saved === 1 && isNow(normLeft, nextWeek) &&
      weekFit.every(({ seen }) => seen?.count > 0 && seen.cut.length === 0 && seen.outside.length === 0 && seen.sideways === 0),
    `${JSON.stringify([...norming, normLeft])}; норм ${saved}; ${JSON.stringify(weekFit)}`,
  )
  check(
    '«С какого дня» 0202 года: форма говорит об опечатке, нормы в базе нет, форма открыта — Р-94',
    has(typo.said, 'похоже на опечатку') && typo.written === 0 && isHeld(typo, week),
    JSON.stringify(typo),
  )

  // ─ Правка нормы: «Отмена» отпускает неделю.
  await evening('/week', toSunday)
  await unfold('Нормы')
  await act(`document.querySelector('[aria-label="Поправить норму: Сладкое"]')?.click()`)
  await sleep(400)
  await typeIn('norm-max', '2')
  await midnight(toSunday)
  const editing = [await shown('week'), await valueIn('norm-max')]
  await pressButton('Отмена')
  const editLeft = await shown('week')
  check(
    'ночь на понедельник при правке нормы: число на месте; «Отмена» — новая неделя — Р-94',
    isHeld(editing[0], week) && editing[1] === '2' && isNow(editLeft, nextWeek),
    JSON.stringify([...editing, editLeft]),
  )
}

/**
 * Калорийность быстро (Р-79): норма на сегодня и два блюда без калорий —
 * «Воде» число вписано в блоке «Калории», «Чаю» — ответом ИИ на «Блюдах».
 */
async function fillScenario() {
  const waterRow = `[...document.querySelectorAll('.kcal__gap')].find((el) => el.querySelector('.kcal__dish').textContent.trim() === 'Вода прогона')`
  const unknown = () => run(`[...document.querySelectorAll('.kcal__dish')].map((el) => el.textContent.trim())`)
  const numberOf = () => run(`(document.querySelector('.kcal__basis')?.textContent ?? '').replace(/\\s/g, ' ').trim()`)

  await go('/settings')
  await unfold('Норма калорий')
  await act(`byText('button', 'Поставить норму калорий')?.click()`)
  await sleep(300)
  await act(`set(document.querySelector('[name="kcal-min"]'), '9000')`)
  await sleep(200)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(800)
  await go('/')
  const meal = await run(`[...document.querySelectorAll('.meal')].find((el) => el.querySelector('.meal__pick'))?.querySelector('.fold__btn').textContent.trim() ?? ''`)
  await openMeal(meal || 'Обед')
  for (const name of ['Вода прогона', 'Чай прогона']) {
    await act(`set(document.querySelector('.meal__pick .search'), ${JSON.stringify(name)})`)
    await sleep(500)
    await act(`document.querySelector('.meal__pick .pick__new')?.click()`)
    await sleep(800)
  }

  // ─ На месте: кривое — отказ, ноль — годится; строка ушла, основание выросло.
  const listed = await unknown()
  const basisBefore = await numberOf()
  const gapFit = await atWidths([320, 360], fitOf('.kcal, .kcal a, .kcal button, .kcal input, .kcal .field > span'))
  await act(`set(${waterRow}.querySelector('input'), 'мало')`)
  await sleep(200)
  await act(`${waterRow}.querySelector('button').click()`)
  await sleep(400)
  const refused = await run(`${waterRow}?.querySelector('.error')?.textContent.trim() ?? ''`)
  await act(`set(${waterRow}.querySelector('input'), '0')`)
  await sleep(200)
  await act(`${waterRow}.querySelector('button').click()`)
  await sleep(800)
  const left = await unknown()
  const basisAfter = await numberOf()
  const basisCount = (text) => Number(/^по (\d+) из/.exec(text)?.[1] ?? 'нет')
  check(
    'блок «Калории»: у блюд без калорий поле, кривое — отказ, ноль сохранился — строка ушла, запись вошла в сумму — Р-79',
    listed?.includes('Вода прогона') &&
      listed.includes('Чай прогона') &&
      refused === 'Калорийность — число не меньше нуля' &&
      left?.includes('Чай прогона') &&
      !left.includes('Вода прогона') &&
      basisCount(basisAfter) === basisCount(basisBefore) + 1,
    `${JSON.stringify(listed)} → ${JSON.stringify(left)}; «${refused}»; «${basisBefore}» → «${basisAfter}»`,
  )
  check(
    'поля калорийности на 320 и 360: всё на месте, касания от 44, вбок не листается — Р-79',
    gapFit.every(({ seen }) => fits(seen)),
    JSON.stringify(gapFit),
  )

  // ─ Одним ответом: запрос — в буфер, ответ — в поле, сводка, запись.
  await go('/dishes')
  const heading = await run(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Заполнить с ИИ')
    ?.parentElement.querySelector('.fold__summary')?.textContent.trim() ?? ''`)
  await unfold('Заполнить с ИИ')
  await act(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.smokeCopied = text } }, configurable: true })`)
  await act(`byText('button', 'Скопировать для ИИ')?.click()`)
  await sleep(300)
  const request = (await run(`window.smokeCopied ?? ''`)) ?? ''
  const answer = JSON.stringify({
    format: 'trapeza-import',
    version: 1,
    dishes: [
      { name: 'Чай прогона', kcalPortion: 2 },
      // Заполненное не меняется, переименованное не заводится, кривое названо.
      { name: 'Вода прогона', kcalPortion: 500 },
      { name: 'Чай прогона с лимоном', kcalPortion: 5 },
      { name: 'БОРЩ', kcal100: 'много' },
    ],
  })
  await act(`set(document.querySelector('[name="fill-answer"]'), ${JSON.stringify(`Готово:\n\`\`\`json\n${answer}\n\`\`\``)})`)
  await sleep(200)
  await act(`byText('button', 'Разобрать')?.click()`)
  await sleep(700)
  const plan = await screen()
  const blockFit = await atWidths([320, 360], fitOf('.import, .import button, .import textarea, .import p'))
  await act(`startsWith('button', 'Загрузить')?.click()`)
  await sleep(1000)
  const done = await screen()
  await go('/')
  const rest = await unknown()
  check(
    '«Заполнить с ИИ»: в заголовке — чего не хватает, запрос с названиями блюд — в буфер — Р-79',
    /^· калорий — у \d+ блюд/.test(heading) && request.includes('"dishes" —') && request.includes('- "Чай прогона" — "portionGrams" и "kcal100"') && !request.includes('"Вода прогона"'),
    `«${heading}»; запрос ${request.length} знаков`,
  )
  check(
    'ответ ИИ: сводка «Изменится: 1 блюдо», незнакомое и кривое названы; загружен — «Чай» перестал быть «не известны» — Р-79',
    has(plan, 'Изменится: 1 блюдо') &&
      !has(plan, 'Добавится') &&
      has(plan, 'Чай прогона с лимоном: такого блюда в справочнике нет') &&
      has(plan, 'БОРЩ: ккал на 100 г «много» — не число') &&
      has(done, 'Дописано: 1 блюдо') &&
      !rest?.includes('Чай прогона'),
    `${line(plan, 'Изменится')}; ${line(done, 'Дописано')}; осталось ${JSON.stringify(rest)}`,
  )
  check(
    'блок «Заполнить с ИИ» со сводкой на 320 и 360: всё на месте, касания от 44, вбок не листается — Р-79',
    blockFit.every(({ seen }) => fits(seen)),
    JSON.stringify(blockFit),
  )

  await act(`byText('button', 'Поменять норму калорий')?.click()`)
  await sleep(300)
  await act(`byText('button', 'Снять норму')?.click()`)
  await sleep(800)
  await fillRecipeScenario()
}

/**
 * Рецепты тем же блоком (Р-90): «Чаю прогона» дописан состав — и только тогда
 * он просит рецепт; дописанный виден тапом на «Что приготовить», второй ответ
 * его не меняет.
 */
async function fillRecipeScenario() {
  const tea = 'Чай прогона'
  /** Ответ ИИ — в поле и «Разобрать»; текст сводки. */
  const parse = async (dishes) => {
    await act(`set(document.querySelector('[name="fill-answer"]'), ${JSON.stringify(JSON.stringify({ format: 'trapeza-import', version: 1, dishes }))})`)
    await sleep(200)
    await act(`byText('button', 'Разобрать')?.click()`)
    await sleep(700)
    return run(`document.querySelector('.import__plan')?.innerText ?? ''`)
  }
  const load = async () => {
    await act(`startsWith('button', 'Загрузить')?.click()`)
    await sleep(1000)
  }
  /** Строка «Чая» в запросе, когда выбран один «Рецепт». */
  const asked = async () => {
    await act(`
      for (const chip of document.querySelectorAll('.fill-parts .chip--on')) if (chip.textContent.trim() !== 'Рецепт') chip.click()
    `)
    await sleep(300)
    if (!(await fillBlock())?.on.includes('Рецепт')) await act(`byText('.fill-parts .chip', 'Рецепт')?.click()`)
    await sleep(300)
    await act(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.smokeCopied = text } }, configurable: true }); window.smokeCopied = ''`)
    await act(`byText('button', 'Скопировать для ИИ')?.click()`)
    await sleep(300)
    const text = String(await run(`window.smokeCopied ?? ''`))
    return text.split('\n').find((each) => each.startsWith(`- "${tea}"`)) ?? ''
  }

  await go('/dishes')
  await unfold('Заполнить с ИИ')
  const noProducts = await asked()
  await parse([{ name: tea, ingredients: [{ product: 'Чай', amount: 2, unit: 'г' }, { product: 'Сахар', amount: 5, unit: 'г' }] }])
  await load()
  const withProducts = await asked()
  const plan = await parse([
    { name: tea, recipe: 'Порций: 1\n\nКак готовить\n1. Залить кипятком.' },
    { name: 'Чай прогона с мёдом', recipe: 'Чужой' },
  ])
  await load()
  const again = await parse([{ name: tea, recipe: 'Другой рецепт' }])

  await go('/shopping?v=cook')
  await waitFor(`document.querySelector('.cook .search') !== null`, '«Что приготовить» после ответа с рецептом')
  await act(`set(document.querySelector('.cook .search'), ${JSON.stringify(tea)})`)
  await sleep(400)
  await act(`document.querySelector('.cook__open')?.click()`)
  await sleep(300)
  const recipe = await run(`document.querySelector('.cook__recipe')?.textContent ?? ''`)
  check(
    '«Рецепт»: без состава не просится, с составом — просится по нему; дописан и виден тапом на «Что приготовить», второй ответ его не меняет — Р-90',
    noProducts === '' &&
      withProducts.startsWith(`- "${tea}" — "recipe"; известно: `) &&
      withProducts.endsWith('состав на одну порцию: Чай — 2 г; Сахар — 5 г') &&
      has(plan, 'Изменится: 1 блюдо') &&
      has(plan, 'Чай прогона с мёдом: такого блюда в справочнике нет') &&
      has(again, 'Добавлять нечего') &&
      recipe === 'Порций: 1\n\nКак готовить\n1. Залить кипятком.',
    `«${noProducts}» → «${withProducts}»; ${line(plan, 'Изменится')}; ${line(again, 'нечего')}; ${JSON.stringify(recipe)}`,
  )
}

/**
 * Норма калорий на день (Р-78): поставить в «Настройках», записать блюдо —
 * остаток меняется, перезагрузить — на месте; вчера нормы нет; снять в блоке.
 */
async function kcalScenario() {
  const summaryOf = (title) =>
    run(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === ${JSON.stringify(title)})
      ?.parentElement.querySelector('.fold__summary')?.textContent.replace(/\\s/g, ' ').trim() ?? ''`)
  const stateOf = () => run(`document.querySelector('.kcal__state')?.textContent.replace(/\\s/g, ' ').trim() ?? ''`)
  const numberIn = (text, pattern) => Number((pattern.exec(text)?.[1] ?? 'нет').replace(/ /g, ''))

  await go('/')
  const offered = await run(`[...document.querySelectorAll('.day-sum button')].map((el) => el.textContent.trim())`)
  const before = await run(`document.querySelector('.kcal') !== null`)
  await go('/settings')
  const unset = await summaryOf('Норма калорий')
  await unfold('Норма калорий')
  await act(`byText('button', 'Поставить норму калорий')?.click()`)
  await sleep(300)
  const empty = await run(`['kcal-min', 'kcal-max'].map((name) => {
    const field = document.querySelector('[name="' + name + '"]')
    return field ? field.value + (field.placeholder ?? '') : 'нет поля'
  }).join('|')`)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(300)
  const refused = has(await screen(), 'Впишите хотя бы одно число')
  await act(`set(document.querySelector('[name="kcal-min"]'), '9 000')`)
  await sleep(200)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(800)
  const set = await summaryOf('Норма калорий')
  check(
    'норма калорий: до неё блока нет, в «Итоге дня» — «Поставить»; в «Настройках» поля пустые, без чисел — отказ, своё число сохранилось — Р-78',
    before === false &&
      (offered?.length === 0 || offered?.includes('Поставить норму калорий')) &&
      unset === '· не поставлена' &&
      empty === '|' &&
      refused &&
      set === '· не меньше 9 000 ккал',
    `${JSON.stringify(offered)}; «${unset}» → «${set}»; поля «${empty}»; отказ ${refused}`,
  )

  await go('/')
  const meal = await run(`[...document.querySelectorAll('.meal')].find((el) => el.querySelector('.meal__pick'))?.querySelector('.fold__btn').textContent.trim() ?? ''`)
  await openMeal(meal || 'Обед')
  await tapChip('Компот')
  await sleep(800)
  const first = await stateOf()
  const left = numberIn(first, /^ещё ([\d ]+)$/)
  await tapChip('Компот')
  await sleep(800)
  const note = (await status()).replace(/\s/g, ' ')
  const after = numberIn(await stateOf(), /^ещё ([\d ]+)$/)
  const number = await summaryOf('Калории')
  await reload()
  const kept = await summaryOf('Калории')
  check(
    'норма на «Сегодня»: записал блюдо — остаток меньше на его калории, строка после тапа называет число дня, после перезагрузки то же — Р-78',
    left - after === 80 &&
      /^· [\d ]+ из 9 000 ккал$/.test(number) &&
      has(note, number.replace('· ', '')) &&
      kept === number,
    `ещё ${left} → ещё ${after}; «${number}»; «${note}»; после перезагрузки «${kept}»`,
  )

  await go(`/?day=${await daysAgo(1)}`)
  check('вчерашний день — без нормы: она действует с сегодняшнего — Р-78', (await run(`document.querySelector('.kcal') === null`)) === true)

  // ─ «Неделя» (Р-83): норма — с сегодня, 9 000 не набрано — ясных дней нет; число дня — то же.
  await go('/week')
  await unfold('Нормы')
  await unfold('Калории')
  const weekRow = await run(`document.querySelector('.norm--kcal')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  const weekDays = await run(`[...document.querySelectorAll('.week-kcal a')].map((el) => [el.textContent.replace(/\\s/g, ' ').trim(), el.getAttribute('href')])`)
  const todayRow = weekDays?.at(-1) ?? ['', '']
  const weekFit = await atWidths([320, 360], fitOf('.norm--kcal, .norm--kcal button, .norm--kcal p, .week-kcal, .week-kcal a'))
  await act(`document.querySelector('.norm--kcal button')?.click()`)
  await sleep(300)
  const weekForm = await run(`document.querySelector('[name="kcal-min"]')?.value ?? ''`)
  check(
    '«Неделя»: «Калории» первой в «Нормах» с правилом, тап — форма; дни строками до сегодня, число — как на «Сегодня», тап ведёт в день — Р-83',
    weekRow === 'Калории: ясных дней нет · 1 не ясен не меньше 9 000 ккал в день' &&
      new RegExp(`^(пн|вт|ср|чт|пт|сб|вс) ${/^· ([\d ]+) из/.exec(number)?.[1]} ккал — ещё `).test(todayRow[0]) &&
      todayRow[1] === `#/?day=${await daysAgo(0)}` &&
      weekForm === '9000',
    `«${weekRow}»; ${JSON.stringify(weekDays)}; в поле «${weekForm}»`,
  )
  check(
    '«Неделя» с нормой калорий на 320 и 360: всё на месте, касания от 44, вбок не листается — Р-83',
    weekFit.every(({ seen }) => fits(seen)),
    JSON.stringify(weekFit),
  )

  await go('/')
  await act(`byText('button', 'Поменять норму калорий')?.click()`)
  await sleep(400)
  const prefilled = await run(`document.querySelector('[name="kcal-min"]')?.value ?? ''`)
  const formFit = await atWidths([320, 360], fitOf('.kcal, .kcal > *, .kcal button, .kcal input'))
  await act(`byText('button', 'Отмена')?.click()`)
  await sleep(300)
  const blockFit = await atWidths([320, 360], fitOf('.kcal, .kcal > *, .kcal a, .kcal button'))
  check(
    'блок «Калории» и его форма на 320 и 360: всё на месте, касания от 44, вбок не листается — Р-78',
    prefilled === '9000' && [...formFit, ...blockFit].every(({ seen }) => fits(seen)),
    `в поле «${prefilled}»; ${JSON.stringify([...formFit, ...blockFit])}`,
  )

  await act(`byText('button', 'Поменять норму калорий')?.click()`)
  await sleep(300)
  await act(`byText('button', 'Снять норму')?.click()`)
  await sleep(800)
  check(
    '«Снять норму» — блока на «Сегодня» больше нет — Р-78',
    (await run(`document.querySelector('.kcal') === null`)) === true,
    await summaryOf('Калории'),
  )
  await go('/week')
  await unfoldAll()
  check(
    'нормы ни в одном дне недели не было — о ней на «Неделе» ни строки — Р-83',
    (await run(`document.querySelector('.norm--kcal, .week-kcal') === null`)) === true &&
      has(await screen(), 'Калории справочные'),
    line(await screen(), 'ккал в день'),
  )
}

/** День `ago` дней назад по часам страницы — как `today()` в приложении. */
const daysAgo = (ago) =>
  run(`(() => {
    const d = new Date(); d.setDate(d.getDate() - ${ago})
    const pad = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  })()`)

/** Заголовки разделов на экране. */
const foldTitles = () => run(`[...document.querySelectorAll('.fold__btn')].map((el) => el.textContent.trim())`)

/** Базы IndexedDB страницы, через запятую. */
const databases = () => run(`indexedDB.databases().then((list) => list.map((each) => each.name).sort().join(', '))`)

/**
 * Демо-данные (Я-44, Я-45 «FamilyCore»). Последним: база с записями и токеном
 * «семья» — предложения нет, вход из «Настроек». Синхронизация включена:
 * в демо она молчит потому, что её нет, а не потому, что выключена.
 */
async function demoScenario() {
  await go('/')
  await settle()
  check('база с записями и токеном — предложения демо нет', !has(await screen(), 'Посмотреть на демо-данных'))

  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.github.com/*' }] })
  const before = github.requests
  await go('/settings')
  await unfold('Синхронизация')
  await act(`document.querySelector('.check input')?.click()`)
  await sleep(500)
  await act(`byText('button', 'Синхронизировать')?.click()`)
  await sleep(2500)
  const synced = github.requests

  // ─ Вход: перезагрузка, полоса, данные от сегодняшнего дня.
  await unfold('Демо-данные')
  await markOld()
  await act(`window.confirm = (text) => { localStorage.setItem('smokeEnterAsked', text); return true }; byText('button', 'Открыть демо')?.click()`)
  await loaded(`document.querySelector('.demo-bar') !== null`, 'полоса демо после перезагрузки')
  check('«Открыть демо» в настройках спрашивает — Я-46 «FamilyCore»', String(await run(`localStorage.getItem('smokeEnterAsked')`)).includes('сотрётся при выходе'))
  await go('/')
  await waitFor(TODAY_READY, 'приёмы на «Сегодня» в демо')
  const today = await screen()
  // Сосед в общей базе есть (`neighbourCalls`), а в демо его не видно (Р-87).
  const monthAgo = await run(`(() => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() - 1, now.getDate()).getDate() === now.getDate() })()`)
  if (monthAgo) await waitFor(`document.querySelector('.then__row') !== null`, '«В этот день» в демо')
  await settle()
  const blocks = await around()
  check(
    'демо: «Рядом» нет, «В этот день» — кофейня месяц назад, а числа в том месяце нет — и блока нет — Р-87',
    blocks?.nearby.length === 0 &&
      JSON.stringify(blocks.rows) === JSON.stringify(monthAgo ? [['Кофейня у парка', 'Кофе с молоком ★5']] : []),
    JSON.stringify(blocks),
  )
  const todayBreakfast = await mealSummary('Завтрак')
  // Норма калорий (Р-78): вчера был чай без калорий — «не ясно», неделю назад известно всё.
  const kcalState = () => run(`document.querySelector('.kcal__state')?.textContent.replace(/\\s/g, ' ').trim() ?? ''`)
  const kcalSeen = [await kcalState()]
  await go(`/?day=${await daysAgo(7)}`)
  kcalSeen.push(await kcalState())
  const yesterday = await daysAgo(1)
  await go(`/?day=${yesterday}`)
  kcalSeen.push(await kcalState())
  check(
    'демо: норма калорий — сегодня «ещё …», среди прошлых дней «✓» и «не ясно» — Р-78',
    kcalSeen[0].startsWith('ещё ') && kcalSeen[1] === '✓' && kcalSeen[2] === 'не ясно: у 1 записи калории не известны',
    JSON.stringify(kcalSeen),
  )
  const yesterdayMeals = [await mealSummary('Завтрак'), await mealSummary('Обед'), await mealSummary('Ужин')]
  check(
    'демо: полоса «Демо: данные выдуманные · Выйти», на «Сегодня» — завтрак, вчера — все приёмы',
    has(today, 'Демо: данные выдуманные') &&
      has(today, 'Выйти') &&
      // До конца завтрака по часам приёма к итогу дописано «· сейчас» — проверка
      // не зависит от времени суток прогона.
      todayBreakfast.startsWith('· 2 блюда') &&
      yesterdayMeals.join(' / ') === '· 2 блюда / · 4 блюда / · 2 блюда',
    `сегодня ${todayBreakfast}; вчера ${yesterdayMeals.join(' / ')}`,
  )

  await go(`/week?w=${await daysAgo(7)}`)
  const sweet = await run(`document.querySelector('[aria-label="Поправить норму: Сладкое"]')?.textContent.trim() ?? ''`)
  const week = await screen()
  check(
    'демо: в прошлой неделе нормы, «Сладкое» не уложилось',
    /^Сладкое: \d+ дн\S* при пределе 2$/.test(sweet) && has(week, 'Каши:') && has(week, 'Рыба:') && has(week, 'Демо: данные выдуманные'),
    sweet,
  )
  await unfold('По дням недели')
  const demoWeekdays = await run(`[...document.querySelectorAll('.week-weekdays li')].map((el) => el.textContent.replace(/\\u00A0/g, ' '))`)
  check('демо: «По дням недели» — семь строк с основанием — Р-63', demoWeekdays?.length === 7 && demoWeekdays.every((each) => /\d+ (?:(?:пн|вт|ср|чт|пт|сб|вс) )?из \d+/.test(each)), JSON.stringify(demoWeekdays))

  await go('/dishes')
  const dishes = await screen()
  check(
    'демо: в «Блюдах» категории и блюда',
    ['Каши', 'Супы', 'Сладости', 'Напитки'].every((name) => has(dishes, name)) && has(dishes, 'Демо: данные выдуманные'),
    line(dishes, 'Каши'),
  )
  await unfold('Заполнить с ИИ')
  check(
    'демо: в «Заполнить с ИИ» поля для ответа нет — «В демо импорта нет» — Р-79',
    has(await screen(), 'В демо импорта нет') && (await run(`document.querySelector('[name="fill-answer"]') === null`)) === true,
    line(await screen(), 'В демо импорта нет'),
  )

  await go('/dishes?v=cafe')
  await unfoldAll()
  const demoCafe = await run(`({
    places: [...document.querySelectorAll('.cafe .fold__btn')].map((el) => el.textContent.trim()),
    verdicts: [...new Set([...document.querySelectorAll('.cafe__verdict')].map((el) => el.textContent.trim()))].sort(),
    unrated: [...document.querySelectorAll('.cafe__basis')].some((el) => el.textContent.startsWith('без оценки')),
  })`)
  check(
    'демо: на «Кафе» два места, видны «брать», «не брать» и блюдо без оценки — Р-70',
    demoCafe?.places.length === 2 &&
      JSON.stringify(demoCafe.verdicts) === JSON.stringify(['брать', 'не брать']) &&
      demoCafe.unrated === true,
    JSON.stringify(demoCafe),
  )

  await shoppingScenario()
  await cookScenario()
  await pickedScenario()
  await askScenario()

  await go('/settings')
  await unfold('Демо-данные')
  const titles = (await foldTitles()) ?? []
  const settings = await screen()
  check(
    'демо: в «Настройках» нет «Синхронизации» и «Рядом», в «Демо-данных» — «Выйти из демо»',
    !titles.includes('Синхронизация') && !titles.includes('Рядом') && titles.includes('Демо-данные') && has(settings, 'Выйти из демо'),
    titles.join(', '),
  )
  check('демо живёт в своей базе trapeza-demo', (await databases())?.includes('trapeza-demo'), await databases())

  // Автопроход ждёт тишины пять секунд — даём ему повод и время.
  await sleep(6000)
  check(
    'в демо ни одного запроса к GitHub, хотя до входа синхронизация ходила',
    synced > before && github.requests === synced,
    `до входа ${synced - before}, в демо ${github.requests - synced}`,
  )

  // ─ Выход: «Отмена» оставляет демо, «ОК» стирает его.
  await act(`window.confirm = () => false; document.querySelector('.demo-bar__leave')?.click()`)
  await sleep(700)
  check('«Выйти» → «Отмена» — остаюсь в демо', (await run(`document.querySelector('.demo-bar') !== null`)) === true)

  await markOld()
  await act(`window.confirm = () => true; document.querySelector('.demo-bar__leave')?.click()`)
  await loaded(`document.querySelector('.demo-bar') === null`, 'страница без полосы демо после выхода')
  await go('/settings')
  await unfold('О приложении')
  const after = await screen()
  const left = await databases()
  check(
    '«Выйти» → «ОК» — демо стёрто, полосы нет, свои записи на месте, синхронизация вернулась',
    !has(after, 'Демо: данные выдуманные') &&
      !left?.includes('trapeza-demo') &&
      /(?:^|\n)Записи еды\s*[1-9]/.test(after.replace(/ /g, ' ')) &&
      ((await foldTitles()) ?? []).includes('Синхронизация'),
    `базы: ${left}; ${line(after, 'Записи еды')}`,
  )

  await unfold('Синхронизация')
  await act(`document.querySelector('.check input')?.click()`)
  await sleep(500)
  await send('Fetch.disable')
  await inBase('nearby', 'apps', `store.delete('${NEIGHBOUR}')`)
}

/**
 * «Не было» на экране дня и основные приёмы (Р-59). После «Как обычно?»:
 * отметка — на 10 марта, где других записей нет; вчерашний завтрак
 * убирается, чтобы снятый в настройках приём было о чём не спрашивать.
 */
async function skipScenario() {
  // ─ Задним числом, у пустого завтрака: причина, строка «Недели».
  await go('/?day=2026-03-10')
  await clickInMeal('Завтрак', 'Не было')
  await sleep(400)
  await act(`
    set(document.querySelector('[name="skip-reason"]'), 'не успел')
    byText('button', 'Готово')?.click()
  `)
  await sleep(800)
  const marked = await mealSummary('Завтрак')
  const markedButtons = await buttonsInMeal('Завтрак')
  await go('/week?w=2026-03-10')
  const week = (await screen()).replace(/ /g, ' ')
  check(
    '«Не было» у пустого завтрака прошлого дня, с причиной; «Неделя»: «Приёмов не было: 1» и под ней «вт, завтрак — не успел» — Р-59',
    marked === '· не было — не успел' &&
      markedButtons?.includes('Снять «Не было»') &&
      /(?:^|\n)Приёмов не было: 1\n+вт, завтрак — не успел(?:\n|$)/.test(week),
    `${marked}; ${JSON.stringify(markedButtons)}; ${line(week, 'Приёмов не было')} / ${line(week, 'вт, завтрак')}`,
  )

  // ─ Еда в приёме с отметкой снимает её сама: значит, всё-таки ел.
  await go('/?day=2026-03-10')
  await openMeal('Завтрак')
  await tapChip('Щи')
  await sleep(1500)
  const eaten = await mealSummary('Завтрак')
  await go('/week?w=2026-03-10')
  const lifted = await screen()
  check(
    'записанная в приём еда снимает «Не было» сама — Р-59',
    eaten === '· 1 блюдо' && !has(lifted, 'Приёмов не было'),
    `${eaten}; ${line(lifted, 'Приёмов не было') || 'строки «Приёмов не было» нет'}`,
  )

  // ─ Основные приёмы: вчерашний завтрак убран — «Как обычно?» о нём
  // спрашивает; снятый в настройках — молчит, и напоминание тоже.
  const yesterday = await run(`(() => {
    const d = new Date(); d.setDate(d.getDate() - 1)
    const pad = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  })()`)
  await go(`/?day=${yesterday}`)
  for (const name of ['Щи', 'Компот']) {
    await act(`document.querySelector('[aria-label="Поправить: ${name}"]')?.click()`)
    await sleep(400)
    await act(`byText('button', 'Удалить')?.click()`)
    await sleep(800)
  }
  const breakfastAsked = `[...document.querySelectorAll('.usual__what')].some((el) => el.textContent.trim() === 'Вчера, завтрак — не записан')`
  await go('/')
  const askedBefore = await run(breakfastAsked)

  await go('/settings')
  await unfold('Основные приёмы')
  await act(`document.querySelector('[name="main-meal"][value="breakfast"]')?.click()`)
  await sleep(800)
  const mainsSummary = await run(`[...document.querySelectorAll('.fold__btn')]
    .find((el) => el.textContent.trim() === 'Основные приёмы')
    ?.parentElement.querySelector('.fold__summary')?.textContent.trim() ?? ''`)
  await unfold('Напоминания')
  await act(`byText('button', 'Проверить сейчас')?.click()`)
  await sleep(1500)
  const remind = await screen()
  await go('/')
  await settle()
  const askedAfter = await run(breakfastAsked)
  check(
    'снят «Завтрак» в «Основных приёмах» — «Как обычно?» и напоминание о нём молчат — Р-59',
    askedBefore === true &&
      mainsSummary.includes('обед, ужин') &&
      !mainsSummary.includes('завтрак') &&
      line(remind, 'Напоминать не о чем').trim().startsWith('Напоминать не о чем') &&
      askedAfter === false,
    `спрошен до ${askedBefore}; итог «${mainsSummary}»; ${line(remind, 'Напоминать') || line(remind, 'Уведомление')}; спрошен после ${askedAfter}`,
  )

  // Записать в снятый приём можно как раньше; «Не было» у него нет.
  await go(`/?day=${yesterday}`)
  const noSkip = !(await buttonsInMeal('Завтрак'))?.includes('Не было')
  await openMeal('Завтрак')
  await tapChip('Компот')
  await sleep(800)
  const written = await mealSummary('Завтрак')
  check(
    'в снятый завтрак еда записывается как раньше, кнопки «Не было» у него нет — Р-59',
    noSkip && written === '· 1 блюдо',
    `«Не было» ${noSkip ? 'нет' : 'есть'}; ${written}`,
  )
}

/**
 * «Очистить» у приёма: спрашивает, «Отмена» оставляет записи, «ОК» убирает
 * записи только этого приёма. На 12 марта, где других записей нет: что
 * записано здесь, здесь же и стирается — счётчики прочих проверок не сдвигаются.
 */
async function clearScenario() {
  await go('/?day=2026-03-12')
  await openMeal('Завтрак')
  await tapChip('Щи')
  await sleep(500)
  await tapChip('Компот')
  await sleep(500)
  await openMeal('Обед')
  await tapChip('Борщ')
  await sleep(800)
  const written = [await mealSummary('Завтрак'), await mealSummary('Обед')]

  // ─ «Отмена»: вопрос задан, записи на месте.
  await act(`window.confirm = (text) => { localStorage.setItem('smokeClearAsked', text); return false }`)
  await clickInMeal('Завтрак', 'Очистить')
  await sleep(800)
  const asked = String(await run(`localStorage.getItem('smokeClearAsked')`))
  const kept = await mealSummary('Завтрак')
  check(
    '«Очистить» у приёма спрашивает; «Отмена» — записи на месте',
    written.join(' / ') === '· 2 блюда / · 1 блюдо' && asked.startsWith('Очистить завтрак за ') && asked.includes('2 блюда') && kept === '· 2 блюда',
    `записано ${written.join(' / ')}; вопрос «${asked}»; после «Отмены» ${kept}`,
  )

  // ─ «ОК»: завтрак пуст, обед того же дня не тронут.
  await act(`window.confirm = () => true`)
  await clickInMeal('Завтрак', 'Очистить')
  await sleep(1200)
  const note = await status()
  const cleared = await mealSummary('Завтрак')
  const lunch = await mealSummary('Обед')
  const clearButton = (await buttonsInMeal('Завтрак'))?.includes('Очистить')
  check(
    '«Очистить» → «ОК» — записи приёма удалены, соседний приём на месте',
    cleared === '· не записан' && !clearButton && lunch === '· 1 блюдо' && has(note, 'очищен: 2 блюда'),
    `${cleared}; обед ${lunch}; «${note}»`,
  )

  // ─ «Недавно удалённое»: очищенный завтрак — одной строкой, свежим сверху, и возвращается на свой день.
  await go('/settings')
  await unfold('Недавно удалённое')
  await sleep(500)
  const deletedRow = await run(`document.querySelector('.deleted__row')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  await act(`byText('.deleted__row:first-child button', 'Вернуть все 2')?.click()`)
  await sleep(1200)
  const backNote = await status()
  await go('/?day=2026-03-12')
  const back = await mealSummary('Завтрак')
  check(
    '«Недавно удалённое» — очищенный приём одной строкой, «Вернуть все» ставит его на свой день — Я-54 «FamilyCore»',
    /^Завтрак, 12\.03\.2026: (Щи|Компот) /.test(deletedRow) && has(backNote, 'Вернулось: Завтрак, 12.03.2026') && back === '· 2 блюда',
    `«${deletedRow}»; «${backNote}»; ${back}`,
  )
  await act(`window.confirm = () => true`)
  await clickInMeal('Завтрак', 'Очистить')
  await sleep(1200)

  // Обед — тем же путём: день снова пуст.
  await clickInMeal('Обед', 'Очистить')
  await sleep(1200)
  await run(`localStorage.removeItem('smokeClearAsked')`)
}

/**
 * Быстрые тапы и «Удалить» в правке записи (Р-11, Р-75). На 14 марта, где
 * других записей нет: что записано здесь, здесь же и стирается.
 */
async function tapsScenario() {
  const records = () => run(`[...document.querySelectorAll('.meal__records .tblock__main')].map((el) => el.textContent.trim())`)
  await go('/?day=2026-03-14')
  await openMeal('Обед')
  await act(`document.querySelectorAll('.meal__pick .fold__btn[aria-expanded="false"]').forEach((el) => el.click())`)
  await sleep(400)

  // ─ Без паузы: второй тап раньше, чем экран перечитает базу.
  await act(`
    const chip = (name) => [...document.querySelectorAll('.meal__pick .chip')].find((el) => el.textContent.trim() === name)
    chip('Компот')?.click()
    chip('Компот')?.click()
    chip('Щи')?.click()
    chip('Борщ')?.click()
  `)
  await sleep(1200)
  const tapped = await records()
  check(
    'быстрые тапы: два по одному блюду — одна запись «2 порции», по разным — разные записи — Р-11',
    JSON.stringify(tapped) === JSON.stringify(['Компот · 2 порции', 'Щи', 'Борщ']),
    JSON.stringify(tapped),
  )

  // ─ «Удалить» — своей строкой, в рамке формы, под палец.
  await editRecord('Компот')
  const removeFit = await atWidths([320, 360], `(() => {
    const box = (el) => el.getBoundingClientRect()
    const form = document.querySelector('.meal__records .form')
    const remove = form?.querySelector('.btn--danger')
    const actions = form?.querySelector('.form__actions')
    if (!remove || !actions) return null
    return {
      fit: ${fitOf('.meal__records .form .btn')},
      inside: [...form.querySelectorAll('.btn')].every((el) => box(el).left >= box(form).left && box(el).right <= box(form).right),
      below: box(remove).top >= box(actions).bottom,
    }
  })()`)
  check(
    '«Удалить» в правке записи на 320 и 360: под «Отмена» и «Сохранить», в рамке формы, касания от 44 — Р-75',
    removeFit.every(({ seen }) => seen !== null && fits(seen.fit) && seen.fit.count === 3 && seen.inside && seen.below),
    JSON.stringify(removeFit),
  )

  // ─ У записи есть оценка и заметка — вопрос; «Отмена» её оставляет.
  await act(`set(document.querySelector('[name="intake-note"]'), 'без сахара')`)
  await rateAndSave(4)
  const removeRecord = async (name, answer) => {
    await act(`localStorage.removeItem('smokeRemoveAsked'); window.confirm = (text) => { localStorage.setItem('smokeRemoveAsked', text); return ${answer} }`)
    await editRecord(name)
    await act(`byText('button', 'Удалить')?.click()`)
    await sleep(800)
    return run(`localStorage.getItem('smokeRemoveAsked')`)
  }
  const asked = await removeRecord('Компот', false)
  await act(`byText('button', 'Отмена')?.click()`)
  await sleep(400)
  const kept = await records()
  await removeRecord('Компот', true)
  const removed = await records()
  check(
    '«Удалить» запись с оценкой и заметкой спрашивает и называет их; «Отмена» — на месте, «ОК» — удалена — Р-75',
    asked === 'Удалить «Компот»? Пропадут оценка и заметка.' &&
      kept?.[0] === 'Компот · 2 порции · ★4 без сахара' &&
      JSON.stringify(removed) === JSON.stringify(['Щи', 'Борщ']),
    `«${asked}»; ${JSON.stringify(kept)} → ${JSON.stringify(removed)}`,
  )

  // ─ Терять нечего — без вопроса. День снова пуст.
  const silent = [await removeRecord('Щи', false), await removeRecord('Борщ', false)]
  const left = await records()
  check(
    '«Удалить» запись без оценки, места и заметки — без вопроса — Р-75',
    silent.every((each) => each === null) && left?.length === 0,
    `вопросы ${JSON.stringify(silent)}; осталось ${JSON.stringify(left)}`,
  )
}

/** Строка списка на «Блюдах» — блюда или категории — по названию до « · ». */
const rowOf = (name) =>
  `[...document.querySelectorAll('li.cat')].find((li) => li.querySelector('.cat__name')?.textContent.trim().startsWith(${JSON.stringify(`${name} ·`)}))`

/** Выбирает в списке строки вариант по его тексту — как человек, не зная id. */
const pickOption = (select, label) => `
  const select = ${select}
  select.value = [...select.options].find((el) => el.textContent.trim() === ${JSON.stringify(label)})?.value ?? ''
  select.dispatchEvent(new Event('change', { bubbles: true }))
`

/** Кнопки блюд в выборе приёма. */
const inMealPick = (meal) => `[...document.querySelectorAll('.meal')]
  .find((el) => el.querySelector('.fold__btn')?.textContent.trim() === ${JSON.stringify(meal)})
  ?.querySelectorAll('.meal__pick .chip') ?? []`

/** Блюда в выборе обеда на открытом дне — со всех категорий, развёрнутых. */
async function lunchChips() {
  await openMeal('Обед')
  await act(`document.querySelectorAll('.meal__pick .fold__btn[aria-expanded="false"]').forEach((el) => el.click())`)
  await sleep(400)
  return run(`[...(${inMealPick('Обед')})].map((el) => el.textContent.trim())`)
}

/** Записи обеда открытого дня — по подписи «Поправить: …». */
const lunchRecords = () =>
  run(`[...([...document.querySelectorAll('.meal')]
    .find((el) => el.querySelector('.fold__btn')?.textContent.trim() === 'Обед')
    ?.querySelectorAll('[aria-label^="Поправить: "]') ?? [])].map((el) => el.getAttribute('aria-label').slice('Поправить: '.length))`)

/**
 * Опасное на «Блюдах» (Р-12): удаление блюда и категории с переносом,
 * «В архив» и «Вернуть». На своих блюдах, своих категориях и 13 марта,
 * где других записей нет: счётчики прочих проверок не сдвигаются.
 */
async function removeScenario() {
  const gone = 'Сырники прогона'
  const kept = 'Оладьи прогона'
  const from = 'Завтраки прогона'
  const to = 'Выпечка прогона'

  // Вкладка «Категории» — тапом по переключателю, в адресе `?v=categories`;
  // «Назад» возвращает на «Блюда» (Р-64).
  await go('/dishes')
  await act(`[...document.querySelectorAll('.screen-head .chip')].find((el) => el.textContent.trim() === 'Категории')?.click()`)
  await sleep(700)
  const categoriesTab = await run(`({
    hash: location.hash,
    form: document.querySelector('[name="category-name"]') !== null,
    search: document.querySelector('.search') !== null,
  })`)
  for (const name of [from, to]) {
    await act(`set(document.querySelector('[name="category-name"]'), ${JSON.stringify(name)})`)
    await sleep(200)
    await act(`byText('button', 'Добавить категорию')?.click()`)
    await sleep(700)
  }
  await run('history.back()')
  await sleep(700)
  const backTab = await run(`({
    hash: location.hash,
    form: document.querySelector('[name="category-name"]') !== null,
    pressed: document.querySelector('.screen-head .chip[aria-pressed="true"]')?.textContent.trim(),
  })`)
  check(
    '«Блюда» → «Категории»: вкладка в адресе, без поиска блюд; «Назад» — снова «Блюда» — Р-64',
    categoriesTab?.hash === '#/dishes?v=categories' &&
      categoriesTab.form &&
      !categoriesTab.search &&
      backTab?.hash === '#/dishes' &&
      !backTab.form &&
      backTab.pressed === 'Блюда',
    `${JSON.stringify(categoriesTab)}; после «Назад» ${JSON.stringify(backTab)}`,
  )
  await unfold('Новое блюдо')
  await unfold('Рецепт')
  for (const name of [gone, kept]) {
    await act(`set(document.querySelector('[name="dish-name"]'), ${JSON.stringify(name)})`)
    await sleep(200)
    // Рецепт — только у удаляемого: он перейдёт к оставшемуся (Р-73).
    if (name === gone) await act(`set(document.querySelector('[name="dish-recipe"]'), 'Творог, мука')`)
    await sleep(200)
    await act(pickOption(`document.querySelector('[name="dish-category"]')`, from))
    await sleep(200)
    await act(`byText('button', 'Добавить')?.click()`)
    await sleep(700)
  }

  await go('/?day=2026-03-13')
  await openMeal('Обед')
  await tapChip(gone)
  await sleep(800)
  const written = await lunchRecords()

  // ─ Блюдо с записью удаляется только переносом: запись уходит к другому блюду.
  await go('/dishes')
  await act(`set(document.querySelector('.search'), 'прогона')`)
  await sleep(500)
  await act(`${rowOf(gone)}?.querySelector('.cat__name').click()`)
  await sleep(500)
  await act(`[...(${rowOf(gone)}?.querySelectorAll('.cat__remove button') ?? [])].find((el) => el.textContent.trim() === 'Удалить')?.click()`)
  await sleep(400)
  await act(pickOption(`${rowOf(gone)}.querySelector('[name="dish-move-target"]')`, kept))
  await sleep(300)
  // Р-73: что перейдёт, сказано до удаления; список — обычное поле с подписью.
  const moveForm = await run(`(() => {
    const select = ${rowOf(gone)}?.querySelector('[name="dish-move-target"]')
    return {
      label: select?.closest('label.field')?.querySelector('span')?.textContent.trim(),
      height: select?.getBoundingClientRect().height,
      text: select?.closest('.form')?.innerText ?? '',
    }
  })()`)
  await act(`[...(${rowOf(gone)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'Перенести и удалить')?.click()`)
  await sleep(1000)
  const dishRows = await run(`[...document.querySelectorAll('li.cat .cat__name')].map((el) => el.textContent.trim())`)
  const dishNames = dishRows?.map((each) => each.split(' · ')[0])
  const moveNote = `В «${kept}» перейдёт рецепт — там пусто.`
  check(
    'перед «Перенести и удалить» сказано, что перейдёт; список — поле с подписью не ниже 44 px; рецепт — у оставшегося — Р-73',
    moveForm?.label === 'Куда перенести записи' &&
      moveForm.height >= 44 &&
      has(moveForm.text, moveNote) &&
      !has(moveForm.text, 'Калории прошлых записей') &&
      dishRows?.includes(`${kept} · ккал не известны · рецепт`),
    `${JSON.stringify(moveForm)}; ${JSON.stringify(dishRows?.filter((each) => each.includes('прогона')))}`,
  )
  await go('/?day=2026-03-13')
  const moved = await lunchRecords()
  check(
    '«Перенести и удалить» у блюда: запись дня — под другим блюдом, удалённого в списке нет — Р-12',
    JSON.stringify(written) === JSON.stringify([gone]) &&
      JSON.stringify(moved) === JSON.stringify([kept]) &&
      dishNames?.includes(kept) &&
      !dishNames?.includes(gone),
    `записано ${JSON.stringify(written)}; после переноса ${JSON.stringify(moved)}; в списке ${JSON.stringify(dishNames?.filter((each) => each.includes('прогона')))}`,
  )

  // ─ Категория с блюдом удаляется только переносом: блюдо — в другой категории.
  await go('/dishes?v=categories')
  await act(`${rowOf(from)}?.querySelector('.cat__name').click()`)
  await sleep(500)
  await act(`[...(${rowOf(from)}?.querySelectorAll('.cat__remove button') ?? [])].find((el) => el.textContent.trim() === 'Удалить')?.click()`)
  await sleep(400)
  await act(pickOption(`${rowOf(from)}.querySelector('[name="category-move-target"]')`, to))
  await sleep(300)
  await act(`[...(${rowOf(from)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'Перенести и удалить')?.click()`)
  await sleep(1000)
  const categoryNames = await run(`[...document.querySelectorAll('li.cat .cat__name')].map((el) => el.textContent.trim())`)
  await go('/dishes')
  await act(`set(document.querySelector('.search'), 'прогона')`)
  await sleep(500)
  await act(`${rowOf(kept)}?.querySelector('.cat__name').click()`)
  await sleep(500)
  const keptIn = await run(`(() => {
    const select = ${rowOf(kept)}?.querySelector('[name="dish-category"]')
    return select?.selectedOptions[0]?.textContent.trim() ?? ''
  })()`)
  check(
    '«Перенести и удалить» у категории: её блюдо — в другой категории, её самой нет — Р-12',
    keptIn === to &&
      categoryNames?.some((each) => each.startsWith(`${to} · 1 блюдо`)) &&
      !categoryNames?.some((each) => each.startsWith(from)),
    `«${kept}» в «${keptIn}»; категории ${JSON.stringify(categoryNames?.filter((each) => each.includes('прогона')))}`,
  )

  // ─ «В архив»: из выбора у приёма уходит, в архиве есть; «Вернуть» — снова в выборе.
  await act(`[...(${rowOf(kept)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'В архив')?.click()`)
  await sleep(800)
  await go('/?day=2026-03-13')
  const archivedPick = await lunchChips()
  await go('/dishes')
  await unfold('Архив')
  const archive = `[...document.querySelectorAll('li.cat__head')].find((el) => el.querySelector('.cat__name')?.textContent.trim() === ${JSON.stringify(kept)})`
  const inArchive = await run(`${archive} !== undefined`)
  await act(`[...(${archive}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'Вернуть')?.click()`)
  await sleep(800)
  const leftArchive = await run(`${archive} === undefined`)
  await go('/?day=2026-03-13')
  const restoredPick = await lunchChips()
  check(
    '«В архив» убирает блюдо из выбора у приёма, в архиве оно есть; «Вернуть» — снова в выборе — Р-12',
    archivedPick?.includes('Щи') &&
      !archivedPick?.includes(kept) &&
      inArchive === true &&
      leftArchive === true &&
      restoredPick?.includes(kept),
    `в архиве ${inArchive ? 'есть' : 'нет'}; в выборе: в архиве ${archivedPick?.includes(kept) ? 'есть' : 'нет'}, после «Вернуть» ${restoredPick?.includes(kept) ? 'есть' : 'нет'}`,
  )

  // Запись 13 марта убирается: день снова пуст.
  await act(`window.confirm = () => true`)
  await clickInMeal('Обед', 'Очистить')
  await sleep(1200)
}

/** Кнопки прежних мест под полем «Где» открытой правки. */
const placeHints = () => run(`[...document.querySelectorAll('.place-hints .chip')].map((el) => el.textContent.trim())`)

/** Открывает правку записи блюда на показанном дне. */
async function editRecord(name) {
  await act(`document.querySelector('[aria-label=${JSON.stringify(`Поправить: ${name}`)}]')?.click()`)
  await sleep(400)
}

/** Звёзды, если названы, и «Сохранить» в открытой правке записи. */
async function rateAndSave(stars) {
  if (stars) await act(`document.querySelector('.stars [aria-label="${stars} из 5"]')?.click()`)
  await sleep(200)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(800)
}

/**
 * Место записи и «Кафе» (Р-70). На 16–18 марта, где других записей нет:
 * что записано здесь, здесь же и стирается. Два обеда — в месте с длинным
 * названием: дней у него больше, и первым в подсказках ужина его обходит
 * только место того же приёма.
 */
async function placeScenario() {
  const far = 'Столовая при старом заводе железобетонных изделий на Краснопролетарской'
  const near = 'Кофейня у дома'
  const setPlace = (text) => act(`set(document.querySelector('[name="intake-place"]'), ${JSON.stringify(text)})`)

  for (const day of ['2026-03-16', '2026-03-17']) {
    await go(`/?day=${day}`)
    await openMeal('Обед')
    await tapChip('Щи')
    await sleep(800)
    await editRecord('Щи')
    await setPlace(far)
    await rateAndSave()
  }

  await go('/?day=2026-03-18')
  await openMeal('Ужин')
  await tapChip('Щи')
  await sleep(700)
  await tapChip('Компот')
  await sleep(700)
  await editRecord('Щи')
  const before = await placeHints()
  await setPlace(`  ${near.replace(' ', '  ')} `)
  await sleep(200)
  await rateAndSave(2)
  const written = await run(`document.querySelector('[aria-label="Поправить: Щи"]')?.textContent.trim() ?? ''`)

  await editRecord('Компот')
  const offered = await placeHints()
  const hintsFit = await atWidths([320, 360], fitOf('.place-hints .chip'))
  await setPlace('ЗАВОД')
  await sleep(200)
  const filtered = await placeHints()
  await setPlace('')
  await sleep(200)
  await act(`document.querySelector('.place-hints .chip')?.click()`)
  await sleep(200)
  const put = await run(`document.querySelector('[name="intake-place"]')?.value ?? ''`)
  await rateAndSave(4)
  const second = await run(`document.querySelector('[aria-label="Поправить: Компот"]')?.textContent.trim() ?? ''`)
  check(
    'место в правке записи: в строке — после оценки; вторая запись приёма предлагает его первым, тап ставит, набранное отбирает — Р-70',
    JSON.stringify(before) === JSON.stringify([far]) &&
      written.endsWith(`· ★2 · ${near}`) &&
      JSON.stringify(offered) === JSON.stringify([near, far]) &&
      JSON.stringify(filtered) === JSON.stringify([far]) &&
      put === near &&
      second.endsWith(`· ★4 · ${near}`),
    `до ${JSON.stringify(before)}; «${written}»; предложено ${JSON.stringify(offered)}; по «ЗАВОД» ${JSON.stringify(filtered)}; поставлено «${put}»; «${second}»`,
  )
  check(
    'подсказки мест на 320 и 360: длинное название переносится, касания от 44, без прокрутки вбок — Р-70',
    hintsFit.every(({ seen }) => fits(seen)),
    JSON.stringify(hintsFit),
  )

  await go('/dishes?v=cafe')
  const heads = await run(`[...document.querySelectorAll('.cafe .fold__head')].map((el) => [
    el.querySelector('.fold__btn').textContent.trim(),
    el.querySelector('.fold__summary')?.textContent.trim(),
    el.querySelector('.fold__btn').getAttribute('aria-expanded'),
  ])`)
  await unfold(near)
  await unfold(far)
  const rows = await run(`[...document.querySelectorAll('.cafe__dish')].map((el) =>
    ['name', 'verdict', 'basis'].map((part) => el.querySelector('.cafe__' + part)?.textContent.trim() ?? ''))`)
  const cafeFit = await atWidths([320, 360, 768], fitOf('.cafe .fold__btn, .cafe .fold__summary, .cafe__dish, .cafe__dish > *'))
  await reload(`document.querySelector('.cafe') !== null`, 'вкладка «Кафе» после обновления')
  const kept = await run(`document.querySelector('.screen-head .chip[aria-pressed="true"]')?.textContent.trim() ?? ''`)
  check(
    '«Кафе»: место → блюда со средней этого места и основанием, «брать» и «не брать», без оценки — так и сказано; обновление держит вкладку — Р-70',
    JSON.stringify(heads) === JSON.stringify([[far, '· 2 записи', 'false'], [near, '· 2 записи', 'false']]) &&
      JSON.stringify(rows) ===
        JSON.stringify([
          ['Щи', '', 'без оценки · 2 записи'],
          ['Компот', 'брать', '★ 4,0 — по 1 записи из 1'],
          ['Щи', 'не брать', '★ 2,0 — по 1 записи из 1'],
        ]) &&
      kept === 'Кафе',
    `${JSON.stringify(heads)}; ${JSON.stringify(rows)}; после обновления «${kept}»`,
  )
  check(
    '«Кафе» на 320, 360 и 768: длинное название места переносится, без прокрутки вбок — Р-70',
    cafeFit.every(({ seen }) => fits(seen)),
    JSON.stringify(cafeFit),
  )

  await recordHereScenario(near)

  // Дни снова пусты, мест нет.
  for (const [day, meal] of [['2026-03-16', 'Обед'], ['2026-03-17', 'Обед'], ['2026-03-18', 'Ужин']]) {
    await go(`/?day=${day}`)
    await act(`window.confirm = () => true`)
    await clickInMeal(meal, 'Очистить')
    await sleep(1000)
  }
}

/**
 * Запись, начатая с места (Р-84), — на настоящем сегодня: приём по часам
 * машины. В месте `near` уже есть «Щи» ★2 и «Компот» ★4. Что записано и
 * заведено здесь, здесь же и удаляется.
 */
async function recordHereScenario(near) {
  const added = 'Капучино прогона'
  const open = `document.querySelector('.cafe-here') !== null`
  const chip = (name) => `[...document.querySelectorAll('.cafe-here .chip')].find((el) => el.textContent.trim() === ${JSON.stringify(name)})`
  const lastTap = () => run(`document.querySelector('.cafe-here__last p')?.textContent.trim() ?? ''`)
  const star = (n) => act(`document.querySelector('.cafe-here__last [aria-label="${n} из 5"]')?.click()`)
  const todayRows = (name) =>
    run(`[...document.querySelectorAll('[aria-label=${JSON.stringify(`Поправить: ${name}`)}]')].map((el) => el.textContent.trim())`)

  // «Щи» уже есть дома, без места: к ним порция из кафе не прибавляется.
  await go('/')
  const meal = await run(`[...document.querySelectorAll('.meal')].find((el) => el.querySelector('.meal__pick'))?.querySelector('.fold__btn').textContent.trim() ?? ''`)
  const homeBefore = await todayRows('Щи')

  // ─ Место → блюдо → звёзды.
  await go('/dishes?v=cafe')
  await unfold(near)
  await act(`[...document.querySelectorAll('.cafe section')].find((el) => el.querySelector('.fold__btn')?.textContent.trim() === ${JSON.stringify(near)})
    ?.querySelector('button.btn')?.click()`)
  await waitFor(open, '«Записать здесь» в месте')
  await sleep(300)
  const start = await run(`({
    name: document.querySelector('.cafe-here__name').textContent.trim(),
    chips: [...document.querySelectorAll('.cafe-here .chip')].map((el) => el.textContent.trim()),
    meal: document.querySelector('.cafe-here .chip[aria-pressed="true"]')?.textContent.trim(),
    last: document.querySelector('.cafe-here__last') !== null,
  })`)
  // Два тапа без паузы — одна запись.
  await act(`${chip('Щи')}?.click(); ${chip('Щи')}?.click()`)
  await waitFor(`/2 порции/.test(document.querySelector('.cafe-here__last')?.textContent ?? '')`, 'две порции под кнопками')
  const said = await lastTap()
  await star(5)
  await sleep(600)
  await star(5)
  await sleep(600)
  const cleared = await run(`document.querySelectorAll('.cafe-here__last .star-btn[aria-pressed="true"]').length`)
  await star(4)
  await sleep(600)
  const order = await run(`[...document.querySelectorAll('.cafe-here > .chips:not([role]) .chip')].map((el) => el.textContent.trim())`)
  const fit = await atWidths([320, 360, 768], fitOf('.cafe-here button, .cafe-here h2, .cafe-here p, .cafe-here input'))
  check(
    '«Записать здесь»: приём — текущий, лучшие блюда первыми; два быстрых тапа — «2 порции»; повторный тап по звезде снимает; кнопки не прыгают — Р-84',
    start?.name === near &&
      JSON.stringify(start.chips) === JSON.stringify(['Завтрак', 'Обед', 'Ужин', 'Перекус', 'Компот', 'Щи']) &&
      start.meal === meal &&
      start.last === false &&
      said === `Щи — записано в ${meal.toLowerCase()} · 2 порции` &&
      cleared === 0 &&
      JSON.stringify(order) === JSON.stringify(['Компот', 'Щи']),
    `${JSON.stringify(start)}; «${said}»; снято ${cleared}; ${JSON.stringify(order)}`,
  )
  check(
    '«Записать здесь» на 320, 360 и 768: касания от 44, надписи целиком, без прокрутки вбок — Р-84',
    fit.every(({ seen }) => fits(seen)),
    JSON.stringify(fit),
  )

  // ─ «Другое место»: то же место, набранное иначе; новое блюдо — «не готовится дома».
  await act(`document.querySelector('.cafe-here__back')?.click()`)
  await waitFor(`document.querySelector('.cafe__other') !== null`, 'список мест')
  await unfold(near)
  const average = await run(`[...document.querySelectorAll('.cafe__dish')].map((el) => el.textContent.trim()).filter((text) => text.startsWith('Щи') && text.includes('★'))`)
  const otherFit = await atWidths([320, 360, 768], fitOf('.cafe__other input, .cafe__other button, .cafe section button.btn'))
  await act(`set(document.querySelector('[name="cafe-place"]'), '  КОФЕЙНЯ у  дома ')`)
  await sleep(200)
  await act(`document.querySelector('.cafe__other button').click()`)
  await waitFor(open, '«Другое место»')
  const same = await run(`document.querySelector('.cafe-here__name').textContent.trim()`)
  await act(`set(document.querySelector('[name="cafe-search"]'), ${JSON.stringify(added)})`)
  await sleep(400)
  await act(`const button = document.querySelector('.cafe-here .pick__new'); button?.click(); button?.click()`)
  await waitFor(`/записано/.test(document.querySelector('.cafe-here__last')?.textContent ?? '')`, 'новое блюдо записано')
  await sleep(500)
  const saidNew = await lastTap()
  const chipNew = await run(`${chip(added)} !== undefined`)
  await foundTapScenario(chip)
  await run('history.back()')
  await sleep(500)
  const back = await run(`({ hash: location.hash, list: document.querySelector('.cafe__other') !== null })`)
  check(
    'на «Кафе» средняя изменилась; «Другое место» с тем же названием — то же место; «Завести и записать» — одна запись; «Назад» — к местам — Р-84',
    average?.length === 1 &&
      average[0].endsWith('★ 3,0 — по 2 записям из 2') &&
      same === near &&
      saidNew === `${added} — записано в ${meal.toLowerCase()}` &&
      chipNew === true &&
      back?.hash === '#/dishes?v=cafe' &&
      back.list === true &&
      otherFit.every(({ seen }) => fits(seen)),
    `${JSON.stringify(average)}; «${same}»; «${saidNew}»; кнопка ${chipNew}; ${JSON.stringify(back)}; ${JSON.stringify(otherFit)}`,
  )

  // ─ На «Сегодня» — запись с местом и ★4, домашняя — как была.
  await go('/')
  const rows = await todayRows('Щи')
  const newRows = await todayRows(added)
  check(
    'записанное на «Кафе» — на «Сегодня»: с порциями, местом и ★4, отдельно от домашнего — Р-84',
    rows?.length === (homeBefore?.length ?? 0) + 1 &&
      homeBefore.every((text) => rows.includes(text)) &&
      rows.includes(`Щи · 2 порции · ★4 · ${near}`) &&
      JSON.stringify(newRows) === JSON.stringify([`${added} · ${near}`]),
    `${JSON.stringify(homeBefore)} → ${JSON.stringify(rows)}; ${JSON.stringify(newRows)}`,
  )

  // ─ Уборка: три записи и блюдо.
  await act(`window.confirm = () => true`)
  for (const text of [`Щи · 2 порции · ★4 · ${near}`, `${added} · ${near}`, `Компот · ${near}`]) {
    await act(`[...document.querySelectorAll('[aria-label^="Поправить: "]')].find((el) => el.textContent.trim() === ${JSON.stringify(text)})?.click()`)
    await sleep(400)
    await act(`byText('button', 'Удалить')?.click()`)
    await sleep(800)
  }
  await go('/dishes')
  await act(`set(document.querySelector('.search'), ${JSON.stringify(added)})`)
  await sleep(500)
  const listed = await run(`${rowOf(added)}?.querySelector('.cat__name').textContent.trim() ?? ''`)
  await act(`${rowOf(added)}?.querySelector('.cat__name').click()`)
  await sleep(400)
  const notAtHome = await run(`${rowOf(added)}?.innerText ?? ''`)
  await act(`[...(${rowOf(added)}?.querySelectorAll('.cat__remove button') ?? [])].find((el) => el.textContent.trim() === 'Удалить')?.click()`)
  await sleep(800)
  const gone = await run(`${rowOf(added)} === undefined`)
  await act(`set(document.querySelector('.search'), '')`)
  check(
    'блюдо, заведённое в кафе, — «не готовится дома» — Р-84',
    listed.endsWith('· состав') && has(notAtHome, 'не готовится дома') && gone === true,
    `«${listed}»; ${line(notAtHome, 'Состав')}; удалено ${gone}`,
  )
}

/**
 * Тап по найденному поиском на «Кафе» (Р-84) — на телефоне 360 × 640 и со дна
 * списка найденного: поиск пуст, а «записано» и звёзды видны без прокрутки.
 * До того — тап, на котором запись в базу не удалась: набранное остаётся.
 * Пишет «Компот» в это место; стирает тот, кто позвал.
 */
async function foundTapScenario(chip) {
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true })
  const query = 'о'
  const look = () => run(`(() => {
    const floor = document.querySelector('.tabs').getBoundingClientRect().top
    const seen = [...document.querySelectorAll('.cafe-here .search, .cafe-here__last p, .cafe-here__last .star-btn')]
      .map((el) => el.getBoundingClientRect())
    return {
      query: document.querySelector('.cafe-here .search').value,
      said: document.querySelector('.cafe-here__last p')?.textContent.trim() ?? '',
      stars: document.querySelectorAll('.cafe-here__last .star-btn').length,
      hidden: seen.filter((box) => box.top < 0 || box.bottom > floor).length,
      typing: document.activeElement?.matches('input') ?? false,
      error: document.querySelector('.error')?.textContent.trim() ?? '',
    }
  })()`)
  const tapFound = () => act(`
    window.scrollTo(0, document.documentElement.scrollHeight);
    ${chip('Компот')}?.click()
  `)

  await act(`
    const input = document.querySelector('.cafe-here .search')
    input.focus()
    set(input, ${JSON.stringify(query)})
  `)
  await waitFor(`document.querySelector('.cafe-here .pick__found') !== null`, 'найденное на «Кафе»')
  await run(`(() => {
    window.__put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'intake') throw new Error('место кончилось')
      return window.__put.apply(this, args)
    }
  })()`)
  await tapFound()
  await sleep(600)
  const failed = await look()
  await run(`(() => { IDBObjectStore.prototype.put = window.__put })()`)

  await tapFound()
  await sleep(800)
  const done = await look()
  const fit = await atWidths([320, 360, 768], fitOf('.cafe-here button, .cafe-here h2, .cafe-here p, .cafe-here input'))
  check(
    'тап по найденному на «Кафе», 360 × 640: поиск пуст, «записано» и звёзды видны без прокрутки, клавиатуру ничто не держит — Р-84',
    done?.query === '' &&
      done.said.startsWith('Компот — записано в ') &&
      done.stars === 5 &&
      done.hidden === 0 &&
      done.typing === false &&
      done.error === '' &&
      fit.every(({ seen }) => fits(seen)),
    `${JSON.stringify(done)}; ${JSON.stringify(fit)}`,
  )
  check(
    'запись не удалась — на «Кафе» набранное остаётся, «записано» нет — Р-84',
    failed?.query === query && failed.said === '' && failed.error !== '',
    JSON.stringify(failed),
  )
}

/** Значение числовой константы из исходника: справка обязана сказать ровно его. */
function constant(file, name) {
  const found = new RegExp(`export const ${name}(?::[^=]+)? = (.+)`).exec(readFileSync(join(ROOT, file), 'utf8'))
  if (!found) throw new Error(`Константы ${name} нет в ${file}`)
  return found[1].trim()
}

/**
 * «Покупки» (Р-67) на демо: тележка в шапке «Сегодня» — пять значков
 * по 40 пикселей; с заголовком в одну строку на 360 и 390 пикселях, на 320 —
 * второй строкой под заголовком, без прокрутки вбок (Р-69); список по составу демо-блюд
 * с основанием, «не готовится дома» и «без состава», ссылка к блюду;
 * галочка и «всегда дома» — в тексте «Поделиться» их нет.
 */
async function shoppingScenario() {
  await go('/')
  // Пять значков шапки «Сегодня» (Р-67, Р-69; «Спросить ИИ» — Я-50 «FamilyCore»):
  // по 40 в ширину и 44 в высоту; от 360 — с заголовком в одну строку, на 320 — второй строкой под ним.
  for (const width of [320, 360, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 2, mobile: true })
    await sleep(500)
    const head = await run(`(() => {
      const row = document.querySelector('.screen-head__row')
      const title = row?.querySelector('h1')
      const icons = row ? [...row.querySelectorAll('.screen-head__tools .gear')] : []
      const box = (el) => el.getBoundingClientRect()
      const middle = (el) => Math.round(box(el).top + box(el).height / 2)
      const hit = (a, b) => box(a).left < box(b).right - 0.5 && box(b).left < box(a).right - 0.5 &&
        box(a).top < box(b).bottom - 0.5 && box(b).top < box(a).bottom - 0.5
      return {
        icons: icons.length,
        iconRows: new Set(icons.map(middle)).size,
        withTitle: title && icons[0] ? middle(title) === middle(icons[0]) : null,
        below: title && icons[0] ? box(icons[0]).top >= box(title).bottom - 0.5 : null,
        small: icons.filter((el) => box(el).height < 44 || box(el).width < 40).length,
        out: [title, ...icons].filter((el) => el && (box(el).left < 0 || box(el).right > innerWidth)).length,
        overlap: icons.filter((el, at) => (at > 0 && hit(icons[at - 1], el)) || (title && hit(title, el))).length,
        widths: [title, ...icons].filter(Boolean).map((el) => Math.round(box(el).width)),
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })()`)
    const placed = width >= 360 ? head?.withTitle === true : head?.below === true
    check(
      width >= 360
        ? `на ${width}×640 в шапке «Сегодня» заголовок и пять значков в одну строку, не наезжают, значки не уже 40 и не ниже 44 — Р-67, Р-69`
        : `на ${width}×640 в шапке «Сегодня» пять значков второй строкой под заголовком, без прокрутки вбок, не уже 40 и не ниже 44 — Р-69`,
      head?.icons === 5 && head.iconRows === 1 && placed && head.small === 0 && head.out === 0 && head.overlap === 0 && head.sideways === 0,
      JSON.stringify(head),
    )
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(300)

  await act(`document.querySelector('.screen-head__tools a[aria-label="Покупки"]')?.click()`)
  await waitFor(`document.querySelector('.shop-item') !== null`, 'строки списка на «Покупках»')
  const hash = await run('location.hash')
  // В демо выбран куриный суп, и открыто «На выбранное» (Р-82); здесь — про средний список.
  await act(`byText('.shop-kinds .chip', 'Как обычно')?.click()`)
  await waitFor(`document.querySelector('.shop__basis') !== null`, 'основание «Как обычно»')
  const shop = await screen()
  const chips = await run(`[...document.querySelectorAll('[aria-label="На сколько дней"] .chip')].map((el) => [el.textContent.trim(), el.getAttribute('aria-pressed')])`)
  const layout = await run(`(() => {
    const box = (el) => el.getBoundingClientRect()
    const buttons = [...document.querySelectorAll('.shop-item button, .screen-head .chip')].filter((el) => el.offsetParent !== null)
    return {
      rows: document.querySelectorAll('.shop-item').length,
      small: buttons.filter((el) => box(el).height < 44 && !el.classList.contains('chip')).map((el) => el.textContent.trim()),
      cut: buttons.filter((el) => el.scrollWidth > el.clientWidth || box(el).right > innerWidth).map((el) => el.textContent.trim()),
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })()`)
  check(
    'демо: «Покупки» — тележка ведёт на #/shopping, чипы периода, основание, строки, «не готовится дома» и «без состава» — Р-67',
    hash === '#/shopping' &&
      JSON.stringify(chips) === JSON.stringify([['3 дня', 'false'], ['Неделя', 'true'], ['2 недели', 'false']]) &&
      /по \d+ недел\S+ с записями, \d+.* \d{4} — учёт в \d+ дн\S* из \d+/.test(shop.replace(/ /g, ' ')) &&
      layout?.rows > 0 &&
      has(shop, '1 блюдо не готовится дома — не в списке') &&
      /\d+ блюд\S* без состава — не в списке/.test(shop.replace(/ /g, ' ')),
    `${hash}; ${JSON.stringify(chips)}; ${line(shop, 'учёт')}; строк ${layout?.rows}`,
  )
  check(
    'на 360×640 «Покупки» вбок не листаются, кнопки строк не меньше 44, надписи целиком',
    layout?.sideways === 0 && layout.small.length === 0 && layout.cut.length === 0,
    JSON.stringify(layout),
  )

  // Основание называет дни (Р-71) и на самом узком телефоне переносится, а не распирает страницу.
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(300)
  const basis = await run(`(() => {
    const el = document.querySelector('.shop__basis')
    if (!el) return null
    const box = el.getBoundingClientRect()
    const width = document.documentElement.clientWidth
    const range = document.createRange()
    range.selectNodeContents(el)
    return {
      text: el.textContent.trim(),
      lines: new Set([...range.getClientRects()].map((row) => Math.round(row.top))).size,
      cut: el.scrollWidth > el.clientWidth || box.left < 0 || box.right > width,
      sideways: document.documentElement.scrollWidth - width,
    }
  })()`)
  check(
    'на 320×640 основание «Покупок» переносится целиком, страница вбок не листается — Р-71',
    basis !== null && basis.lines > 1 && basis.cut === false && basis.sideways === 0,
    JSON.stringify(basis),
  )
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)

  // Период пропорционален: «2 недели» — вдвое больше «Недели» у той же строки.
  const amountOf = `document.querySelector('.shop-item:not(.shop-item--done) .shop-item__qty')?.textContent.trim() ?? ''`
  const first = await run(`document.querySelector('.shop-item .shop-item__text')?.firstChild?.textContent ?? ''`)
  const weekAmount = await run(amountOf)
  await act(`byText('button', '2 недели')?.click()`)
  await sleep(400)
  const twoWeeks = await run(amountOf)
  await act(`byText('button', 'Неделя')?.click()`)
  await sleep(400)
  check('«2 недели» меняет количество в строке', weekAmount !== '' && twoWeeks !== '' && weekAmount !== twoWeeks, `${first}: ${weekAmount} → ${twoWeeks}`)

  // Галочка и «всегда дома»: в тексте «Поделиться» их нет. Где поделиться нельзя — копия в буфер.
  await act(`
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.smokeShared = text } }, configurable: true })
  `)
  const names = await run(`[...document.querySelectorAll('.shop-item .shop-item__text')].map((el) => el.firstChild?.textContent ?? '')`)
  const boughtName = names?.[0] ?? ''
  const homeName = names?.[1] ?? ''
  await act(`document.querySelector('.shop-item .check-btn')?.click()`)
  await sleep(400)
  // Купленное ушло в конец отдела — строка «всегда дома» ищется по названию, а не по месту.
  await act(`[...document.querySelectorAll('.shop-item')]
    .find((el) => el.querySelector('.shop-item__text')?.firstChild?.textContent === ${JSON.stringify(homeName)})
    ?.querySelector('.shop-item__home')?.click()`)
  await sleep(400)
  await act(`byText('button', 'Поделиться')?.click()`)
  await sleep(400)
  const shared = String(await run('window.smokeShared ?? ""'))
  const marked = await screen()
  const sharedRows = shared.split('\n')
  check(
    '«Поделиться» — «Покупки на неделю» без купленного и без «всегда дома»; «Скопировано»; блок «Всегда дома» — Р-67',
    sharedRows[0] === 'Покупки на неделю' &&
      sharedRows.some((row) => row.startsWith('— ')) &&
      !sharedRows.some((row) => row.startsWith(`— ${boughtName} `) || row === `— ${boughtName}`) &&
      !sharedRows.some((row) => row.startsWith(`— ${homeName} `) || row === `— ${homeName}`) &&
      has(marked, 'Скопировано') &&
      has(marked, 'Всегда дома'),
    `куплено ${boughtName}, дома ${homeName}; ${JSON.stringify(sharedRows.slice(0, 4))}`,
  )

  // Отметки — на устройстве: переживают перезагрузку; «Новый список» снимает галочки, тап в блоке возвращает.
  await reload(`document.querySelector('.shop-item') !== null`, 'строки списка после перезагрузки')
  const kept = await run(`document.querySelectorAll('.shop-item--done').length`)
  await act(`byText('button', 'Новый список')?.click()`)
  await sleep(400)
  await unfold('Всегда дома')
  await act(`document.querySelector('.shop__back')?.click()`)
  await sleep(400)
  const cleared = await run(`({ done: document.querySelectorAll('.shop-item--done').length, home: document.querySelector('.shop__back') !== null })`)
  check(
    'галочка и «всегда дома» переживают перезагрузку; «Новый список» и тап в «Всегда дома» возвращают как было',
    kept === 1 && cleared?.done === 0 && cleared.home === false,
    `после перезагрузки куплено ${kept}; ${JSON.stringify(cleared)}`,
  )

  await tripScenario()

  // Блюдо без состава — одним тапом на «Блюда» с поиском.
  const missingTitle = await run(`[...document.querySelectorAll('.fold__btn')].map((el) => el.textContent.trim()).find((text) => text.includes('без состава')) ?? ''`)
  await unfold(missingTitle)
  // «Заполнить все с ИИ» над списком и ссылка внизу — туда же, куда из «Что приготовить» (Р-90).
  const fillLinks = await run(`[...document.querySelectorAll('.shop__fill')].map((el) => [el.textContent.trim(), el.getAttribute('href'), el.getBoundingClientRect().height >= 44])`)
  const usual = await run('location.hash')
  await act(`document.querySelector('.shop__fill')?.click()`)
  await waitFor(FILL_READY, '«Заполнить с ИИ» по ссылке из «Покупок»')
  const fill = await fillBlock()
  await run('history.back()')
  await waitFor(`document.querySelector('.shop__dish') !== null`, '«Назад» — к списку без состава')
  check(
    '«Как обычно» → «Заполнить все с ИИ» и ссылка внизу: «Заполнить с ИИ» развёрнут, выбран «Состав», «Назад» — обратно — Р-90',
    JSON.stringify(fillLinks) ===
      JSON.stringify([
        ['Заполнить все с ИИ', '#/dishes?fill=ingredients', true],
        ['«Блюда» → «Заполнить с ИИ»', '#/dishes?fill=ingredients', true],
      ]) &&
      fill?.open === true &&
      JSON.stringify(fill.on) === JSON.stringify(['Состав']) &&
      (await run('location.hash')) === usual,
    JSON.stringify({ fillLinks, fill, usual }),
  )
  const dishName = await run(`document.querySelector('.shop__dish')?.textContent.trim() ?? ''`)
  await act(`document.querySelector('.shop__dish')?.click()`)
  await sleep(900)
  const dishHash = await run('location.hash')
  const found = await screen()
  check(
    'блюдо без состава — тап ведёт на «Блюда» с поиском, блюдо найдено',
    dishName !== '' && String(dishHash).startsWith('#/dishes?q=') && has(found, 'Найдено') && has(found, dishName),
    `${dishName}; ${dishHash}; ${line(found, 'Найдено')}`,
  )
}

/**
 * Отметки «куплено» живут один поход (Р-89), на «Как обычно» в демо: день
 * последней отметки сдвигается прямо в базе. Раньше вчерашнего — список чистый
 * и «Вернуть»; показ ничего не пишет; новая отметка забывает прежние.
 */
async function tripScenario() {
  /** День последней отметки в базе демо: `shift` дней от сегодня; `null` — убрать, как до обновления. */
  const setDay = (shift) => run(`new Promise((done, fail) => {
    const at = new Date()
    at.setDate(at.getDate() + ${shift ?? 0})
    const two = (n) => String(n).padStart(2, '0')
    const value = at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate())
    const request = indexedDB.open('trapeza-demo')
    request.onerror = () => fail(request.error)
    request.onsuccess = () => {
      const tx = request.result.transaction('settings', 'readwrite')
      const key = 'shoppingBoughtDay'
      if (${shift === null}) tx.objectStore('settings').delete(key)
      else tx.objectStore('settings').put({ key, value })
      tx.oncomplete = () => { request.result.close(); done(true) }
      tx.onerror = () => fail(tx.error)
    }
  })`)
  const again = () => reload(`document.querySelector('.shop-item') !== null`, 'строки списка после сдвига дня')
  const seen = () => run(`({
    done: [...document.querySelectorAll('.shop-item--done .shop-item__text')].map((el) => el.firstChild.textContent),
    past: document.querySelector('.shop__past-text')?.textContent.replace(/\\u00A0/g, ' ') ?? '',
    totals: [...document.querySelectorAll('.shop__total')].map((el) => el.textContent).join(),
  })`)
  const tick = async (at) => {
    await act(`document.querySelectorAll('.shop-item:not(.shop-item--done) .check-btn')[${at}]?.click()`)
    await sleep(400)
  }

  const full = await seen()
  await tick(0)
  const ticked = await seen()
  await setDay(-1)
  await again()
  const yesterday = await seen()
  await setDay(-2)
  await again()
  const old = await seen()
  await again()
  const reopened = await seen()
  const fit = await atWidths([320, 360], fitOf('.shop__past-text, .shop__past button'))
  await act(`byText('.shop__past button', 'Вернуть')?.click()`)
  await sleep(400)
  const restored = await seen()
  await again()
  const kept = await seen()
  check(
    'галочка вчерашняя — на месте; старше — список и итоги полные, «Отмеченное … снято» и «Вернуть», и после второго открытия; «Вернуть» — галочка снова тут и после перезагрузки — Р-89',
    ticked?.done.length === 1 &&
      ticked.totals !== full?.totals &&
      JSON.stringify(yesterday) === JSON.stringify(ticked) &&
      old?.done.length === 0 &&
      old.totals === full?.totals &&
      /^Отмеченное \d+ [а-я]+( \d{4})? снято — это новый поход$/.test(old.past) &&
      JSON.stringify(reopened) === JSON.stringify(old) &&
      JSON.stringify(restored) === JSON.stringify(ticked) &&
      JSON.stringify(kept) === JSON.stringify(ticked),
    `${JSON.stringify({ ticked, yesterday, old, reopened, restored, kept })}`,
  )
  check(
    'на 320 и 360 строка о снятых отметках целиком, «Вернуть» от 44, вбок не листается — Р-89',
    fit.every(({ seen: each }) => fits(each) && each.count === 2),
    JSON.stringify(fit),
  )

  // Дня нет — отмечено до обновления; отметили другое — прежнее забыто.
  await setDay(null)
  await again()
  const undated = await seen()
  await tick(1)
  const next = await seen()
  await again()
  const nextKept = await seen()
  check(
    'отмеченное до обновления — «Прежние отметки сняты»; новая галочка — серая одна, строки с «Вернуть» нет — Р-89',
    undated?.done.length === 0 &&
      undated.past === 'Прежние отметки сняты — это новый поход' &&
      next?.done.length === 1 &&
      next.done[0] !== ticked?.done[0] &&
      next.past === '' &&
      JSON.stringify(nextKept) === JSON.stringify(next),
    JSON.stringify({ undated, next, nextKept }),
  )
  await act(`byText('button', 'Новый список')?.click()`)
  await sleep(400)
}

/** Блок «Заполнить с ИИ» раскрыт. */
const FILL_READY = `document.querySelector('.fill-parts') !== null`

/**
 * Блок «Заполнить с ИИ» на «Блюдах»: раскрыт ли, какие чипы есть и выбраны
 * и видны ли без прокрутки заголовок и «Скопировать» — между полосой демо и вкладками.
 */
const fillBlock = () => run(`(() => {
  const head = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Заполнить с ИИ')
  if (!head) return null
  const copy = [...document.querySelectorAll('.import .btn')].find((el) => el.textContent.trim() === 'Скопировать для ИИ')
  const chips = [...document.querySelectorAll('.fill-parts .chip')]
  const top = document.querySelector('.demo-bar')?.getBoundingClientRect().bottom ?? 0
  const bottom = document.querySelector('.tabs').getBoundingClientRect().top
  return {
    open: head.getAttribute('aria-expanded') === 'true',
    chips: chips.map((el) => el.textContent.trim()),
    on: chips.filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.textContent.trim()),
    seen: copy !== undefined && head.getBoundingClientRect().top >= top && copy.getBoundingClientRect().bottom <= bottom,
  }
})()`)

/**
 * «Что приготовить» (Р-81) на демо: переключатель на «Покупках», давний плов
 * с датой и оценкой, рецепт по тапу; «На эту неделю» — с порциями, переживает
 * перезагрузку; записали плов на «Сегодня» — из списка ушёл сам. Другое блюдо
 * ставится поиском и убирается кнопкой.
 */
async function cookScenario() {
  const COOK_READY = `document.querySelector('.cook .search') !== null`
  /** Блюда списка недели: название и порции. */
  const week = () => run(`[...document.querySelectorAll('.cook__week .cook__row')].map((el) =>
    el.querySelector('.cook__name').textContent + ': ' + el.querySelector('.cook__count').textContent)`)
  const rowOfIdea = (name) => `[...document.querySelectorAll('.cook__row')]
    .find((el) => el.querySelector('.cook__name').textContent === ${JSON.stringify(name)})`

  await go('/shopping')
  await act(`byText('.shop-views .chip', 'Что приготовить')?.click()`)
  await waitFor(COOK_READY, '«Что приготовить» на «Покупках»')
  const hash = await run('location.hash')
  await run('history.back()')
  await sleep(700)
  const back = await run('location.hash')
  await run('history.forward()')
  await waitFor(COOK_READY, '«Что приготовить» после «Вперёд»')

  const ideas = await run(`[...document.querySelectorAll('.cook__ideas .cook__row')].map((el) => el.querySelector('.cook__open').innerText.replace(/\\s+/g, ' ').trim())`)
  const before = await week()
  await act(`${rowOfIdea('Плов')}?.querySelector('.cook__open').click()`)
  await sleep(300)
  const recipe = await run(`document.querySelector('.cook__ideas .cook__recipe')?.textContent ?? ''`)
  const text = await screen()
  check(
    'демо: «Что приготовить» — `?v=cook`, «Назад» — к «Покупкам»; давний плов с датой и оценкой, тап — рецепт; спрятанные названы числом — Р-81',
    hash === '#/shopping?v=cook' &&
      back === '#/shopping' &&
      ideas?.length === 1 &&
      /^Плов последний раз \d+ [а-я]+( \d{4})? · в 3 днях · ★ 4,5 \(2\)$/.test(ideas[0]) &&
      recipe.includes('Как готовить') &&
      JSON.stringify(before) === JSON.stringify(['Куриный суп: 4 порции']) &&
      /\d+ блюд\S* без состава и рецепта здесь не видн/.test(text.replace(/ /g, ' ')),
    `${hash} → ${back}; ${JSON.stringify(ideas)}; ${JSON.stringify(before)}; ${line(text, 'без состава и рецепта')}`,
  )

  await unfold('Есть рецепт, но ещё не ели')
  const fit = await atWidths([320, 360], fitOf('.shop-views .chip, .cook button, .cook__name, .cook__facts, .cook__count'))
  check(
    'на 320 и 360 «Что приготовить» вбок не листается, надписи целиком, кнопки от 44 — Р-81',
    fit.every(({ seen }) => fits(seen)),
    JSON.stringify(fit),
  )

  // ─ Прямо к «Заполнить с ИИ» (Р-90): блок свёрнут, ссылка — внизу экрана телефона.
  await go('/dishes')
  if ((await fillBlock())?.open) {
    await act(`byText('.fold__btn', 'Заполнить с ИИ')?.click()`)
    await sleep(400)
  }
  const foldedBefore = await fillBlock()
  await go('/shopping?v=cook')
  await waitFor(COOK_READY, '«Что приготовить» перед ссылкой к «Заполнить с ИИ»')
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(300)
  await run(`document.querySelector('.cook__fill')?.scrollIntoView({ block: 'end' })`)
  await act(`document.querySelector('.cook__fill')?.click()`)
  await waitFor(FILL_READY, '«Заполнить с ИИ» по ссылке из «Что приготовить»')
  await sleep(500)
  const landed = await fillBlock()
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  const chipsFit = await atWidths([320, 360], fitOf('.fill-parts, .fill-parts .chip, .import .btn'))
  await act(`byText('.fill-parts .chip', 'Рецепт')?.click()`)
  await sleep(300)
  const both = await fillBlock()
  await act(`byText('.fold__btn', 'Заполнить с ИИ')?.click()`)
  await sleep(800)
  const foldedAgain = await fillBlock()
  await run('history.back()')
  await waitFor(COOK_READY, '«Назад» — к «Что приготовить»')
  const returned = await run('location.hash')
  check(
    '«Что приготовить» → ссылка: «Заполнить с ИИ» развёрнут и на виду, выбран один «Состав»; чипы переключаются, тап сворачивает, «Назад» — обратно — Р-90',
    foldedBefore?.open === false &&
      landed?.open === true &&
      landed.seen === true &&
      JSON.stringify(landed.on) === JSON.stringify(['Состав']) &&
      JSON.stringify(both?.on) === JSON.stringify(['Состав', 'Рецепт']) &&
      foldedAgain?.open === false &&
      returned === '#/shopping?v=cook',
    JSON.stringify({ foldedBefore, landed, both, foldedAgain, returned }),
  )
  check(
    'четыре чипа «Заполнить с ИИ» на 320 и 360: «Рецепт» последним, надписи целиком, касания от 44, вбок не листается — Р-90',
    JSON.stringify(landed?.chips) === JSON.stringify(['Калории', 'Состав', 'Категория', 'Рецепт']) &&
      chipsFit.every(({ seen }) => fits(seen)),
    JSON.stringify({ chips: landed?.chips, chipsFit }),
  )

  // Два тапа «+» подряд — обе половины: правка читает базу, а не экран.
  await act(`${rowOfIdea('Плов')}?.querySelector('.cook__pick').click()`)
  await waitFor(`document.querySelectorAll('.cook__week .cook__row').length === 2`, 'плов в списке недели')
  await act(`const plus = document.querySelector('[aria-label="Плов: больше на половину"]'); plus?.click(); plus?.click()`)
  await sleep(700)
  await reload(COOK_READY, '«Что приготовить» после перезагрузки')
  const picked = await week()
  const left = await run(`document.querySelectorAll('.cook__ideas .cook__row').length`)

  await go('/')
  await waitFor(TODAY_READY, 'приёмы на «Сегодня» в демо')
  await tapChip('Плов')
  await sleep(900)
  await go('/shopping?v=cook')
  await waitFor(COOK_READY, '«Что приготовить» после записи плова')
  const eaten = await week()
  const empty = await run(`document.querySelector('.cook__ideas .stub')?.textContent.trim() ?? ''`)
  check(
    '«На эту неделю»: плов с порциями переживает перезагрузку, записали в еду — ушёл сам; давних больше нет — так и сказано — Р-81',
    JSON.stringify(picked) === JSON.stringify(['Куриный суп: 4 порции', 'Плов: 2 порции']) &&
      left === 0 &&
      JSON.stringify(eaten) === JSON.stringify(['Куриный суп: 4 порции']) &&
      empty === 'Пока нечего предложить: давних блюд нет',
    `${JSON.stringify(picked)} → ${JSON.stringify(eaten)}; ${empty}`,
  )

  await act(`set(document.querySelector('.cook .search'), 'гречк')`)
  await sleep(400)
  const found = line(await screen(), 'Найдено')
  await act(`${rowOfIdea('Гречка')}?.querySelector('.cook__pick').click()`)
  await waitFor(`document.querySelectorAll('.cook__week .cook__row').length === 2`, 'гречка в списке недели')
  const searched = await week()
  await act(`document.querySelector('[aria-label="Убрать: Гречка"]')?.click()`)
  await waitFor(`document.querySelectorAll('.cook__week .cook__row').length === 1`, 'список недели без гречки')
  const dropped = await week()
  check(
    'своё блюдо — поиском в список недели, «Убрать» — из него — Р-81',
    found.startsWith('Найдено 1 из ') &&
      /^Гречка: \d+ порци/.test(searched?.[1] ?? '') &&
      JSON.stringify(dropped) === JSON.stringify(['Куриный суп: 4 порции']),
    `${found}; ${JSON.stringify(searched)} → ${JSON.stringify(dropped)}`,
  )
}

/**
 * «Покупки» на выбранное (Р-82) на демо: к куриному супу на неделю ставятся борщ
 * и котлета без состава — список ровно на порции, «+» его пересчитывает, котлета
 * названа и ведёт на «Блюда»; «куплено» — общее с «Как обычно». Суп записали
 * в еду, остальное убрали — открыт «Как обычно» и ссылка «Выбрать блюда на неделю».
 */
async function pickedScenario() {
  const COOK_READY = `document.querySelector('.cook .search') !== null`
  const PICKED_READY = `document.querySelector('.shop-pick') !== null && document.querySelector('.shop-item') !== null`
  const picks = () => run(`[...document.querySelectorAll('.shop-pick__text')].map((el) => el.textContent.replace(/\\u00A0/g, ' '))`)
  const rowOf = (name) => `[...document.querySelectorAll('.shop-item')]
    .find((el) => el.querySelector('.shop-item__text').firstChild.textContent === ${JSON.stringify(name)})`
  const quantity = (name) => run(`${rowOf(name)}?.querySelector('.shop-item__qty')?.textContent.trim() ?? ''`)
  /** Порции строки «Борщ — 1,5 порции» числом. */
  const count = (text) => Number(/— ([\d,]+) порци/.exec(text ?? '')?.[1].replace(',', '.'))
  /** Граммы продукта на столько порций — вверх до десяти. */
  const grams = (perPortion, portions) => `${Math.ceil((perPortion * portions) / 10) * 10} г`

  await go('/shopping?v=cook')
  await waitFor(COOK_READY, '«Что приготовить» перед выбором')
  for (const [at, name] of ['Борщ', 'Котлета'].entries()) {
    await act(`set(document.querySelector('.cook .search'), ${JSON.stringify(name)})`)
    await sleep(400)
    await act(`document.querySelector('[aria-label=${JSON.stringify(`На эту неделю: ${name}`)}]')?.click()`)
    await waitFor(`document.querySelectorAll('.cook__week .cook__row').length === ${at + 2}`, `${name} в списке недели`)
  }
  await act(`byText('.shop-views .chip', 'Покупки')?.click()`)
  await waitFor(PICKED_READY, '«На выбранное» на «Покупках»')

  const kinds = await run(`[...document.querySelectorAll('.shop-kinds .chip')].map((el) => [el.textContent.trim(), el.getAttribute('aria-pressed')])`)
  const periods = await run(`document.querySelector('[aria-label="На сколько дней"]') !== null`)
  const before = await picks()
  const left = await run(`[...document.querySelectorAll('.shop-picks .shop__dish')].map((el) => el.textContent.trim())`)
  const beet = await quantity('Свёкла')
  const potato = await quantity('Картофель')
  await act(`const plus = document.querySelector('[aria-label="Борщ: больше на половину"]'); plus?.click(); plus?.click()`)
  await sleep(700)
  const after = await picks()
  const beetAfter = await quantity('Свёкла')
  const was = count(before?.[1])
  check(
    'демо: выбраны суп и борщ — «Покупки» открыты на «На выбранное» без чипов периода: порции × состав, «+» пересчитывает, котлета без состава названа — Р-82',
    JSON.stringify(kinds) === JSON.stringify([['На выбранное', 'true'], ['Как обычно', 'false']]) &&
      periods === false &&
      before?.length === 2 &&
      before[0] === 'Куриный суп — 4 порции' &&
      before[1].startsWith('Борщ — ') &&
      JSON.stringify(left) === JSON.stringify(['Котлета — нет состава, не в списке']) &&
      beet === grams(60, was) &&
      potato === `${Math.ceil((80 * 4 + 60 * was) / 10) * 10} г` &&
      count(after?.[1]) === was + 1 &&
      beetAfter === grams(60, was + 1),
    `${JSON.stringify(kinds)}; ${JSON.stringify(before)} → ${JSON.stringify(after)}; свёкла ${beet} → ${beetAfter}, картофель ${potato}; ${JSON.stringify(left)}`,
  )

  const fit = await atWidths([320, 360], fitOf('.shop-views .chip, .shop-kinds .chip, .shop-pick__text, .shop-pick button, .shop-picks .shop__dish, .shop-item button'))
  check(
    'на 320 и 360 «На выбранное» вбок не листается, надписи целиком, кнопки от 44 — Р-82',
    fit.every(({ seen }) => fits(seen)),
    JSON.stringify(fit),
  )

  await act(`
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.smokeShared = text } }, configurable: true })
  `)
  await act(`${rowOf('Картофель')}?.querySelector('.check-btn').click()`)
  await sleep(400)
  await act(`byText('button', 'Поделиться')?.click()`)
  await sleep(400)
  const shared = String(await run('window.smokeShared ?? ""')).split('\n')
  await act(`byText('.shop-kinds .chip', 'Как обычно')?.click()`)
  await waitFor(`document.querySelector('.shop__basis') !== null`, '«Как обычно» из «На выбранное»')
  const usualHash = await run('location.hash')
  const done = await run(`${rowOf('Картофель')}?.classList.contains('shop-item--done') ?? null`)
  await run('history.back()')
  await waitFor(PICKED_READY, '«Назад» — к «На выбранное»')
  await act(`byText('button', 'Новый список')?.click()`)
  await sleep(400)
  const cleared = await run(`document.querySelectorAll('.shop-item--done').length`)
  check(
    '«Поделиться» — «Покупки: Куриный суп, Борщ» без купленного; куплено в одном виде — отмечено и в другом; «Назад» держит вид — Р-82',
    shared[0] === 'Покупки: Куриный суп, Борщ' &&
      shared.includes(`— Свёкла ${beetAfter}`) &&
      !shared.some((row) => row.startsWith('— Картофель')) &&
      usualHash === '#/shopping?v=usual' &&
      done === true &&
      cleared === 0,
    `${JSON.stringify(shared.slice(0, 4))}; ${usualHash}; картофель куплен: ${done}; после «Новый список» ${cleared}`,
  )

  await act(`document.querySelector('.shop-picks .shop__dish')?.click()`)
  await sleep(900)
  const dishHash = decodeURIComponent(String(await run('location.hash')))

  await go('/shopping?v=cook')
  await waitFor(COOK_READY, '«Что приготовить» перед «Убрать»')
  await act(`document.querySelector('[aria-label="Убрать: Борщ"]')?.click()`)
  await waitFor(`document.querySelectorAll('.cook__week .cook__row').length === 2`, 'список недели без борща')
  await go('/shopping')
  await waitFor(PICKED_READY, '«На выбранное» без борща')
  const stays = await picks()
  await go('/')
  await waitFor(TODAY_READY, 'приёмы на «Сегодня» в демо')
  await tapChip('Куриный суп')
  await sleep(900)
  await go('/shopping')
  await waitFor(`document.querySelector('.shop-picks .shop__dish') !== null`, '«На выбранное» с одной котлетой')
  const noProducts = await run(`document.querySelector('.shop-pick') === null && document.querySelector('.shop-item') === null`)
  await go('/shopping?v=cook')
  await waitFor(COOK_READY, '«Что приготовить» перед последним «Убрать»')
  await act(`document.querySelector('[aria-label="Убрать: Котлета"]')?.click()`)
  await waitFor(`document.querySelector('.cook__week') === null`, 'пустой список недели')
  await go('/shopping')
  await waitFor(`document.querySelector('.shop__basis') !== null`, '«Как обычно» без выбранного')
  const last = await run(`({
    kinds: document.querySelector('.shop-kinds') !== null,
    periods: document.querySelectorAll('[aria-label="На сколько дней"] .chip').length,
    choose: document.querySelector('.shop__choose')?.textContent.trim() ?? '',
    to: document.querySelector('.shop__choose')?.getAttribute('href') ?? '',
  })`)
  check(
    'блюдо без состава — тап ведёт к нему; съели суп — ушёл из «На выбранное»; не осталось ничего — «Как обычно» и «Выбрать блюда на неделю» — Р-82',
    dishHash === '#/dishes?q=Котлета' &&
      JSON.stringify(stays) === JSON.stringify(['Куриный суп — 4 порции']) &&
      noProducts === true &&
      last?.kinds === false &&
      last.periods === 3 &&
      last.choose === 'Выбрать блюда на неделю' &&
      last.to.endsWith('/shopping?v=cook'),
    `${dishHash}; ${JSON.stringify(stays)}; без продуктов: ${noProducts}; ${JSON.stringify(last)}`,
  )
}

/**
 * «Спросить ИИ» (Я-50 «FamilyCore») на демо: значок с искрами в шапке
 * «Сегодня» ведёт на `#/ai`; три вопроса «Трапезы» и «Свой вопрос», чипы
 * периода; «Собираю записи…» сменяется размером текста, «Скопировать» активна.
 * Вопросы открываются с месяцем, выбранное руками остаётся (Р-87);
 * «Что изменилось» за 7 дней: в тексте — вопрос и таблица недель (Р-83).
 */
async function askScenario() {
  await go('/')
  await waitFor(TODAY_READY, 'приёмы на «Сегодня» в демо')
  await act(`document.querySelector('.screen-head__tools a[aria-label="Спросить ИИ"]')?.click()`)
  await waitFor(`location.hash === '#/ai'`, 'экран «Спросить ИИ»')
  await waitFor(`/знак/.test(document.querySelector('#root')?.textContent ?? '')`, 'размер текста на «Спросить ИИ»')
  const ask = await screen()
  const chips = await run(`[...document.querySelectorAll('.chips[aria-label] .chip')].map((el) => [el.closest('.chips').getAttribute('aria-label'), el.textContent.trim()])`)
  const copy = await act(`return byText('button', 'Скопировать')?.disabled ?? null`)
  const questions = chips?.filter(([group]) => group === 'Вопрос').map(([, label]) => label) ?? []
  const spans = chips?.filter(([group]) => group === 'Период').map(([, label]) => label) ?? []
  const tapChoice = (group, label) =>
    act(`[...document.querySelectorAll('.chips[aria-label="${group}"] .chip')].find((el) => el.textContent.trim() === ${JSON.stringify(label)})?.click()`)
  const chosenSpan = () => run(`document.querySelector('.chips[aria-label="Период"] [aria-checked="true"]')?.textContent.trim() ?? ''`)
  const opensWith = []
  for (const label of questions.slice(0, 3)) {
    await tapChoice('Вопрос', label)
    await sleep(200)
    opensWith.push(await chosenSpan())
  }
  check(
    'демо: готовые вопросы открываются с «Месяцем» — Р-87',
    JSON.stringify(opensWith) === JSON.stringify(['Месяц', 'Месяц', 'Месяц']),
    JSON.stringify(opensWith),
  )
  check(
    'демо: значок «Спросить ИИ» ведёт на #/ai — вопросы «Трапезы», чипы периода, размер текста, «Скопировать» активна — Я-50 «FamilyCore»',
    JSON.stringify(questions) === JSON.stringify(['Покупки на неделю', 'Разбор питания', 'Что изменилось', 'Свой вопрос']) &&
      JSON.stringify(spans) === JSON.stringify(['7 дней', 'Месяц', 'Квартал']) &&
      !chips?.some(([group]) => group === 'Разделы') &&
      !has(ask, 'Собираю записи') &&
      /знак/.test(ask) &&
      copy === false,
    `${JSON.stringify(questions)}; ${JSON.stringify(spans)}; ${line(ask, 'знак')}; «Скопировать» неактивна: ${copy}`,
  )

  // Демо — пять недель до сегодня: за 7 дней таблица — вся история, а дни — только периода.
  // Период — руками и до смены вопроса: он остаётся, а подходящий назван.
  await tapChoice('Вопрос', 'Разбор питания')
  await sleep(200)
  await tapChoice('Период', '7 дней')
  await sleep(200)
  await tapChoice('Вопрос', 'Что изменилось')
  await sleep(500)
  const byHand = await chosenSpan()
  const fitsText = line((await screen()).replace(/ /g, ' '), 'К этому вопросу подходит')
  check(
    'демо: период, выбранный руками, остаётся при смене вопроса — «К этому вопросу подходит: Месяц» — Р-87',
    byHand === '7 дней' && fitsText.includes('К этому вопросу подходит: Месяц'),
    `${byHand}; «${fitsText}»`,
  )
  await unfold('Показать текст')
  const text = await run(`document.querySelector('pre.prompt')?.textContent.replace(/\\u00A0/g, ' ') ?? ''`)
  const weeks = text.split('\n').filter((each) => /^\| \d/.test(each))
  const dayLines = text.split('\n').filter((each) => /^- \d\d\.\d\d, /.test(each))
  check(
    'демо: «Что изменилось» за 7 дней — недели таблицей шире периода, дни в норме калорий, у дней — калории с основанием — Р-83',
    text.startsWith('Сравни недели') &&
      weeks.length >= 5 &&
      weeks.at(-1).includes(', идёт') &&
      weeks.some((each) => / \| в норме \d /.test(each)) &&
      text.includes('таблица шире выбранного периода') &&
      dayLines.length === 7 &&
      dayLines.every((each) => /ккал по \d+ из \d+ запис/.test(each)),
    `недель ${weeks.length}, дней ${dayLines.length}; ${weeks.at(-2)}; ${dayLines[0]}`,
  )
}

/**
 * Справка (Этап 5): «?» в шапке «Сегодня», вопросы свёрнуты, ответы
 * называют числа тех констант, по которым работает код.
 */
async function helpScenario() {
  await go('/')
  await act(`document.querySelector('.screen-head__tools a[aria-label="Справка"]')?.click()`)
  await sleep(900)
  const hash = await run('location.hash')
  const folded = await run(`[...document.querySelectorAll('.fold__btn')].every((el) => el.getAttribute('aria-expanded') === 'false')`)
  const questions = await run(`document.querySelectorAll('.fold__btn').length`)
  await unfoldAll()
  const text = (await screen()).replace(/ /g, ' ')
  const hours = /\{ lunch: (\d+), dinner: (\d+) \}/.exec(constant('src/modules/food/meals.ts', 'DEFAULT_MEAL_HOURS'))
  const windowHours = /\{ from: (\d+), to: (\d+) \}/.exec(constant('src/shared/notify.ts', 'DEFAULT_WINDOW'))
  const expected = [
    `завтрак до ${hours?.[1].padStart(2, '0')}:00, обед до ${hours?.[2].padStart(2, '0')}:00`,
    `до ${constant('src/modules/food/picker.ts', 'FREQUENT_MAX')} блюд`,
    `последних ${constant('src/modules/food/usual.ts', 'USUAL_MEALS')} таких приёмов`,
    `с ${constant('src/modules/food/norms.ts', 'NORM_MIN_WEEKS')} недель в счёт`,
    `последние ${constant('src/modules/food/norms.ts', 'NORM_BARS_WEEKS')} недель в счёт`,
    `за последние ${constant('src/modules/food/cook.ts', 'COOK_GAP_DAYS')} дней с записями — ни разу`,
    `с ${windowHours?.[1]} до ${windowHours?.[2]} по часам устройства`,
  ]
  const missing = expected.filter((part) => !text.includes(part))
  check(
    'справка — «?» в шапке «Сегодня», вопросы свёрнуты; числа — из констант кода',
    hash === '#/help' && folded === true && questions > 0 && missing.length === 0,
    `${hash}; вопросов ${questions}; нет: ${JSON.stringify(missing)}`,
  )
  check(
    'в справке есть вопрос о рецепте и сказано, что ккал из него не считаются — Р-39',
    has(text, 'Рецепт блюда') && has(text, 'калорийность из рецепта не считает'),
    line(text, 'Рецепт блюда'),
  )

  // ─ «Что нового»: копия, обновившаяся с версии без окна, — ключа нет, база
  // не пуста. Блок из прогона «Делу Время» с d86f0aa; ключ снимается прямо
  // в базе прогона — приложение само его не снимает никогда.
  await run(`new Promise((done, fail) => {
    const request = indexedDB.open('trapeza')
    request.onerror = () => fail(request.error)
    request.onsuccess = () => {
      const tx = request.result.transaction('settings', 'readwrite')
      tx.objectStore('settings').delete('seenChanges')
      tx.oncomplete = () => { request.result.close(); done(true) }
      tx.onerror = () => fail(tx.error)
    }
  })`)
  await go('/')
  await reload(
    `${TODAY_READY} && document.querySelector('#root').innerText.toLowerCase().includes('что нового')`,
    '«Что нового» на копии без прочитанного',
  )
  const news = await screen()
  await act(`byText('button', 'Понятно')?.click()`)
  await sleep(500)
  await reload()
  await settle()
  const newsAfter = await screen()
  check(
    '«Что нового» — последняя запись на копии без прочитанного; «Понятно» убирает и после перезапуска',
    has(news, 'Что нового') && has(news, LATEST_CHANGE) && !has(news, PREVIOUS_CHANGE) && !has(newsAfter, LATEST_CHANGE),
    line(news, LATEST_CHANGE.slice(0, 20)),
  )
}

/** Скачанный markdown: имя и текст; файла нет — пусто. */
const mdFile = () => {
  const name = readdirSync(profile).find((each) => /^trapeza-\d{4}-\d{2}-\d{2}\.md$/.test(each))
  return { name, text: name ? readFileSync(join(profile, name), 'utf8') : '' }
}
const clearMd = () => {
  for (const name of readdirSync(profile)) if (/^trapeza-.*\.md$/.test(name)) rmSync(join(profile, name))
}

/**
 * Markdown (Этап 5, Р-34): файлом из «Настроек» — шапка «Трапезы», раздел
 * еды по месяцам, дням и приёмам; период на выбор называется в шапке и
 * отбирает дни; чипов разделов нет, пока вид один. Данные — после
 * `weekScenario`: 21 февраля, суббота, в обеде Торт ×2 и Кисель.
 */
async function markdownScenario() {
  clearMd()
  await go('/settings')
  await unfold('Экспорт и импорт')
  await unfold('Markdown для чтения')
  const chipsShown = await run(`document.querySelectorAll('[aria-label="Разделы markdown"]').length`)
  await act(`byText('button', 'Сохранить markdown')?.click()`)
  await sleep(1500)
  const note = await screen()
  const all = mdFile()
  const lines = all.text.split('\n')
  const at = lines.indexOf('- 21.02, сб — 3 порции · 80 ккал по 1 из 2 записей')
  check(
    'markdown файлом: шапка «Трапезы», недели таблицей, месяцы, день с порциями и калориями, приёмы подпунктами; разделов на выбор нет — Р-34, Р-83',
    has(note, 'Markdown сохранён') &&
      all.text.startsWith('# Трапеза\n') &&
      all.text.includes('\n## Еда\n') &&
      all.text.includes('\n### Февраль 2026\n') &&
      all.text.indexOf('\n### По неделям\n') < all.text.indexOf('\n### Февраль 2026\n') &&
      lines.some((each) => each.startsWith('| 16–22 февраля 2026 | 7 из 7 | 80 ккал по ')) &&
      at > 0 &&
      lines[at + 1] === '  - Обед: Торт ×2, Кисель' &&
      !all.text.includes('Период:') &&
      chipsShown === 0,
    all.name ? `${all.name}; ${all.text.length} знаков; «${lines[at] ?? ''}» / «${lines[at + 1] ?? ''}»; чипов ${chipsShown}` : 'файла нет',
  )

  clearMd()
  await act(`
    const field = document.querySelector('select[name=md-period]');
    set(field, 'm:2026-03');
    field.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`byText('button', 'Сохранить markdown')?.click()`)
  await sleep(1500)
  const march = mdFile()
  check(
    'markdown за месяц: период назван в шапке, другие месяцы не попали',
    march.text.includes('\nПериод: март 2026.') &&
      march.text.includes('\n### Март 2026\n') &&
      !march.text.includes('Февраль') &&
      !march.text.includes('Сентябрь'),
    march.name ? `${march.name}; ${march.text.length} знаков` : 'файла нет',
  )
}

/**
 * Запись с опечаткой в годе (Р-95): 1 декабря 0202. «Неделя» и «Месяц»
 * открываются, выгрузка «За всё время» готова сразу и пустых недель не
 * перечисляет, запись удаляется со своего дня. Блюдо — от `weekScenario`.
 */
async function typoYearScenario() {
  const typo = eaten('TYPO', '0202-12-01', 'lunch', 'кисель', { updatedAt: new Date().toISOString() })
  await inBase('trapeza', 'intake', `store.put(${JSON.stringify(typo)})`)
  await go('/')
  await reload()

  await go('/week')
  await unfold('Нормы')
  const week = await screen()
  await go(`/week?m=${localMonth()}`)
  const month = await screen()
  check(
    'запись 0202 года в базе: «Неделя» с историей нормы и «Месяц» открыты — Р-95',
    has(week, 'Учёт в ') && has(week, 'Сладкое') && has(month, 'Учёт в '),
    `${line(week, 'Учёт в ')}; ${line(week, 'Сладкое')}; ${line(month, 'Учёт в ')}`,
  )

  clearMd()
  await go('/settings')
  await unfold('Экспорт и импорт')
  await unfold('Markdown для чтения')
  const periods = await run(`[...document.querySelectorAll('select[name=md-period] option')].map((el) => el.value)`)
  await act(`byText('button', 'Сохранить markdown')?.click()`)
  await sleep(1500)
  const all = mdFile()
  const rows = all.text.split('\n').filter((each) => each.startsWith('| '))
  const gap = rows.find((each) => each.startsWith('| 6 декабря 0202 – ')) ?? ''
  check(
    'выгрузка «За всё время» с 0202 годом — сразу; пустые недели одной строкой; в периодах — только месяцы с записями — Р-95',
    /, \d+ недел[ияь] \| записей нет \|/.test(gap) &&
      rows.length < 100 &&
      all.text.includes('\n### Декабрь 0202\n') &&
      periods.includes('y:0202') &&
      periods.includes('m:0202-12') &&
      periods.length < 20,
    all.name ? `${all.text.length} знаков, строк ${rows.length}; «${gap}»; периодов ${periods.length}` : 'файла нет',
  )
  clearMd()

  await go(`/?day=${typo.date}`)
  const day = await screen()
  await editRecord('Кисель')
  await pressButton('Удалить')
  const [lying] = (await baseRows('intake')).filter((each) => each.id === typo.id)
  check(
    'запись 0202 года удаляется со своего дня — Р-95',
    has(day, '1 декабря 0202') && lying?.deleted === true,
    `${line(day, '0202')}; удалена: ${lying?.deleted}`,
  )
  await go('/')
}

/**
 * Лента (Этап 5, Р-33): вход ⌕ с «Сегодня», строка на день, поиск по
 * категории и дате словами, тап — день на «Сегодня»; месяцы длинного
 * списка свёрнуты, поиск их раскрывает. Данные — после `weekScenario`:
 * 21 февраля в обеде Кисель и Торт в две порции.
 */
async function feedScenario() {
  await go('/')
  await act(`document.querySelector('.screen-head__tools a[aria-label="Лента и поиск"]')?.click()`)
  await sleep(900)
  const hash = await run('location.hash')
  const opened = (await screen()).replace(/ /g, ' ')
  const heads = await run(`[...document.querySelectorAll('.month-group .fold__btn')].map((el) => [el.textContent.trim(), el.getAttribute('aria-expanded')])`)
  check(
    'лента — ⌕ в шапке «Сегодня»; счёт днями; свежий месяц развёрнут, старые свёрнуты — Р-33',
    hash === '#/feed' &&
      /(?:^|\n)\d+ (день|дня|дней)(?:\n|$)/.test(opened) &&
      heads?.[0]?.[1] === 'true' &&
      heads.slice(1).length > 0 &&
      heads.slice(1).every(([, expanded]) => expanded === 'false'),
    `${hash}; ${JSON.stringify(heads)}`,
  )

  await act(`set(document.querySelector('input[name="search"]'), 'сладости 21 февраля')`)
  await sleep(600)
  const searched = (await screen()).replace(/ /g, ' ')
  const row = await run(`(() => {
    const rows = [...document.querySelectorAll('.feed__row')]
    const one = rows[0]
    return {
      count: rows.length,
      href: one?.getAttribute('href'),
      title: one?.querySelector('.feed__title')?.textContent.trim(),
      detail: one?.querySelector('.feed__detail')?.textContent.trim(),
      kind: document.querySelectorAll('.feed__kind').length,
    }
  })()`)
  check(
    'поиск по категории и дате словами: один день; строка — приёмы с порциями, порции и ккал с основанием',
    row?.count === 1 &&
      /(?:^|\n)Показано 1 из \d+ дн(я|ей)(?:\n|$)/.test(searched) &&
      row.href === '#/?day=2026-02-21' &&
      row.title === 'Обед: Торт ×2, Кисель' &&
      row.detail === '3 порции · 80 ккал по 1 из 2 записей' &&
      row.kind === 0,
    `${line(searched, 'Показано')}; ${JSON.stringify(row)}`,
  )

  await act(`document.querySelector('.feed__row')?.click()`)
  await sleep(900)
  const day = await screen()
  check(
    'тап по строке ленты — этот день на «Сегодня»',
    (await run('location.hash')) === '#/?day=2026-02-21' && has(day, '21 февраля 2026') && has(day, 'Торт · 2 порции'),
    `${await run('location.hash')}; ${line(day, 'Торт')}`,
  )

  await go('/feed')
  const today = await run(`document.querySelector('.feed__row')?.getAttribute('href')`)
  check('сегодняшний день в ленте ведёт на «Сегодня» без параметра', today === '#/', String(today))
}

/** Строка после записи — ровно её текст. */
const status = () => run(`document.querySelector('[role="status"]')?.textContent.trim() ?? ''`)

/** Кнопка с текстом внутри приёма. */
const inMeal = (meal) => `[...document.querySelectorAll('.meal')]
  .find((el) => el.querySelector('.fold__btn')?.textContent.trim() === ${JSON.stringify(meal)})
  ?.querySelectorAll('button')`
const clickInMeal = (meal, label) =>
  act(`[...(${inMeal(meal)} ?? [])].find((el) => el.textContent.trim() === ${JSON.stringify(label)})?.click()`)
const buttonsInMeal = (meal) => run(`[...(${inMeal(meal)} ?? [])].map((el) => el.textContent.trim())`)
/** Итог у заголовка приёма: «· 1 блюдо», «· не было — не успел». */
const mealSummary = (meal) =>
  run(`[...document.querySelectorAll('.meal')]
    .find((el) => el.querySelector('.fold__btn')?.textContent.trim() === ${JSON.stringify(meal)})
    ?.querySelector('.fold__summary')?.textContent.trim() ?? ''`)

/** Открывает приём на прошлом дне, если его список закрыт. */
async function openMeal(meal) {
  const opened = await run(`[...document.querySelectorAll('.meal')]
    .find((el) => el.querySelector('.fold__btn')?.textContent.trim() === ${JSON.stringify(meal)})
    ?.querySelector('.meal__pick') != null`)
  if (!opened) await act(`byText('button', ${JSON.stringify(meal)})?.click()`)
  await sleep(400)
}

/**
 * Повтор приёма (Этап 4): шаблоны приёма и дня (Р-28), «Как обычно?» (Р-29). Последним; шаблоны — на днях
 * апреля, где других записей нет: счётчики прежних проверок не сдвигаются.
 */
async function repeatScenario() {
  // ─ Шаблон приёма и дня из записанного: 6 апреля — завтрак из щей и
  // компота, обед — борщ.
  await go('/?day=2026-04-06')
  await openMeal('Завтрак')
  await tapChip('Щи')
  await sleep(500)
  await tapChip('Компот')
  await sleep(500)
  await openMeal('Обед')
  await tapChip('Борщ')
  await sleep(700)

  await clickInMeal('Завтрак', 'Сохранить как шаблон')
  await sleep(300)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(700)
  const savedMeal = await status()
  check(
    'шаблон приёма сохраняется из записанного, названием по умолчанию — Р-28',
    savedMeal === 'Шаблон сохранён — «Обычный завтрак»: Щи, Компот',
    savedMeal,
  )
  await act(`byText('button', 'Сохранить день как шаблон')?.click()`)
  await sleep(300)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(700)
  const savedDay = await status()
  check('шаблон дня сохраняется из всех приёмов дня — Р-28', savedDay === 'Шаблон сохранён — «Обычный день»: 3 блюда', savedDay)

  await clickInMeal('Завтрак', 'Сохранить как шаблон')
  await sleep(300)
  const replace = await run(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Заменить состав')`)
  check('то же название того же приёма — «Заменить состав», а не второй шаблон', replace === true)
  await act(`byText('button', 'Отмена')?.click()`)
  await sleep(300)

  // ─ Применение на прошлом дне: 7 апреля пусто.
  await go('/?day=2026-04-07')
  const offered = await run(`[...document.querySelectorAll('.day-templates button')].map((el) => el.textContent.trim())`)
  const breakfastButtons = await buttonsInMeal('Завтрак')
  check(
    'на прошлом дне — шаблон дня целиком и шаблон приёма у своего приёма',
    JSON.stringify(offered) === JSON.stringify(['День по шаблону «Обычный день»: завтрак, обед']) &&
      breakfastButtons?.includes('«Обычный завтрак»: Щи, Компот') &&
      !(await buttonsInMeal('Обед'))?.some((text) => text.startsWith('«Обычный завтрак»')),
    `${JSON.stringify(offered)}; завтрак ${JSON.stringify(breakfastButtons)}`,
  )
  await clickInMeal('Завтрак', '«Обычный завтрак»: Щи, Компот')
  await sleep(800)
  const afterMeal = await run(`[...document.querySelectorAll('.day-templates button')].map((el) => el.textContent.trim())`)
  check(
    'шаблон приёма ставит блюда одним тапом; шаблон дня больше не зовёт записанное — без дублей',
    (await status()) === 'Завтрак — «Обычный завтрак»: Щи, Компот' &&
      JSON.stringify(afterMeal) === JSON.stringify(['День по шаблону «Обычный день»: обед']) &&
      !(await buttonsInMeal('Завтрак'))?.some((text) => text.startsWith('«Обычный завтрак»')),
    `${await status()}; ${JSON.stringify(afterMeal)}`,
  )
  await act(`document.querySelector('.day-templates button')?.click()`)
  await sleep(800)
  const dayApplied = await status()
  const records = await run(`[...document.querySelectorAll('.meal__records')].map((el) => el.innerText.replace(/\\s+/g, ' ').trim())`)
  check(
    'шаблон дня дописывает недостающее и уходит',
    dayApplied === '«Обычный день»: 1 блюдо — обед' &&
      JSON.stringify(records) === JSON.stringify(['Щи Компот', 'Борщ']) &&
      (await run(`document.querySelectorAll('.day-templates button').length`)) === 0,
    `${dayApplied}; ${JSON.stringify(records)}`,
  )

  // ─ Сегодня шаблон дня пишет только начавшиеся приёмы (Р-28). В текущем
  // приёме уже стоят щи и компот из первого сценария; обед шаблона — борщ.
  const hour = new Date().getHours()
  const current = hour < 13 ? 'breakfast' : hour < 18 ? 'lunch' : 'dinner'
  await go('/')
  const todayOffer = await run(`[...document.querySelectorAll('.day-templates button')].map((el) => el.textContent.trim())`)
  const expected = current === 'breakfast' ? [] : ['День по шаблону «Обычный день»: завтрак, обед']
  check(
    'сегодня шаблон дня не зовёт не начавшиеся приёмы',
    JSON.stringify(todayOffer) === JSON.stringify(expected),
    `приём ${current}; ${JSON.stringify(todayOffer)}`,
  )

  // ─ «Блюда»: шаблоны по видам, с составом.
  await go('/dishes?v=templates')
  const templates = await screen()
  check(
    '«Блюда» → «Шаблоны»: шаблоны дня и приёмов с составом',
    has(templates, 'Шаблоны дня') &&
      line(templates, 'Обычный день ·').trim() === 'Обычный день · Завтрак: Щи, Компот · Обед: Борщ' &&
      line(templates, 'Обычный завтрак ·').trim() === 'Обычный завтрак · Щи, Компот',
    `${line(templates, 'Обычный день ·')}; ${line(templates, 'Обычный завтрак ·')}`,
  )

  await quietScenario()

  // ─ «Как обычно?» (Р-29) — на сегодняшнем дне, о вчерашнем. Вчера по часам
  // этого компьютера записей нет, а позавчера кладётся перекус: без него это
  // был бы перерыв, и вопросов не было бы (Р-80). Завтрак — шаблон приёма,
  // обед — приём из шаблона дня, ужин — обычные блюда: торт из недель «Недели».
  await go(`/?day=${await daysAgo(2)}`)
  await openMeal('Перекус')
  await tapChip('Компот')
  await sleep(800)
  await go('/')
  const usualRows = await run(`[...document.querySelectorAll('.usual__row')].map((el) => [
    el.querySelector('.usual__what')?.textContent.trim(),
    el.querySelector('.usual__yes')?.textContent.trim(),
  ])`)
  const firstTwo = JSON.stringify((usualRows ?? []).slice(0, 2))
  check(
    '«Как обычно?»: вчерашние приёмы — шаблон приёма, приём из шаблона дня, обычные блюда с основанием — Р-29',
    firstTwo ===
      JSON.stringify([
        ['Вчера, завтрак — не записан', '«Обычный завтрак»: Щи, Компот'],
        ['Вчера, обед — не записан', '«Обычный день»: Борщ'],
      ]) &&
      usualRows?.[2]?.[0] === 'Вчера, ужин — не записан' &&
      /^Как обычно: Торт — по \d+ ужинам$/.test(usualRows?.[2]?.[1] ?? ''),
    JSON.stringify(usualRows),
  )

  // Сворачивание (Р-31, Р-32): развёрнут по умолчанию, у заголовка — сколько
  // приёмов ждут; свёрнутый прячет строки и остаётся свёрнутым после
  // перезагрузки; ключ — с сегодняшней датой, назавтра блок развёрнут.
  const usualHead = `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Как обычно?')`
  const usualState = () => run(`(() => {
    const button = ${usualHead}
    return {
      expanded: button?.getAttribute('aria-expanded'),
      summary: button?.parentElement.querySelector('.fold__summary')?.textContent.trim(),
      rows: document.querySelectorAll('.usual__row').length,
    }
  })()`)
  const openUsual = await usualState()
  await act(`${usualHead}?.click()`)
  await sleep(500)
  await open(APP)
  const foldedUsual = await usualState()
  const foldKeys = await run(`new Promise((done) => {
    const request = indexedDB.open('trapeza')
    request.onsuccess = () => {
      const get = request.result.transaction('settings').objectStore('settings').get('folds')
      get.onsuccess = () => { const value = get.result; request.result.close(); done(Object.keys((value && value.value) || value || {}).filter((key) => key.startsWith('today:usual'))) }
    }
  })`)
  const todayKey = await run(`(() => {
    const d = new Date(); const pad = (n) => String(n).padStart(2, '0')
    return 'today:usual:' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  })()`)
  const waiting = (count) => `· ${count} ${count % 10 === 1 && count % 100 !== 11 ? 'приём' : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'приёма' : 'приёмов'}`
  check(
    '«Как обычно?» развёрнут, у заголовка — число ждущих; свёрнутый — без строк, с тем же числом, до конца дня — Р-32',
    openUsual?.expanded === 'true' &&
      openUsual.rows > 0 &&
      openUsual.summary === waiting(openUsual.rows) &&
      foldedUsual?.expanded === 'false' &&
      foldedUsual.rows === 0 &&
      foldedUsual.summary === openUsual.summary &&
      JSON.stringify(foldKeys) === JSON.stringify([todayKey]),
    `${JSON.stringify(openUsual)} → ${JSON.stringify(foldedUsual)}; ключи ${JSON.stringify(foldKeys)}`,
  )
  await act(`${usualHead}?.click()`)
  await sleep(500)

  await writeAllScenario(usualRows ?? [])

  // Обычный день — четыре тапа: завтрак, обед, ужин «как обычно» и одно
  // отклонение тапом по блюду в открытом приёме.
  let taps = 0
  for (let n = 0; n < 3; n++) {
    await act(`document.querySelector('.usual__yes')?.click()`)
    taps += 1
    await sleep(800)
  }
  await act(`[...document.querySelectorAll('.meal__pick .chip')].find((el) => el.offsetParent !== null)?.click()`)
  taps += 1
  await sleep(800)
  const yesterday = await run(`(() => {
    const d = new Date(); d.setDate(d.getDate() - 1)
    const pad = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  })()`)
  const leftYesterday = await run(`[...document.querySelectorAll('.usual__what')].filter((el) => el.textContent.startsWith('Вчера')).length`)
  await go(`/?day=${yesterday}`)
  const filled = await run(`[...document.querySelectorAll('.meal')].slice(0, 3).map((el) => el.querySelector('.meal__records')?.innerText.replace(/\\s+/g, ' ').trim() ?? '')`)
  check(
    'обычный день — четыре тапа: три «как обычно» и одно отклонение',
    taps === 4 && leftYesterday === 0 && filled?.[0] === 'Щи Компот' && filled?.[1] === 'Борщ' && filled?.[2] === 'Торт',
    `тапов ${taps}; вчера осталось ${leftYesterday}; ${JSON.stringify(filled)}`,
  )

  // О сегодняшнем спрашивается только до текущего приёма (Р-29).
  await go('/')
  const expectedToday = ['breakfast', 'lunch', 'dinner']
    .slice(0, ['breakfast', 'lunch', 'dinner'].indexOf(current))
    .map((meal) => `Сегодня, ${{ breakfast: 'завтрак', lunch: 'обед', dinner: 'ужин' }[meal]} — не записан`)
  const todayRows = await run(`[...document.querySelectorAll('.usual__what')].map((el) => el.textContent.trim())`)
  check(
    'о сегодняшнем — только приёмы до текущего: текущий открыт сам',
    JSON.stringify(todayRows) === JSON.stringify(expectedToday),
    `приём ${current}; ${JSON.stringify(todayRows)}`,
  )

  // «Не было»: вчерашний ужин удалён — вопрос вернулся; отметка убирает его,
  // и после перезагрузки он не возвращается. Причина — по желанию: сразу
  // «Готово» с пустым полем (Р-59).
  await go(`/?day=${yesterday}`)
  await act(`document.querySelector('[aria-label="Поправить: Торт"]')?.click()`)
  await sleep(400)
  await act(`byText('button', 'Удалить')?.click()`)
  await sleep(800)
  await go('/')
  const dinnerRow = `[...document.querySelectorAll('.usual__row')].find((el) => el.querySelector('.usual__what')?.textContent.trim() === 'Вчера, ужин — не записан')`
  const asked = await run(`${dinnerRow} !== undefined`)
  await act(`[...(${dinnerRow}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'Не было')?.click()`)
  await sleep(400)
  const reasonField = await run(`${dinnerRow}?.querySelector('[name="skip-reason"]') != null`)
  await act(`[...(${dinnerRow}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'Готово')?.click()`)
  await sleep(800)
  const skipNote = await status()
  await open(APP)
  const afterSkip = await run(`${dinnerRow} !== undefined`)
  check(
    '«Не было» — поле причины по желанию, «Готово» без неё; приём уходит из вопроса и после перезагрузки — Р-29, Р-59',
    asked === true && reasonField === true && skipNote === 'Вчера, ужин — не было' && afterSkip === false,
    `спрошен ${asked}; поле причины ${reasonField}; «${skipNote}»; после перезагрузки ${afterSkip ? 'снова спрошен' : 'нет'}`,
  )

  // ─ Напоминание (Р-30). Фоновую проверку браузер вне установленного
  // приложения не даёт; «Проверить сейчас» — тот же расчёт, что у service
  // worker. Вчера завтрак и обед записаны, ужин — «Не было», сегодня записи
  // есть: напоминать не о чем. Без учёта «Не было» ужин был бы пропуском.
  await go('/settings')
  const granted = await grantNotifications()
  await unfold('Напоминания')
  await act(`byText('button', 'Проверить сейчас')?.click()`)
  await sleep(1500)
  const reminders = await screen()
  check(
    'напоминание: «Проверить сейчас» доходит; «Не было» — не пропуск, напоминать не о чем — Р-30',
    granted && line(reminders, 'Напоминать не о чем').trim().startsWith('Напоминать не о чем — пришло пустое уведомление'),
    line(reminders, 'Напоминать не о чем') || line(reminders, 'Уведомление'),
  )
}

/**
 * «Сегодня» после перерыва (Р-80). История есть — февраль и дальше, — а за
 * три прошлых дня по часам этого компьютера записей нет: сегодняшнее
 * очищается, и экран — тихий. Тап по блюду — снова обычный.
 */
async function quietScenario() {
  const meals = ['Завтрак', 'Обед', 'Ужин', 'Перекус']
  const summaries = async () => {
    const list = []
    for (const meal of meals) list.push(await mealSummary(meal))
    return list
  }
  const look = () => run(`({
    card: document.querySelector('.quiet p')?.textContent.trim() ?? '',
    links: [...document.querySelectorAll('.quiet a')].map((el) => [el.textContent.trim(), el.getAttribute('href')]),
    skips: [...document.querySelectorAll('.meal button')].filter((el) => el.textContent.trim() === 'Не было').length,
    picks: document.querySelectorAll('.meal__pick').length,
    asked: [...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim() === 'Как обычно?'),
  })`)

  await go('/')
  await act(`window.confirm = () => true`)
  for (const meal of meals) {
    await clickInMeal(meal, 'Очистить')
    await sleep(800)
  }
  await reload()
  await settle()
  const quiet = await look()
  const quietMeals = await summaries()
  const quietFit = await atWidths([320, 360], `(() => {
    const links = [...document.querySelectorAll('.quiet a')].map((el) => el.getBoundingClientRect().height)
    return { low: links.filter((height) => height < 44).length, ...(${fitOf('.quiet, .quiet p, .quiet a, .meal > .fold__head > *')}) }
  })()`)
  check(
    'после перерыва «Сегодня» тихое: карточка с «Что приготовить», «Покупками» и «Кафе», ни «Как обычно?», ни «не записан», ни «Не было»; текущий приём открыт — Р-80, Р-81',
    quiet?.card === 'Начать можно с любого приёма — прошлые дни заполнять не нужно.' &&
      JSON.stringify(quiet.links) === JSON.stringify([['Что приготовить', '#/shopping?v=cook'], ['Покупки', '#/shopping'], ['Кафе', '#/dishes?v=cafe']]) &&
      quiet.skips === 0 &&
      quiet.picks === 1 &&
      quiet.asked === false &&
      JSON.stringify([...quietMeals].sort()) === JSON.stringify(['', '', '', '· сейчас']),
    `${JSON.stringify(quiet)}; ${JSON.stringify(quietMeals)}`,
  )
  check(
    'тихая карточка на 320 и 360: надписи целиком, касания от 44, вбок не листается — Р-80',
    quietFit.every(({ seen }) => seen?.low === 0 && fits(seen)),
    JSON.stringify(quietFit),
  )

  // Прошлый день, открытый руками, — как всегда.
  await go(`/?day=${await daysAgo(1)}`)
  const past = await look()
  const pastMeals = await summaries()
  await go('/')

  // Те же щи и компот, что стояли сегодня до очистки.
  await tapChip('Щи')
  await sleep(800)
  const back = await look()
  const backMeals = await summaries()
  await tapChip('Компот')
  await sleep(800)
  check(
    'один тап по блюду — карточки нет, экран обычный, о прошлых днях не спрашивают; прошлый день и до того был обычным, с «Не было» — Р-80',
    back?.card === '' &&
      back.asked === false &&
      backMeals.filter((each) => each === '· не записан').length === 3 &&
      backMeals.includes('· 1 блюдо · сейчас') &&
      past?.card === '' &&
      past.skips === 3 &&
      pastMeals.every((each) => each === '· не записан'),
    `${JSON.stringify(back)}; ${JSON.stringify(backMeals)}; вчера ${JSON.stringify(past)}, ${JSON.stringify(pastMeals)}`,
  )
}

/**
 * «Записать все» (Р-80): двойным тапом, каждому приёму — то, что на его
 * кнопке. Записанное тут же и стирается: дальше те же приёмы — по одному.
 * `rows` — строки «Как обычно?»: что спрошено и что на кнопке.
 */
async function writeAllScenario(rows) {
  const label = `Записать все ${rows.length}`
  const fit = await atWidths([320, 360], fitOf('.usual__row, .usual__row button, .usual__all'))
  await act(`
    const all = byText('button', ${JSON.stringify(label)})
    all?.click()
    all?.click()
  `)
  await sleep(1200)
  const note = await status()
  const left = await run(`document.querySelectorAll('.usual__row, .usual__all').length`)
  const yesterday = await daysAgo(1)
  await go(`/?day=${yesterday}`)
  const written = await run(`[...document.querySelectorAll('.meal')].slice(0, 3).map((el) => el.querySelector('.meal__records')?.innerText.replace(/\\s+/g, ' ').trim() ?? '')`)
  check(
    '«Записать все» двойным тапом: вчерашние приёмы записаны по разу, вопросов не осталось, наверху — что записано — Р-80',
    rows.length >= 3 &&
      left === 0 &&
      note === rows.map(([what, offer]) => `${what.replace('не записан', offer)}`).join('; ') &&
      JSON.stringify(written) === JSON.stringify(['Щи Компот', 'Борщ', 'Торт']),
    `«${note}»; осталось ${left}; ${JSON.stringify(written)}`,
  )
  check(
    '«Записать все» и строки «Как обычно?» на 320 и 360: надписи целиком, касания от 44, вбок не листается — Р-80',
    fit.every(({ seen }) => fits(seen)),
    JSON.stringify(fit),
  )

  await act(`window.confirm = () => true`)
  for (const [what] of rows) {
    const [when, meal] = what.replace(' — не записан', '').split(', ')
    await go(when === 'Вчера' ? `/?day=${yesterday}` : '/')
    await clickInMeal(`${meal[0].toUpperCase()}${meal.slice(1)}`, 'Очистить')
    await sleep(800)
  }
  await go('/')
}

/**
 * Разрешение на уведомления для адреса приложения — из прогона «Делу Время»
 * с d86f0aa. Без него проверка напоминания упирается в вопрос о разрешении,
 * на который в безголовом браузере некому ответить. Выдаётся из сессии самой
 * вкладки: через отдельное соединение с браузером молча не работает.
 */
async function grantNotifications() {
  const reply = await send('Browser.grantPermissions', {
    origin: new URL(APP).origin,
    permissions: ['notifications'],
  })
  // Ответ с ошибкой приходит без `result` — `send` отдаёт undefined.
  return reply !== undefined
}

/**
 * «Неделя» и нормы (Этап 3; Р-23…Р-25). Последним: записи трёх недель
 * сдвинули бы счётчики прежних проверок.
 *
 * Копией приходят три полные недели учёта, 9 февраля — 1 марта 2026: каждый
 * день кисель, торт — в первые 2, 5 и 3 дня. Неделя 2–8 февраля — из
 * прежнего сценария: учёт в трёх-четырёх днях, сладкого нет.
 */
async function weekScenario() {
  const intake = []
  const at = '2026-09-01T10:00:00.000Z'
  for (const [week, sweet] of [[0, 2], [1, 5], [2, 3]]) {
    for (let day = 0; day < 7; day++) {
      const date = new Date(Date.UTC(2026, 1, 9 + week * 7 + day)).toISOString().slice(0, 10)
      const id = (n) => `01SMOKEWEEK${week}${day}${n}`.padEnd(26, '0')
      intake.push({ id: id('A'), updatedAt: at, date, meal: 'lunch', dishId: 'dish:кисель' })
      if (day < sweet) intake.push({ id: id('B'), updatedAt: at, date, meal: 'dinner', dishId: 'dish:торт' })
    }
  }
  const weeks = join(profile, 'weeks.json')
  writeFileSync(
    weeks,
    JSON.stringify({
      schemaVersion: 1,
      exportedAt: at,
      data: {
        categories: [{ id: 'cat:сладости', updatedAt: at, name: 'Сладости', order: 10, group: 'Пироги и сладости' }],
        dishes: [
          { id: 'dish:кисель', updatedAt: at, name: 'Кисель', categoryId: 'cat:напитки', kcalPortion: 80 },
          { id: 'dish:торт', updatedAt: at, name: 'Торт', categoryId: 'cat:сладости' },
        ],
        intake,
      },
    }),
  )
  await go('/settings')
  await unfold('Экспорт и импорт')
  const doc = await send('DOM.getDocument')
  const copyField = await send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: 'input[type=file][accept*="text/plain"]',
  })
  await send('DOM.setFileInputFiles', { nodeId: copyField.nodeId, files: [weeks] })
  await sleep(3000)

  // ─ Вкладка и пустые нормы.
  await act(`byText('a', 'Неделя')?.click()`)
  await sleep(700)
  const empty = await screen()
  check(
    '«Неделя» открывается вкладкой: текущая, учёт с основанием, норм нет',
    has(empty, '· идёт') && /Учёт в \d+ (дне|днях) из \d/.test(empty) && has(empty, 'Норм пока нет'),
    `${line(empty, 'идёт')}; ${line(empty, 'Учёт в')}`,
  )

  // ─ Норма формой: «Сладкое — не больше 4 дней», вся история.
  await go('/week?w=2026-02-18')
  await unfold('Нормы')
  await act(`byText('button', 'Новая норма')?.click()`)
  await sleep(400)
  await act(`
    set(document.querySelector('[name="norm-name"]'), 'Сладкое')
    document.querySelector('[name="norm-category"][value="cat:сладости"]')?.click()
    set(document.querySelector('[name="norm-max"]'), '4')
  `)
  await sleep(200)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(900)
  const failedWeek = await screen()
  // Неделя 16–22 февраля: торт 5 дней — провал, без ✓ (Р-23). История до
  // неё: 2–8 февраля — учёт в трёх-четырёх днях без сладкого, исход ясен;
  // 9–15 — 2 дня; 16–22 — 5: две из трёх (Р-24).
  const normLine = line(failedWeek, 'Сладкое:')
  check('норма заводится формой; провал недели — числом, без ✓', normLine.trim() === 'Сладкое: 5 дней при пределе 4', normLine)
  check(
    'история нормы — недели с ясным исходом до показанной: «выполнена в 2 из 3 недель»',
    /(?:^|\n)выполнена в 2 из 3 недель(?:\n|$)/.test(failedWeek.replace(/ /g, ' ')),
    line(failedWeek, 'выполнена'),
  )
  const colors = await run(`(() => {
    const own = [...document.querySelectorAll('.norm, .norm *')].map((el) => getComputedStyle(el).color)
    const plain = [getComputedStyle(document.body).color, getComputedStyle(document.querySelector('.muted')).color]
    return { odd: [...new Set(own)].filter((color) => !plain.includes(color)), rows: document.querySelectorAll('.norm').length }
  })()`)
  check('норма без цвета: только цвет текста и серый (Р-23)', colors?.rows === 1 && colors.odd.length === 0, JSON.stringify(colors))

  await go('/week?w=2026-02-11')
  const metWeek = await screen()
  check(
    'выполненная неделя — с ✓; недель в счёт мало — сказано, сколько набралось',
    line(metWeek, 'Сладкое:').trim() === 'Сладкое: 2 дня при пределе 4 ✓' && has(metWeek, 'в счёт, пока 2'),
    `${line(metWeek, 'Сладкое:')}; ${line(metWeek, 'пока')}`,
  )

  // ─ Итоги недели 16–22 февраля.
  await go('/week?w=2026-02-22')
  await unfoldAll()
  const full = (await screen()).replace(/ /g, ' ')
  const columns = await run(`[...document.querySelectorAll('.chart a.chart__col')].map((el) => el.getAttribute('href'))`)
  check(
    'по дням: семь столбиков, тап ведёт в день на «Сегодня»',
    columns?.length === 7 && columns[0] === '#/?day=2026-02-16',
    JSON.stringify(columns),
  )
  check(
    'учёт, состав с днями и калории в среднем — с основанием',
    has(full, 'Учёт в 7 днях из 7') &&
      /(?:^|\n)Сладости\s+5\s+5(?:\n|$)/.test(full) &&
      has(full, 'В среднем 80 ккал в день — за 7 дней учёта, по 7 из 12 записей'),
    `${line(full, 'Учёт в')}; ${line(full, 'Сладости')}; ${line(full, 'ккал в день')}`,
  )
  check('приёмы по дням: обед и ужин понедельника', /(?:^|\n)пн 16\s+—\s+1\s+1\s+—(?:\n|$)/.test(full), line(full, 'пн 16'))
  // По дням недели (Р-63): семь строк пн…вс, у каждой — блюда с основанием,
  // «ничего особенного» или «мало данных» с числом дней учёта.
  const weekdays = await run(`[...document.querySelectorAll('.week-weekdays li')].map((el) => el.textContent.replace(/\\u00A0/g, ' '))`)
  const weekdayLine = /^(пн|вт|ср|чт|пт|сб|вс): (?:(?:мало данных|ничего особенного) — учёт в \d+ \1 из 8|.+ — \d+ из \d+ \1(?:, .+ — \d+ из \d+ \1)*)$/
  check(
    'по дням недели: за 8 недель, семь строк пн…вс с основанием — Р-63',
    has(full, 'По дням недели') &&
      has(full, 'за 8 недель') &&
      weekdays?.length === 7 &&
      weekdays.every((each, at) => weekdayLine.test(each) && each.startsWith(['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'][at])),
    JSON.stringify(weekdays),
  )

  // ─ «Месяц» (Р-61): переключатель открывает текущий месяц, вперёд не листается.
  await act(`byText('button', 'Месяц')?.click()`)
  await sleep(700)
  const thisMonth = await run(`({
    hash: location.hash,
    title: document.querySelector('.day-nav__month')?.textContent ?? '',
    next: document.querySelector('[aria-label="Следующий месяц"]')?.disabled ?? null,
  })`)
  check(
    '«Неделя» → «Месяц»: текущий месяц, дальше не листается, неделя осталась в адресе — Р-61',
    thisMonth?.hash === `#/week?w=2026-02-16&m=${localMonth()}` && thisMonth.next === true && thisMonth.title !== '',
    JSON.stringify(thisMonth),
  )
  // Дни февраля — по календарю, нормы — неделями с воскресеньем в нём:
  // 26 января – 22 февраля; неделя 23 февраля – 1 марта — мартовская (Р-72).
  await go('/week?w=2026-02-16&m=2026-02')
  await unfoldAll()
  const february = (await screen()).replace(/ /g, ' ')
  check(
    '«Месяц» — дни по календарю, учёт с основанием, норма числом недель, недели названы — Р-61, Р-72',
    has(february, 'Февраль 2026') &&
      /(?:^|\n)1–28 февраля 2026(?:\n|$)/.test(february) &&
      has(february, 'Недели 26 января – 22 февраля 2026') &&
      !has(february, '· идёт') &&
      /Учёт в \d+ (дне|днях) из 28/.test(february) &&
      /(?:^|\n)Сладкое: выполнена в \d+ (неделе|неделях) из \d+/.test(february) &&
      has(february, 'ккал в день — за'),
    `${line(february, '1–28')}; ${line(february, 'Недели')}; ${line(february, 'Учёт в')}; ${line(february, 'Сладкое:')}; ${line(february, 'ккал в день')}`,
  )
  await go('/week?w=2026-02-16&m=2025-06')
  const emptyMonth = await screen()
  check('месяц без записей — «Записей нет», а не нули — Р-61', has(emptyMonth, 'Записей нет') && !has(emptyMonth, 'Учёт в'), line(emptyMonth, 'Записей'))
  await act(`byText('button', 'Неделя')?.click()`)
  await sleep(700)
  const back = await screen()
  check(
    '«Неделя» возвращает к той же неделе',
    (await run('location.hash')) === '#/week?w=2026-02-16' && has(back, '16–22 февраля 2026'),
    `${await run('location.hash')}; ${line(back, 'февраля')}`,
  )

  // ─ «Сегодня» (Р-25): суббота 21 февраля — сладкое уже 5 дней недели.
  // Торт в обед — строка нормы меняется сразу, и после тапа она названа;
  // второй тап — порция, день уже в счёте.
  await go('/?day=2026-02-21')
  await unfold('Нормы недели')
  const normRow = async () => line((await screen()).replace(/ /g, ' '), 'Сладкое\t')
  const before = await normRow()
  await act(`byText('button', 'Обед')?.click()`)
  await sleep(400)
  const tapCake = () => tapChip('Торт')
  await tapCake()
  await sleep(900)
  const afterTap = await screen()
  const after = await normRow()
  check(
    '«Сегодня»: нормы недели дня; после записи сладкого строка нормы меняется сразу',
    before.trim() === 'Сладкое\t5 дней при пределе 4' && after.trim() === 'Сладкое\t6 дней при пределе 4',
    JSON.stringify([before, after]),
  )
  check(
    'после тапа строка называет задетую норму',
    line(afterTap, 'Обед: Торт').trim() === 'Обед: Торт · Сладкое: 6 дней при пределе 4',
    line(afterTap, 'Обед: Торт'),
  )
  await tapCake()
  await sleep(900)
  const again = await screen()
  check(
    'второй тап — порция, день уже в счёте',
    line(again, 'Обед: Торт').trim() === 'Обед: Торт — 2 порции · Сладкое: 6 дней при пределе 4 — день уже в счёте',
    line(again, 'Обед: Торт'),
  )

  // ─ Ручной порядок норм (Р-27): вторая норма встаёт последней, стрелкой —
  // первой; тот же порядок — в «Нормах недели» на «Сегодня».
  await go('/week?w=2026-02-18')
  await unfold('Нормы')
  await act(`byText('button', 'Новая норма')?.click()`)
  await sleep(400)
  await act(`
    set(document.querySelector('[name="norm-name"]'), 'Главная')
    document.querySelector('[name="norm-category"]')?.click()
    set(document.querySelector('[name="norm-min"]'), '1')
  `)
  await sleep(200)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(900)
  const normNames = () =>
    run(`[...document.querySelectorAll('.norm .tblock__main')].map((el) => el.textContent.split(':')[0].trim())`)
  const added = await normNames()
  await act(`document.querySelector('[aria-label="Главная — выше"]')?.click()`)
  await sleep(900)
  const moved = await normNames()
  const firstDisabled = await run(`document.querySelector('[aria-label="Главная — выше"]')?.disabled`)
  await go('/?day=2026-02-21')
  await unfold('Нормы недели')
  const todayOrder = await run(`[...document.querySelectorAll('.norms-today tr')].map((el) => el.cells[0]?.textContent.trim())`)
  check(
    'норма стрелкой встаёт первой — на «Неделе» и в «Нормах недели» на «Сегодня»',
    JSON.stringify(added) === JSON.stringify(['Сладкое', 'Главная']) &&
      JSON.stringify(moved) === JSON.stringify(['Главная', 'Сладкое']) &&
      firstDisabled === true &&
      JSON.stringify(todayOrder) === JSON.stringify(['Главная', 'Сладкое']),
    `${JSON.stringify(added)} → ${JSON.stringify(moved)}; «выше» у первой ${firstDisabled ? 'выключена' : 'включена'}; «Сегодня» ${JSON.stringify(todayOrder)}`,
  )

  // Удаление нормы спрашивает: «Отмена» — норма на месте, «ОК» — удалена.
  await go('/week?w=2026-02-18')
  await unfold('Нормы')
  const removeNorm = async (answer) => {
    await act(`document.querySelector('[aria-label="Поправить норму: Главная"]')?.click()`)
    await sleep(400)
    await act(`window.confirm = (text) => { localStorage.setItem('smokeNormAsked', text); return ${answer} }; byText('button', 'Удалить')?.click()`)
    await sleep(900)
    if (!answer) await act(`byText('button', 'Отмена')?.click()`)
    await sleep(400)
    return normNames()
  }
  const kept = await removeNorm(false)
  const normAsked = await run(`localStorage.getItem('smokeNormAsked')`)
  const removed = await removeNorm(true)
  check(
    'удаление нормы спрашивает: «Отмена» — норма на месте, подтверждение — удалена',
    normAsked === 'Удалить норму «Главная»? Записи еды останутся.' &&
      JSON.stringify(kept) === JSON.stringify(['Главная', 'Сладкое']) &&
      JSON.stringify(removed) === JSON.stringify(['Сладкое']),
    `${normAsked}; ${JSON.stringify(kept)} → ${JSON.stringify(removed)}`,
  )
}

// ─── Два окна (Р-93) ───────────────────────────────────────────────────────

/**
 * Второе окно — вкладка того же браузера: база одна, запись в ней доходит до
 * первого так же, как у человека. `inIt` ведёт шаги в нём и возвращает к
 * первому; номера команд общие, поэтому ответы двух вкладок не путаются.
 */
async function secondWindow(hash, until, what) {
  const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
  const tab = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
  const first = socket
  await connect(tab.webSocketDebuggerUrl)
  const second = socket

  const turnTo = async (window) => {
    socket = window
    // Спрятанной вкладке браузер придерживает таймеры — вперёд выходит та, с которой работают.
    await send('Page.bringToFront')
  }
  const inIt = async (steps) => {
    await turnTo(second)
    try {
      return await steps()
    } finally {
      await turnTo(first)
    }
  }
  await inIt(async () => {
    await listen()
    await open(`${APP}#${hash}`, until, what)
  })
  return {
    inIt,
    close: async () => {
      second.close()
      await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`)
    },
  }
}

const fieldNamed = (name) => `document.querySelector('[name="${name}"]')`
const valueIn = (name) => run(`${fieldNamed(name)}?.value ?? null`)

async function typeIn(name, text) {
  await act(`set(${fieldNamed(name)}, ${JSON.stringify(text)})`)
  await sleep(200)
}

async function pressButton(label) {
  await act(`byText('button', ${JSON.stringify(label)})?.click()`)
  await sleep(800)
}

/** Все записи хранилища, удалённые тоже, — как лежат в базе. */
const baseRows = (store) =>
  run(`new Promise((done, fail) => {
    const opening = indexedDB.open('trapeza')
    opening.onerror = () => fail(opening.error)
    opening.onsuccess = () => {
      const all = opening.result.transaction(${JSON.stringify(store)}).objectStore(${JSON.stringify(store)}).getAll()
      all.onsuccess = () => { opening.result.close(); done(all.result) }
    }
  })`)

/**
 * Норма недели в двух окнах (Р-93): разные поля целы оба, одно — остаётся своё
 * и об этом сказано, удалённая в другом окне сама не возвращается. Последним
 * в части: норму «Сладкое» от `weekScenario` переименовывает и удаляет.
 */
async function normWindowsScenario() {
  const WEEK = '/week?w=2026-02-18'
  const renamed = 'Сладкое в двух окнах'
  const rowOfNorm = (name) => `document.querySelector('[aria-label=${JSON.stringify(`Поправить норму: ${name}`)}]')`
  const openNorm = async (name) => {
    await unfold('Нормы')
    await waitFor(`${rowOfNorm(name)} !== null`, `норма «${name}» на «Неделе»`)
    await act(`${rowOfNorm(name)}.click()`)
    await waitFor(`${fieldNamed('norm-name')} !== null`, 'форма нормы')
  }
  const formOpen = () => run(`${fieldNamed('norm-name')} !== null`)
  const said = () => run(`document.querySelector('.form [role="alert"] p')?.textContent.trim() ?? ''`)
  const guarded = () => run(`history.state?.leaveGuard !== undefined`)
  const noteFit = () => atWidths([320, 360], fitOf('.form [role="alert"] p, .form .btn'))

  await go(WEEK)
  await unfold('Нормы')
  await waitFor(`${rowOfNorm('Сладкое')} !== null`, 'норма «Сладкое»')
  const { id } = (await baseRows('norms')).find((each) => !each.deleted && each.name === 'Сладкое')
  const total = (await baseRows('norms')).length
  const lying = async () => (await baseRows('norms')).find((each) => each.id === id)
  const other = await secondWindow(WEEK, `document.querySelector('.fold__btn') !== null`, '«Неделя» во втором окне')

  // ─ Там число, здесь имя.
  await openNorm('Сладкое')
  await other.inIt(async () => {
    await openNorm('Сладкое')
    await typeIn('norm-max', '3')
    await pressButton('Сохранить')
  })
  await typeIn('norm-name', renamed)
  await pressButton('Сохранить')
  const both = await lying()
  check(
    'норма открыта в двух окнах: там число, здесь имя — в базе оба, форма закрылась без вопросов — Р-93',
    both?.name === renamed && both.maxDays === 3 && !(await formOpen()),
    JSON.stringify(both),
  )

  await openNorm(renamed)
  await pressButton('Сохранить')
  const same = await lying()
  check(
    '«Сохранить» норму без изменений её не переписывает — Р-93',
    same?.updatedAt === both?.updatedAt && !(await formOpen()),
    `${both?.updatedAt} → ${same?.updatedAt}`,
  )

  // ─ Одно и то же поле: своё осталось, форма говорит об этом и несохранённым себя не считает.
  await openNorm(renamed)
  await other.inIt(async () => {
    await openNorm(renamed)
    await typeIn('norm-max', '2')
    await pressButton('Сохранить')
  })
  await typeIn('norm-max', '5')
  await pressButton('Сохранить')
  await sleep(700)
  const over = { said: await said(), max: (await lying())?.maxDays, guarded: await guarded() }
  const overFit = await noteFit()
  await typeIn('norm-max', '4')
  await pressButton('Сохранить')
  const again = { max: (await lying())?.maxDays, open: await formOpen() }
  check(
    'одно поле изменили и там и тут: осталось своё, форма называет его и не считает себя несохранённой; правка следом записалась — Р-93',
    over.said.startsWith('Записано.') && over.said.includes('«не больше»') && over.max === 5 && !over.guarded && again.max === 4 && !again.open,
    JSON.stringify({ over, again }),
  )

  // ─ Удалили там: здесь — вопрос; «Вернуть» возвращает ту же норму, «Оставить» — не заводит.
  const removeThere = () =>
    other.inIt(async () => {
      await openNorm(renamed)
      await act(`window.confirm = () => true`)
      await pressButton('Удалить')
    })
  await openNorm(renamed)
  await typeIn('norm-max', '6')
  await removeThere()
  const stayed = await valueIn('norm-max')
  await pressButton('Сохранить')
  const gone = { said: await said(), deleted: (await lying())?.deleted, total: (await baseRows('norms')).length, value: await valueIn('norm-max') }
  const goneFit = await noteFit()
  check(
    'норму удалили там: набранное на месте, «Сохранить» её не заводит, вопрос на экране — Р-93',
    stayed === '6' && gone.said.includes('удалили') && gone.deleted === true && gone.total === total && gone.value === '6',
    JSON.stringify({ stayed, ...gone }),
  )
  check(
    'ответы формы нормы на 320 и 360: надписи целиком, кнопки от 44, вбок не листается — Р-93',
    [...overFit, ...goneFit].every(({ seen }) => fits(seen)),
    JSON.stringify([...overFit, ...goneFit]),
  )
  await pressButton('Вернуть с моей правкой')
  const revived = { norm: await lying(), total: (await baseRows('norms')).length, open: await formOpen() }

  await openNorm(renamed)
  await typeIn('norm-name', 'Лишняя')
  await removeThere()
  await pressButton('Сохранить')
  await pressButton('Оставить удалённой')
  const left = { deleted: (await lying())?.deleted, total: (await baseRows('norms')).length, open: await formOpen(), rows: await run(`document.querySelectorAll('.norm').length`) }
  check(
    '«Вернуть с моей правкой» — та же норма с новым числом; «Оставить удалённой» — нормы нет, форма закрыта — Р-93',
    revived.norm?.deleted === undefined && revived.norm?.maxDays === 6 && revived.total === total && !revived.open &&
      left.deleted === true && left.total === total && !left.open && left.rows === 0,
    JSON.stringify({ revived, left }),
  )
  await other.close()
}

/**
 * Норма калорий в двух окнах (Р-93): в силе обе изменённые границы, спор —
 * отказ с нынешними числами, снятую там возвращает только набранное здесь.
 * Последним в части: норму на сегодня ставит сам.
 */
async function kcalWindowsScenario() {
  const today = await daysAgo(0)
  const flat = (text) => text.replace(/\s/g, ' ')
  const lying = async () => (await baseRows('meals')).find((each) => each.id === `kcal:${today}`)
  const bounds = async () => {
    const norm = await lying()
    return `${norm?.min ?? '—'} и ${norm?.max ?? '—'}`
  }
  const formOpen = () => run(`${fieldNamed('kcal-max')} !== null`)
  // «Сохранить» есть и у блюда без калорий в том же блоке — своя кнопка у формы.
  const saveForm = async () => {
    await act(`document.querySelector('.kcal__form [type="submit"]')?.click()`)
    await sleep(800)
  }
  const openForm = async () => {
    await waitFor(`document.querySelector('.kcal') !== null`, 'блок «Калории»')
    await pressButton('Поменять норму калорий')
    await waitFor(`${fieldNamed('kcal-max')} !== null`, 'форма нормы калорий')
  }

  await inBase(
    'trapeza',
    'meals',
    `store.put({ id: 'kcal:${today}', since: '${today}', updatedAt: new Date().toISOString(), min: 1800, max: 2500 })`,
  )
  await go('/')
  const block = `${TODAY_READY} && document.querySelector('.kcal') !== null`
  await reload(block, '«Сегодня» с нормой калорий')
  const other = await secondWindow('/', block, '«Сегодня» во втором окне')
  /** Там форма открывается позже: в ней уже записанное здесь. */
  const setThere = (name, text) =>
    other.inIt(async () => {
      await openForm()
      await typeIn(name, text)
      await saveForm()
    })

  await openForm()
  await setThere('kcal-min', '1900')
  await typeIn('kcal-max', '2600')
  await saveForm()
  const both = await bounds()
  const note = flat(await run(`document.querySelector('.kcal__saved')?.textContent ?? ''`))
  check(
    'норма калорий в двух окнах: там «не меньше», здесь «не больше» — в силе обе — Р-93',
    both === '1900 и 2600' && note === 'С сегодняшнего дня — 1 900–2 600 ккал.' && !(await formOpen()),
    `${both}; «${note}»`,
  )

  const before = (await lying())?.updatedAt
  await openForm()
  await saveForm()
  const after =(await lying())?.updatedAt
  check(
    '«Сохранить» норму калорий без изменений закрывает форму и ничего не пишет — Р-93',
    before === after && !(await formOpen()),
    `${before} → ${after}`,
  )

  // ─ Границы спорят: числа — нынешние, записи нет; исправил — записалось.
  await openForm()
  await setThere('kcal-min', '2400')
  await typeIn('kcal-max', '2000')
  await saveForm()
  const refused = {
    said: flat(await run(`document.querySelector('.kcal__form .error')?.textContent ?? ''`)),
    base: await bounds(),
    fields: `${await valueIn('kcal-min')} и ${await valueIn('kcal-max')}`,
  }
  const fit = await atWidths([320, 360], fitOf('.kcal__form .error, .kcal__form button'))
  await typeIn('kcal-max', '2700')
  await saveForm()
  const fixed = await bounds()
  check(
    'границы спорят — отказ с нынешними числами, в базе прежнее, поля показывают спор; исправил — записалось — Р-93',
    refused.said.includes('не меньше 2 400, не больше 2 000 ккал') &&
      refused.base === '2400 и 2600' &&
      refused.fields === '2400 и 2000' &&
      fixed === '2400 и 2700' &&
      fit.every(({ seen }) => fits(seen)),
    `${JSON.stringify(refused)}; ${fixed}; ${JSON.stringify(fit)}`,
  )

  // ─ Сняли там: форма с набранным остаётся, действует одна изменённая граница.
  const takeOffThere = () =>
    other.inIt(async () => {
      await openForm()
      await pressButton('Снять норму')
    })
  await openForm()
  await typeIn('kcal-max', '2200')
  await takeOffThere()
  const stayed = await valueIn('kcal-max')
  await saveForm()
  const alone = await bounds()
  await go('/week')
  await unfold('Нормы')
  await act(`document.querySelector('.norm--kcal button')?.click()`)
  await sleep(300)
  await typeIn('kcal-min', '1000')
  await takeOffThere()
  const week = await valueIn('kcal-min')
  await pressButton('Отмена')
  check(
    'норму калорий сняли там: набранное здесь на месте — на «Сегодня» и на «Неделе»; сохранил — действует одна изменённая граница — Р-93',
    stayed === '2200' && alone === '— и 2200' && week === '1000' && (await run(`document.querySelector('.norm--kcal, .kcal__form') === null`)),
    `«${stayed}»; ${alone}; на «Неделе» «${week}»`,
  )
  await other.close()
}

/**
 * Синхронизация (Этап 2) на подставном GitHub: включить, завести пустой
 * репозиторий, отправить; тихий повтор; коммит другого устройства со вторым
 * «Борщом» и записью к нему (Р-12); отказ токена; обрыв связи и очередь.
 * В конце синхронизация выключается — дальше сценарий прежний.
 * Каркас — `syncScenario` прогона «Делу Время» с d86f0aa.
 */
async function syncScenario() {
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.github.com/*' }] })
  const syncNow = async (wait = 2500) => {
    await act(`byText('button', 'Синхронизировать')?.click()`)
    await sleep(wait)
    return screen()
  }

  // Проход идёт через пять секунд после последней записи: пусть прошлые
  // записи сценария отработают, пока синхронизация выключена.
  await sleep(6000)

  await go('/settings')
  await unfold('Синхронизация')
  const off = await screen()
  check(
    'синхронизация по умолчанию выключена — данные только в браузере',
    has(off, 'данные живут только в этом браузере'),
    line(off, 'выключен'),
  )

  await act(`document.querySelector('.check input')?.click()`)
  await sleep(500)
  await act(`
    set(document.querySelector('input[placeholder="владелец/репозиторий"]'), ${JSON.stringify(REPO)});
    const token = document.querySelector('input[type=password]');
    set(token, ${JSON.stringify(GOOD_TOKEN)});
    blur(token);
  `)
  await sleep(500)
  await act(`byText('button', 'Проверить доступ')?.click()`)
  await sleep(1500)
  const access = await screen()
  check(
    '«Проверить доступ»: репозиторий найден, приватный, права токена не обещаются (Я-28); срок токена — из ответа',
    has(access, `Репозиторий ${REPO} найден, приватный.`) &&
      has(access, 'Права токена GitHub не сообщает') &&
      !has(access, 'запись разрешена') &&
      has(access, 'Токен действует до') &&
      has(access, 'Сохранён') &&
      has(access, 'Один для всех приложений семьи на этом устройстве'),
    `${line(access, 'Репозиторий')}; ${line(access, 'Токен действует')}`,
  )

  // ─ Первый проход: пустой репозиторий заводится через Contents API, дальше — один коммит.
  const first = await syncNow(3000)
  debug(`экран после первого прохода:\n${first}`)
  const paths = Object.keys(repoFiles()).sort()
  const month = localMonth()
  check(
    'пустой репозиторий заведён сам, всё ушло одним коммитом',
    commitCount() === 2 && has(first, 'отправлено файлов') && has(first, 'Всё отправлено'),
    `коммитов ${commitCount()}; ${line(first, 'отправлено файлов')}`,
  )
  const expected = ['meta.json', 'categories.json', 'dishes.json', 'intake/2026-02.json', `intake/${month}.json`, 'README.md']
  check(
    'раскладка: справочники файлами, записи по месяцам, годовых файлов нет',
    expected.every((path) => paths.includes(path)) && !paths.some((path) => /^intake\/\d{4}\.json$/.test(path)),
    paths.join(', '),
  )
  check(
    'README «Трапезы» положен приложением в пустой репозиторий',
    // Заголовок собирает ядро из имени приложения, не склоняя его (FamilyCore).
    (repoFiles()['README.md'] ?? '').startsWith('# Данные приложения «Трапеза»') &&
      (repoFiles()['README.md'] ?? '').includes('`intake/ГГГГ-ММ.json`'),
    (repoFiles()['README.md'] ?? 'README нет').slice(0, 60),
  )
  check(
    'февраль — в своём файле: 2, 3, 4 и 5 февраля',
    repoRecords('intake/2026-02.json')?.length === 4,
    `в intake/2026-02.json записей ${repoRecords('intake/2026-02.json')?.length}`,
  )
  // Срез итогов для метаприложения (Р-55): пишет проход ядра функцией конфига.
  // Форму целиком проверяют тесты `checkSummary`; здесь — что файл доехал.
  const digest = repoRecords('summary.json')
  check(
    'срез итогов summary.json уехал тем же коммитом: форма 1, четыре отрезка, месяцы считаются — Р-61',
    digest?.format === 1 &&
      digest.periods?.length === 4 &&
      digest.periods.slice(2).every((period) => period.grain === 'month' && period.metrics?.unknown !== 'not-provided') &&
      Array.isArray(digest.attention),
    JSON.stringify(digest)?.slice(0, 120) ?? 'файла нет',
  )

  const quiet = await syncNow()
  check('повтор без правок — ни одного коммита', commitCount() === 2 && has(quiet, 'Всё и так совпадает'), `коммитов ${commitCount()}`)

  // ─ Другое устройство: свой «Борщ» с другим id и ужин с ним (Р-12);
  // завтрака в тот день не было — отметка с причиной (Р-59).
  const later = new Date(Date.now() + 60_000).toISOString()
  commitFromOtherDevice({
    'dishes.json': [
      ...repoRecords('dishes.json'),
      { id: 'dish:борщ:phone', updatedAt: later, name: 'Борщ', kcal100: 60 },
    ],
    'intake/2026-02.json': [
      ...repoRecords('intake/2026-02.json'),
      { id: 'phone-intake', updatedAt: later, date: '2026-02-06', meal: 'dinner', dishId: 'dish:борщ:phone' },
    ],
    'skips/2026-02.json': [{ id: 'phone-skip', updatedAt: later, date: '2026-02-06', meal: 'breakfast', reason: 'не успел' }],
  })
  const pulled = await syncNow()
  check('коммит другого устройства влит', has(pulled, 'получено записей 3'), line(pulled, 'получено'))

  // Слияние ждёт секунду тишины, его запись уезжает сама через пять.
  await sleep(8000)
  const tomb = repoRecords('dishes.json')?.find((each) => each.id === 'dish:борщ:phone')
  const moved = repoRecords('intake/2026-02.json')?.find((each) => each.id === 'phone-intake')
  check(
    'одноимённое блюдо слито и уехало обратно: надгробие с movedTo, запись у оставшегося',
    tomb?.deleted === true && tomb?.movedTo === 'dish:борщ' && moved?.dishId === 'dish:борщ',
    JSON.stringify({ tomb, moved }),
  )
  await go('/dishes')
  await act(`set(document.querySelector('.search'), 'борщ')`)
  await sleep(500)
  const dishes = await screen()
  check(
    'на «Блюдах» один «Борщ» — с калорийностью поздней правки и прежним составом — Р-73',
    /Найдено 1 из 3 блюд(?!а)/.test(dishes) && has(dishes, 'Борщ · 60 ккал/100 г · состав'),
    `${line(dishes, 'Найдено')}; ${line(dishes, 'ккал/100')}`,
  )
  await go('/?day=2026-02-06')
  const evening = await screen()
  check('ужин другого устройства — в своём дне', has(evening, 'Борщ') && has(evening, '1 блюдо'), line(evening, 'Борщ'))
  const phoneSkip = await mealSummary('Завтрак')
  check(
    '«Не было» с другого устройства — у завтрака того дня, с причиной — Р-59',
    phoneSkip === '· не было — не успел' && (await buttonsInMeal('Завтрак'))?.includes('Снять «Не было»'),
    `${phoneSkip}; ${JSON.stringify(await buttonsInMeal('Завтрак'))}`,
  )

  // ─ Токен не принят: причина словами, точка на шестерёнке красная.
  github.reject = true
  await go('/settings')
  const rejected = await syncNow()
  await go('/')
  const red = await run(`document.querySelector('.gear .dot--error') !== null`)
  check(
    'токен не принят — причина словами и красная точка на шестерёнке',
    has(rejected, 'Токен не принят') && red === true,
    `${line(rejected, 'Токен не принят')}; точка ${red ? 'есть' : 'нет'}`,
  )
  github.reject = false

  // ─ Связи нет: запись ждёт в очереди и доезжает, когда связь вернулась.
  github.down = true
  const before = repoRecords(`intake/${month}.json`)?.length ?? 0
  await go('/')
  await tapChip('Компот')
  await sleep(6500)
  const queued = await run(`document.querySelector('.gear .dot') !== null`)
  await go('/settings')
  const waiting = await screen()
  check(
    'без связи запись ждёт в очереди, точка горит',
    queued === true && has(waiting, 'Ждут отправки: 1'),
    `${line(waiting, 'Ждут отправки')}; точка ${queued ? 'есть' : 'нет'}`,
  )

  github.down = false
  const sent = await syncNow()
  const after = repoRecords(`intake/${month}.json`)?.length ?? 0
  await go('/')
  const dark = await run(`document.querySelector('.gear .dot') === null`)
  check(
    'связь вернулась — очередь доехала, точка погасла',
    after === before + 1 && has(sent, 'Всё отправлено') && dark === true,
    `в intake/${month}.json было ${before}, стало ${after}; ${line(sent, 'отправлен')}`,
  )

  await go('/settings')
  await act(`document.querySelector('.check input')?.click()`)
  await sleep(500)
  await send('Fetch.disable')
}

/** Строка экрана с образцом внутри. Для внятного отчёта о непрошедшем. */
function line(text, part) {
  const flat = (value) => value.replace(/ /g, ' ')
  return flat(text)
    .split('\n')
    .find((each) => each.toLowerCase().includes(part.toLowerCase())) ?? ''
}

// ─── Копия настоящих данных ────────────────────────────────────────────────

/** Разворачивает все свёрнутые блоки, вложенные тоже: они появляются после внешних. */
async function unfoldAll() {
  for (let round = 0; round < 3; round++) {
    await act(`document.querySelectorAll('.fold__btn[aria-expanded="false"]').forEach((el) => el.click())`)
    await sleep(400)
  }
}

/**
 * Экраны на копии настоящих данных. Копия загружается тем же путём, что
 * у человека, — «Восстановить из копии», — и каждый экран открывается со
 * всеми развёрнутыми блоками: ошибка на кривой записи прячется именно
 * в свёрнутом. Условие прохода прежнее — ни одной ошибки в консоли.
 *
 * Данные остаются во временном профиле браузера и удаляются вместе с ним.
 * В `PARTS` не входит — нужен файл; потому и имя не на `…Scenario`.
 */
async function dataScreens(file) {
  await send('Runtime.enable')
  await send('Page.enable')
  await send('DOM.enable')

  await open(APP)

  await go('/settings')
  await unfold('Экспорт и импорт')
  // Поле копии: у него в списке типов есть text/plain.
  const field = await send('Runtime.evaluate', {
    expression: `document.querySelector('input[type=file][accept*="text/plain"]')`,
  })
  const objectId = field?.result?.objectId
  check('поле «Восстановить из копии» найдено', Boolean(objectId))
  if (!objectId) return

  await send('DOM.setFileInputFiles', { files: [file], objectId })
  await sleep(3000)
  const restored = await screen()
  const loaded = /Загружено записей: (\d+)/.exec(restored.replace(/ /g, ' '))
  check('копия загрузилась через «Восстановить из копии»', loaded !== null, loaded?.[0] ?? restored.slice(0, 160))

  // Маршруты прибавляются вместе с экранами, по этапам.
  const routes = ['/', '/dishes', '/dishes?v=templates', '/dishes?v=categories', '/dishes?v=cafe', '/settings', '/week', '/week?w=2026-03-09', '/?day=2026-03-10', '/feed', '/help', '/shopping', '/shopping?v=usual', '/shopping?v=cook']

  for (const route of routes) {
    await go(route)
    await unfoldAll()
    const text = await screen()
    check(
      `${route} — открылся на настоящих данных, всё развёрнуто`,
      text.trim().length > 0 && !has(text, 'База не открылась') && !has(text, 'не прочитались'),
      text.replace(/\s+/g, ' ').slice(0, 80),
    )
  }

  // ─ Выбор блюда на настоящих данных (Р-26): «Частые» — не больше предела,
  // в категориях — все живые блюда, поиск называет найденное из всех.
  const copy = JSON.parse(readFileSync(file, 'utf8'))
  const liveDishes = (copy.data?.dishes ?? []).filter((each) => !each.deleted && !each.archived).length
  await go('/?day=2026-03-10')
  const breakfastPick = `[...document.querySelectorAll('.meal')]
    .find((el) => el.querySelector('.fold__btn')?.textContent.trim() === 'Завтрак')?.querySelector('.meal__pick')`
  if (!(await run(`${breakfastPick} != null`))) await act(`byText('button', 'Завтрак')?.click()`)
  await sleep(400)
  const pick = await run(`(() => {
    const pick = ${breakfastPick}
    if (!pick) return null
    return {
      frequent: pick.querySelectorAll('.pick__frequent .chip').length,
      sections: [...pick.querySelectorAll('.fold__summary')].map((el) => Number(el.textContent.replace(/[^0-9]/g, ''))),
    }
  })()`)
  const inSections = (pick?.sections ?? []).reduce((sum, n) => sum + n, 0)
  check(
    'выбор блюда на настоящих данных: «Частые» не больше восьми, в категориях — все живые блюда',
    pick !== null && pick.frequent > 0 && pick.frequent <= 8 && inSections === liveDishes,
    `частых ${pick?.frequent}; в категориях ${inSections} из ${liveDishes}`,
  )
  await act(`set(${breakfastPick}.querySelector('.search'), 'к')`)
  await sleep(500)
  const searched = await screen()
  const foundLine = /Найдено (\d+) из (\d+)/.exec(searched)
  const foundHeads = await run(`${breakfastPick}.querySelectorAll('.pick__found .pick__label').length`)
  check(
    'поиск в приёме: найденное из всех живых блюд, под названиями категорий',
    foundLine !== null && Number(foundLine[2]) === liveDishes && Number(foundLine[1]) > 0 && foundHeads > 0,
    `${foundLine?.[0] ?? 'нет строки'}; заголовков ${foundHeads}`,
  )

  // ─ Новое блюдо из поиска (Р-36, Р-84): точного названия нет — «Завести
  // и записать»; блюдо встаёт без категории, запись — в приём. Точное есть — кнопки нет.
  await act(`set(${breakfastPick}.querySelector('.search'), 'Пицца прогона')`)
  await sleep(500)
  const offerLabel = await run(`${breakfastPick}.querySelector('.pick__new')?.textContent.trim() ?? ''`)
  await act(`${breakfastPick}.querySelector('.pick__new')?.click()`)
  await sleep(900)
  const afterNew = await screen()
  const recordedNew = await run(`[...document.querySelectorAll('.meal')]
    .find((el) => el.querySelector('.fold__btn')?.textContent.trim() === 'Завтрак')
    ?.querySelector('[aria-label="Поправить: Пицца прогона"]') != null`)
  await act(`set(${breakfastPick}.querySelector('.search'), 'пицца прог')`)
  await sleep(500)
  const offerPart = await run(`${breakfastPick}.querySelector('.pick__new')?.textContent.trim() ?? ''`)
  await act(`set(${breakfastPick}.querySelector('.search'), 'ПИЦЦА прогона ')`)
  await sleep(500)
  const offerExact = await run(`${breakfastPick}.querySelector('.pick__new') === null`)
  await act(`set(${breakfastPick}.querySelector('.search'), '')`)
  await go('/dishes')
  await unfold('Без категории')
  const looseDishes = await screen()
  check(
    'новое блюдо из поиска: «Завести и записать» — запись в приёме, блюдо без категории; по части названия кнопка есть, по точному — нет — Р-36, Р-84',
    offerLabel === 'Завести «Пицца прогона» и записать' &&
      recordedNew === true &&
      has(afterNew, 'Завтрак: Пицца прогона — новое блюдо без категории') &&
      offerPart === 'Завести «пицца прог» и записать' &&
      offerExact === true &&
      has(looseDishes, 'Пицца прогона'),
    `«${offerLabel}»; записано ${recordedNew}; ${line(afterNew, 'Пицца прогона')}; по части «${offerPart}», по точному без кнопки ${offerExact}`,
  )

  // ─ Лента на настоящих данных: строк — столько, сколько дней с живыми
  // записями; «март» находит мартовские дни и называет, из скольких.
  const liveDays = new Set((copy.data?.intake ?? []).filter((each) => !each.deleted).map((each) => each.date)).size
  const marchDays = new Set(
    (copy.data?.intake ?? []).filter((each) => !each.deleted && each.date.startsWith('2026-03')).map((each) => each.date),
  ).size
  await go('/feed')
  const feedAll = (await screen()).replace(/ /g, ' ')
  await act(`set(document.querySelector('input[name="search"]'), 'март 2026')`)
  await sleep(600)
  const feedMarch = (await screen()).replace(/ /g, ' ')
  const marchRows = await run(`document.querySelectorAll('.feed__row').length`)
  check(
    'лента на настоящих данных: строка на день; «март 2026» — мартовские дни из всех',
    new RegExp(`(?:^|\\n)${liveDays} (день|дня|дней)(?:\\n|$)`).test(feedAll) &&
      marchRows === marchDays &&
      new RegExp(`(?:^|\\n)Показано ${marchDays} из ${liveDays} дн(я|ей)(?:\\n|$)`).test(feedMarch),
    `дней ${liveDays}, в марте ${marchDays}; ${line(feedMarch, 'Показано')}; строк ${marchRows}`,
  )

  // Норма над первой категорией формой — история по настоящим неделям
  // (Р-24). Профиль временный: норма уходит вместе с ним.
  await go('/week?w=2026-03-16')
  await unfold('Нормы')
  await act(`byText('button', 'Новая норма')?.click()`)
  await sleep(400)
  await act(`
    set(document.querySelector('[name="norm-name"]'), 'Прогон')
    document.querySelector('[name="norm-category"]')?.click()
    set(document.querySelector('[name="norm-max"]'), '3')
  `)
  await sleep(200)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(900)
  await unfoldAll()
  const history = await screen()
  check(
    'норма на настоящих данных: история февраля–марта с основанием',
    /выполнена в \d+ из \d+ недель/.test(history),
    `${line(history, 'Прогон:')}; ${line(history, 'выполнена')}`,
  )
  for (const route of ['/?day=2026-03-10', '/week']) {
    await go(route)
    await unfoldAll()
    check(`${route} — с нормой открылся`, !has(await screen(), 'не прочитались'))
  }
}

// ─── Начало части ──────────────────────────────────────────────────────────

/**
 * Кладёт в пустую базу то, что в одной длинной цепочке оставили бы прежние
 * сценарии, — тем же путём, что у человека, «Восстановить из копии». `sets` —
 * наборы ниже; запись с тем же id в позднем наборе заменяет прежнюю.
 */
async function seed(...sets) {
  await listen()
  await open(APP)
  const at = new Date().toISOString()
  const days = { today: await daysAgo(0), yesterday: await daysAgo(1), before: await daysAgo(2) }
  const data = {}
  let count = 0
  for (const set of sets) {
    for (const [store, rows] of Object.entries(set(days))) {
      const byId = new Map((data[store] ?? []).map((row) => [row.id, row]))
      for (const row of rows) byId.set(row.id, { updatedAt: at, ...row })
      data[store] = [...byId.values()]
    }
  }
  for (const rows of Object.values(data)) count += rows.length

  const file = join(profile, 'seed.json')
  writeFileSync(file, JSON.stringify({ schemaVersion: 2, exportedAt: at, data }))
  // Части стартуют разом, и машина в эту минуту занята: одного захода с паузами
  // не всегда хватает — открывать «Настройки» и блок, пока поле не появится.
  const field = 'input[type=file][accept*="text/plain"]'
  const shown = `document.querySelector(${JSON.stringify(field)}) !== null`
  for (let i = 0; i < 20 && !(await run(shown)); i++) {
    await go('/settings')
    await unfold('Экспорт и импорт')
  }
  if (!(await run(shown))) throw new Error(`начало части: поля копии нет, на экране — ${(await screen()).slice(0, 200)}`)
  const { root } = await send('DOM.getDocument')
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: field })
  await send('DOM.setFileInputFiles', { nodeId, files: [file] })
  await waitFor(`document.querySelector('#root').innerText.includes('Загружено записей: ${count}')`, 'начало части: копия загружена')

  // Токен семьи вписывает `syncScenario`: после него он есть, а синхронизация выключена —
  // без этой отметки приложение с токеном включило бы её само и пошло к настоящему GitHub.
  if (sets.includes(synced)) {
    await inBase('trapeza', 'settings', `store.put({ key: 'syncEnabled', value: false })`)
    await inBase('family', 'token', `
      store.put({ key: 'token', value: ${JSON.stringify(GOOD_TOKEN)} })
      store.put({ key: 'expires', value: ${JSON.stringify(TOKEN_EXPIRES)} })`)
    await inBase('family', 'repos', `store.put({ key: 'trapeza', value: ${JSON.stringify(REPO)} })`)
  }
  await go('/')
  await reload()
}

const eaten = (id, date, meal, dish, more = {}) => ({ id: `01SMOKESEED${id}`.padEnd(26, '0'), date, meal, dishId: `dish:${dish}`, ...more })

/** Текущий приём по часам этого компьютера — как в `repeatScenario`. */
const mealNow = () => {
  const hour = new Date().getHours()
  return hour < 13 ? 'breakfast' : hour < 18 ? 'lunch' : 'dinner'
}

/** После `scenario`: три блюда, начало февраля и щи сегодня. */
const food = ({ today }) => ({
  categories: [
    { id: 'cat:супы', name: 'Супы', order: 0, group: 'Первое' },
    { id: 'cat:напитки', name: 'Напитки', order: 1 },
  ],
  dishes: [
    {
      id: 'dish:борщ', name: 'БОРЩ', kcal100: 55,
      ingredients: [{ product: 'Свёкла', amount: 100, unit: 'g', aisle: 'produce' }, { product: 'Соль', aisle: 'grocery' }],
    },
    { id: 'dish:компот', name: 'Компот', categoryId: 'cat:напитки', kcalPortion: 80, ingredients: [] },
    {
      id: 'dish:щи', name: 'Щи', categoryId: 'cat:супы', portionGrams: 350, kcal100: 32.5, recipe: 'Порций: 6\n\nКак готовить\n1. Варить',
      ingredients: [{ product: 'Капуста', amount: 200, unit: 'g', aisle: 'produce' }, { product: 'Картофель', amount: 1.5, unit: 'pcs', aisle: 'produce' }],
    },
  ],
  intake: [
    eaten('A1', '2026-02-02', 'lunch', 'компот'),
    eaten('A2', '2026-02-03', 'lunch', 'борщ'),
    eaten('A3', '2026-02-04', 'lunch', 'компот', { portions: 2 }),
    eaten('A4', '2026-02-05', 'lunch', 'компот', { portions: 2 }),
    eaten('A5', today, mealNow(), 'щи', { portions: 1.5, at: '14:05', rating: 3 }),
  ],
})

/** После `syncScenario`: ужин и «Не было» с другого устройства, компот сегодня. */
const synced = ({ today }) => ({
  dishes: [{ ...food({}).dishes[0], name: 'Борщ', kcal100: 60 }],
  intake: [eaten('B1', '2026-02-06', 'dinner', 'борщ'), eaten('B2', today, mealNow(), 'компот')],
  skips: [{ id: '01SMOKESEEDSKIP00000000001', date: '2026-02-06', meal: 'breakfast', reason: 'не успел' }],
})

/** После `weekScenario`: кисель каждый день 9 февраля — 1 марта, торт в 2, 5 и 3 дня недели, норма. */
const weeks = () => {
  const intake = [eaten('C0', '2026-02-21', 'lunch', 'торт', { portions: 2 })]
  for (const [week, sweet] of [[0, 2], [1, 5], [2, 3]]) {
    for (let day = 0; day < 7; day++) {
      const date = new Date(Date.UTC(2026, 1, 9 + week * 7 + day)).toISOString().slice(0, 10)
      intake.push(eaten(`C${week}${day}A`, date, 'lunch', 'кисель'))
      if (day < sweet) intake.push(eaten(`C${week}${day}B`, date, 'dinner', 'торт'))
    }
  }
  return {
    categories: [{ id: 'cat:сладости', name: 'Сладости', order: 10, group: 'Пироги и сладости' }],
    dishes: [
      { id: 'dish:кисель', name: 'Кисель', categoryId: 'cat:напитки', kcalPortion: 80 },
      { id: 'dish:торт', name: 'Торт', categoryId: 'cat:сладости' },
    ],
    intake,
    norms: [{ id: '01SMOKESEEDNORM00000000001', name: 'Сладкое', categoryIds: ['cat:сладости'], order: 1, maxDays: 4 }],
  }
}

/** После `repeatScenario` и `skipScenario`: шаблоны, основные приёмы без завтрака, вчерашний день. */
const habits = ({ today, yesterday, before }) => {
  const breakfast = [{ dishId: 'dish:щи' }, { dishId: 'dish:компот' }]
  return {
    templates: [
      { id: '01SMOKESEEDTEMPLATE0000001', name: 'Обычный завтрак', meal: 'breakfast', items: breakfast, order: 0 },
      {
        id: '01SMOKESEEDTEMPLATE0000002', name: 'Обычный день', order: 0,
        items: [...breakfast.map((each) => ({ meal: 'breakfast', ...each })), { meal: 'lunch', dishId: 'dish:борщ' }],
      },
    ],
    meals: [{ id: 'meals:main', meals: ['lunch', 'dinner'] }],
    skips: [{ id: '01SMOKESEEDSKIP00000000002', date: yesterday, meal: 'dinner' }],
    intake: [
      eaten('D1', before, 'snack', 'компот'),
      eaten('D2', yesterday, 'breakfast', 'компот'),
      eaten('D3', yesterday, 'lunch', 'борщ'),
      // Сегодня после «перерыва» щи записаны заново: одна порция, без оценки.
      eaten('A5', today, mealNow(), 'щи'),
      eaten('D4', today, mealNow(), 'торт'),
      eaten('D5', '2026-03-10', 'breakfast', 'щи'),
    ],
  }
}

const seedFood = () => seed(food)
const seedSynced = () => seed(food, synced)
const seedWeeks = () => seed(food, synced, weeks)
const seedHabits = () => seed(food, synced, weeks, habits)
/** После `editScenario`: кисель без категории — второе блюдо для «Уйти» с карточки. */
const kissel = () => ({ dishes: [{ id: 'dish:кисель прогона', name: 'Кисель прогона', portionGrams: 200, kcal100: 40, ingredients: [] }] })
const seedForms = () => seed(food, synced, weeks, habits, kissel)
/** К полуночи: сегодня завтрак и обед записаны, ужин пуст; вчера ужина не хватает — о нём спрашивает «Как обычно?». */
const evening = ({ today, yesterday, before }) => ({
  meals: [{ id: 'meals:main', meals: ['lunch', 'dinner'] }],
  intake: [
    eaten('E1', before, 'dinner', 'торт'),
    eaten('E2', yesterday, 'lunch', 'борщ'),
    eaten('A5', today, 'breakfast', 'щи'),
    eaten('B2', today, 'lunch', 'компот'),
  ],
})
const seedEvening = () => seed(food, synced, weeks, evening)

// ─── Прогон ────────────────────────────────────────────────────────────────

/**
 * Части прогона: идут разом, у каждой свой браузер и пустая база, внутри —
 * шаги подряд. Каждый `…Scenario` — ровно в одной части, забытый роняет прогон.
 *
 * Новый сценарий — в конец той части, чьи данные ему нужны; своих данных
 * не ждёт — в самую короткую (время частей — в конце вывода). Сценарии
 * одной части видят записи друг друга, разных — нет.
 */
const PARTS = {
  // Пустая база: приветствие, настройки, копия, импорт, блюда, первые записи.
  base: [listen, scenario],
  sync: [seedFood, syncScenario, offlineScenario],
  // Лента и markdown читают записи, которые приносит «Неделя».
  week: [seedSynced, weekScenario, feedScenario, markdownScenario, typoYearScenario, helpScenario, tapsScenario, normWindowsScenario],
  // «Не было» — на дне, который заполнил «Как обычно?».
  repeat: [seedWeeks, repeatScenario, skipScenario],
  // Правке нужна категория, которую завело удаление. Отметки — последними: кисель и торт уходят в архив.
  dishes: [seedHabits, removeScenario, editScenario, marksScenario],
  // Самый долгий, один на часть: все формы, «Назад» и вкладки.
  leave: [seedForms, leaveScenario],
  // Часы страницы переведены: записи — с завтрашней отметкой правки, другим сценариям их не видеть.
  midnight: [seedEvening, midnightScenario],
  place: [seedHabits, clearScenario, placeScenario],
  calories: [seedHabits, kcalScenario, fillScenario, aroundScenario, kcalWindowsScenario],
  demo: [seedHabits, neighbourCalls, demoScenario],
}

// Собираем сами, а не полагаемся на dist от прошлого раза. Прогон, который
// молча проверяет вчерашнюю сборку, хуже отсутствующего: он показывает
// зелёное на сломанном коде.
const buildApp = () => build({ root: ROOT, logLevel: 'warn' })

// Настоящие данные — одним процессом, без частей: файл нужен только здесь.
if (DATA !== null) {
  if (!existsSync(DATA)) throw new Error(`Файла копии нет: ${DATA}`)
  await buildApp()
}
const steps = DATA === null ? await splitRun(import.meta.url, PARTS, buildApp) : [() => dataScreens(DATA)]

let server
let browser
let profile

process.on('exit', () => browser?.kill())

try {
  server = await startServer()
  profile = mkdtempSync(join(tmpdir(), 'trapeza-smoke-'))
  browser = spawn(
    findBrowser(),
    [
      '--headless=new',
      '--remote-debugging-port=0',
      // Пустой временный профиль: своей базы у прогона нет и быть не должно.
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  await connect(await pageSocket())
  await runSteps(steps, checks)
} catch (failure) {
  problems.push(failure instanceof Error ? failure.message : String(failure))
} finally {
  socket?.close()
  browser?.kill()
  await server?.close()
}

// Браузер отпускает профиль не мгновенно, и на Windows удаление сразу
// после kill падает с EPERM. Не удалось — не беда: это папка во временных.
await sleep(500)
if (profile) {
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {
    // Останется до следующей уборки временных файлов.
  }
}

const failed = checks.filter((each) => !each.passed)

for (const each of checks) {
  console.log(`${each.passed ? '  ok' : 'НЕТ '} ${each.what}${each.seen ? ` — ${each.seen}` : ''}`)
}

if (problems.length > 0) {
  console.log('\nБраузер сообщил об ошибках:')
  for (const problem of problems) console.log(`  ${problem}`)
}

const bad = failed.length > 0 || problems.length > 0
console.log(
  bad
    ? `\nЧасть не прошла: проверок ${checks.length}, не сошлось ${failed.length}, ошибок ${problems.length}`
    : `\nЧасть прошла: ${checks.length} проверок, ошибок нет`,
)

if (DATA === null) await reportPart(checks, problems)
process.exit(bad ? 1 : 0)
