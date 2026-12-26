import { createElement, useCallback, useContext, type ReactNode } from 'react'
import { UnsavedInside } from '../shared/ui/useUnsaved.ts'

/** Счёт набранного внутри места: форма говорит «у меня есть несохранённое»; вернёт — «больше нет». */
export type Inside = { hold(): () => void }

/**
 * Место, которое знает о набранном внутри себя, — тот же приём, что у блока
 * `Fold`. Форма внутри говорит о нём и месту, и блоку вокруг — иначе свёртка
 * блока перестала бы спрашивать. Счёт ведёт `useHeldDay`.
 *
 * Копия `Card` из `src/ui/card.ts` «Делу Время» (Р-132, Р-133 «Делу Время»);
 * счёта карточек списка здесь нет — он «Трапезе» не нужен.
 */
export function Card({ cards, children }: { cards: Inside; children: ReactNode }) {
  const outer = useContext(UnsavedInside)
  const hold = useCallback(() => {
    const free = cards.hold()
    const freeOuter = outer?.()
    return () => {
      free()
      freeOuter?.()
    }
  }, [cards, outer])
  return createElement(UnsavedInside, { value: hold }, children)
}
