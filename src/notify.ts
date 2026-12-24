/**
 * Напоминание о незаполненном дне (Р-30, Р-77).
 *
 * Механика — звонок сервера в выбранный час, пробуждение браузера запасным,
 * тихие часы, журнал, разрешение, счёт дней до молчания — ядра,
 * `shared/notify.ts` и `shared/bell.ts` (Р-48; Я-51 «FamilyCore»). Своё
 * здесь — о чём напоминать: правило дня в `modules/food/remind.ts` и тексты.
 * Тема одна; ключи её дней — `DAY_KEYS` ядра, те же, что лежали в настройках
 * устройства до перевода.
 *
 * Живёт на уровне приложения, рядом с `app.tsx`, а не в ядре: она знает
 * модули. Тот же объект зовут работник (`remind`, `ring`), `app.tsx`
 * (`bell.start`) и «Настройки» (остальное).
 */

import { DAY_KEYS, SILENT_AFTER, createReminders, stillAsking } from './shared/notify.ts'
import { addDays } from './shared/core/dates.ts'
import { db, sync } from './app/core.ts'
import { DAY_TOPIC, REMIND_AT, lastEntryDay, unfilledNotice } from './modules/food/remind.ts'
import { readMainMeals, skippedKeys } from './modules/food/skips.ts'
import { zvonok } from './push.ts'

export const reminders = createReminders(
  db.settings,
  {
    // Ядро зовёт правило и на дни вперёд — ими ставится план звонков, поэтому
    // здесь только чтение.
    async topics(day) {
      // Правилу о вчерашнем нужны дни до вчера — шёл ли учёт (Р-85); молчанию
      // хватило бы и на день меньше. По индексу даты, а не всё хранилище
      // (Я-08 «FamilyCore»). Отметки «Не было» и основные приёмы —
      // синхронизируемые записи (Р-59), их единицы: читаются целиком.
      const yesterday = addDays(day, -1)
      const [intake, skips, meals] = await Promise.all([
        db.getByIndex('intake', 'date', { from: addDays(yesterday, -SILENT_AFTER), to: day }),
        db.getAll('skips'),
        db.getAll('meals'),
      ])
      const lastEntry = lastEntryDay(intake, skips, day)
      const lastTime = stillAsking(day, lastEntry) === 'last'
      return [
        {
          notice: unfilledNotice(intake, day, skippedKeys(skips, intake), readMainMeals(meals), lastTime),
          tag: DAY_TOPIC,
          target: '/',
          loudKey: DAY_KEYS.loud,
          quietKey: DAY_KEYS.quiet,
          lastEntry,
        },
      ]
    },
    // Не о чем — это и «всё записано», и молчание после перерыва: о записях здесь ни слова.
    idle: {
      title: 'Напоминать не о чем',
      body: 'Уведомление пришло, чтобы было видно: они доходят.',
      tag: DAY_TOPIC,
      target: '/',
    },
  },
  {
    zvonok,
    db,
    time: REMIND_AT,
    topics: [{ topic: DAY_TOPIC, label: 'Не записанный день' }],
    // Звонок уже шёл, а день записали — здесь без сети или на другом устройстве.
    idle: {
      title: 'Напоминать уже не о чем',
      body: 'Пока шёл звонок, день записали. Тап — «Сегодня».',
      target: '/',
    },
    refresh: async () => sync?.syncNow(),
  },
)
