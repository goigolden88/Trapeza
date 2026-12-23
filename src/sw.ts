/**
 * Service worker «Трапезы» — точка входа `injectManifest`. Кеш, работа без
 * сети, автообновление и тап по уведомлению — ядра (`shared/sw.ts`); своё —
 * о чём напоминать (Р-30, `notify.ts`). Пуш в выбранный час слушает клиент
 * «Звонка» (Р-77), а что показать, решает тот же `notify.ts`.
 */

import { startWorker } from './shared/sw.ts'
import { listen } from '../zvonok/client/worker.ts'
import { reminders } from './notify.ts'
import { zvonok } from './push.ts'

startWorker({ remind: (registration) => reminders.remind(registration) })
listen(zvonok, reminders.ring)
