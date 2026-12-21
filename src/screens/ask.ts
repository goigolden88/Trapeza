import type { AskQuestion } from '../shared/core/ask.ts'
import { formatPeriod, type DateStr, type Period } from '../shared/core/dates.ts'
import type { AskSection } from '../shared/screens/AskAi.tsx'
import { KIND_ORDER, KINDS, markdownExport, type Data } from '../registry.ts'

/**
 * «Спросить ИИ» «Трапезы» (Я-50 «FamilyCore»): свои вопросы, разделы
 * и выгрузка за период — экран и сборку текста даёт ядро.
 *
 * Тексты вопросов — без цифр: число в них устарело бы молча (CLAUDE.md,
 * «текст из констант»). «Свой вопрос» ядро добавляет само.
 */
export const ASK_QUESTIONS: readonly AskQuestion[] = [
  {
    id: 'shopping',
    label: 'Покупки на неделю',
    text: 'По моим записям еды за период составь список покупок на следующую неделю: продукты с примерным количеством, по отделам магазина. Опирайся на то, что и как часто я ем. Блюда, которые явно не готовятся дома (кафе, доставка), не считай. Если не ясно, из чего блюдо, — назови своё допущение.',
  },
  {
    id: 'diet',
    label: 'Разбор питания',
    text: 'Разбери моё питание за период: режим и приёмы пищи, разнообразие, что повторяется слишком часто и чего, похоже, не хватает. Дай несколько конкретных шагов на следующую неделю. Скажи, в чём сомневаешься: где данные неполные — пропущенные дни, записи без веса и калорий — и выводы могут быть неверны.',
  },
]

/** Чего приложение не знает — оговорка для ИИ, чтобы не делал выводов из пустоты. */
export const ASK_UNKNOWN =
  'День без записей — «не ел» или «не записал»: учёт их не различает. Калории известны не у всех блюд. Из чего состоят блюда — продуктов и граммов состава — в этих данных нет.'

/**
 * Разделы выгрузки — виды записей. Вид один, и чипов ядро не покажет, но
 * без разделов оно отдаёт пустой список — и выгрузка вышла бы пустой.
 */
export const ASK_SECTIONS: readonly AskSection[] = KIND_ORDER.map((kind) => ({ id: kind, label: KINDS[kind].label }))

/** Та же выгрузка, что «Markdown для чтения» в «Настройках», — за период и разделы. */
export function askMarkdown(data: Data, day: DateStr, period: Period, sections: readonly string[]): string {
  const kinds = KIND_ORDER.filter((kind) => sections.includes(kind))
  return markdownExport(data, day, { kinds, span: { period, label: formatPeriod(period) } })
}
