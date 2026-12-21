import { db } from '../app/core.ts'
import { today } from '../shared/core/dates.ts'
import { AskAi } from '../shared/screens/AskAi.tsx'
import { ASK_QUESTIONS, ASK_SECTIONS, ASK_UNKNOWN, askMarkdown } from './ask.ts'

/**
 * «Спросить ИИ» (Я-50 «FamilyCore»): экран ядра, вопросы и выгрузка —
 * «Трапезы». Вход — значок в шапке «Сегодня».
 */
export function Ask() {
  return (
    <AskAi
      questions={ASK_QUESTIONS}
      sections={ASK_SECTIONS}
      markdown={async (period, sections) => askMarkdown((await db.exportAll()).data, today(), period, sections)}
      unknown={ASK_UNKNOWN}
    />
  )
}
