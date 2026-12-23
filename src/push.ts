/**
 * Клиент «Звонка» — сервера-будильника семьи (Р-77; Ш-256 Штаба): подмодуль
 * `zvonok/`. Собирается здесь один раз и нужен в двух местах: `notify.ts`
 * отдаёт его ядру, `sw.ts` слушает им пуши.
 *
 * `app` — имя «Трапезы» на сервере и в базе клиента: после выпуска не
 * меняется, иначе включённые напоминания пропадут молча.
 */

import { createZvonok } from '../zvonok/client/index.ts'

export const zvonok = createZvonok({ server: 'https://zvonok.goigolden88.workers.dev', app: 'trapeza' })
