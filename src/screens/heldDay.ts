import { useContext, useEffect, useState } from 'react'
import type { DateStr } from '../shared/core/dates.ts'
import { UnsavedInside } from '../shared/ui/useUnsaved.ts'
import type { Inside } from './card.ts'

/**
 * Полночь ждёт набранного (Р-94). Копия `src/ui/heldDay.ts` «Делу Время»
 * (Р-133 «Делу Время»); своё — `useHoldsDay`.
 *
 * Формы, у которых день в ключе, новый день создаёт заново — и набранное
 * пропало бы молча. Пока внутри набрано и не записано, экран остаётся на дне,
 * который был; записали, стёрли, закрыли форму — встаёт новый:
 *
 *   const held = useHeldDay(useToday())
 *   <Card cards={held.inside}><Form key={held.day} … /></Card>   в форме — обычный useUnsaved
 *
 * «Неделя» держит так же понедельник текущей недели. Счёт — только того, что
 * внутри `Card`.
 */
export function heldDay(shown: DateStr, today: DateStr, typed: boolean): DateStr {
  return typed ? shown : today
}

export type HeldDay = {
  /** День экрана: сегодня или, пока набрано, прежний. */
  day: DateStr
  /** Для `Card` вокруг форм. */
  inside: Inside
  /** Перейти на новый день, бросив набранное; спросить — дело вызывающего. */
  release(): void
}

export function useHeldDay(today: DateStr): HeldDay {
  const [shown, setShown] = useState(today)
  const [typed, setTyped] = useState(0)
  // Объект — один на всю жизнь экрана: новый заставил бы формы сказать о себе заново.
  const [inside] = useState<Inside>(() => ({
    hold() {
      setTyped((count) => count + 1)
      return () => setTyped((count) => count - 1)
    },
  }))
  const day = heldDay(shown, today, typed > 0)
  if (day !== shown) setShown(day)
  return { day, inside, release: () => setShown(today) }
}

/**
 * Держит день, но «Назад» и вкладка о нём не спрашивают: название нового блюда,
 * набранное в поиске приёма (Р-94), — поиск вопроса не вызывает (Р-91). Что
 * считать названием, а что поиском, — `namesNewDish` (Р-95).
 */
export function useHoldsDay(typed: boolean): void {
  const inside = useContext(UnsavedInside)
  useEffect(() => (typed ? inside?.() : undefined), [typed, inside])
}
