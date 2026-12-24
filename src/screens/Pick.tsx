import type { Dish } from '../app/model.ts'
import { newDishOffer, searchSections, sectionsSize, type NewDishOffer, type PickSection } from '../modules/food/picker.ts'

/** Блюда кнопками: тап — запись. Уже записанное в приёме — закрашено. */
export function DishChips({
  dishes,
  present,
  onTap,
}: {
  dishes: readonly Dish[]
  present: ReadonlySet<string>
  onTap: (dish: Dish) => void
}) {
  return (
    <div className="chips">
      {dishes.map((dish) => (
        <button
          key={dish.id}
          type="button"
          className={present.has(dish.id) ? 'chip chip--on' : 'chip'}
          onClick={() => onTap(dish)}
        >
          {dish.name}
        </button>
      ))}
    </div>
  )
}

/**
 * Найденное поиском блюда — под названиями категорий, с числом «из скольких»
 * (Р-01, Р-26). Точно такого названия нет — «Завести и записать», под найденным:
 * чтобы не нажать вместо похожего (Р-36, Р-84). Один на приём и на «Кафе».
 */
export function PickFound({
  query,
  sections,
  all,
  present,
  busy,
  onTap,
  onAdd,
}: {
  query: string
  /** Живые блюда по категориям — `pickSections`. */
  sections: readonly PickSection[]
  /** Все блюда, с архивными: по ним видно, есть ли точное название. */
  all: readonly Dish[]
  present: ReadonlySet<string>
  busy: boolean
  onTap: (dish: Dish) => void
  onAdd: (offer: NonNullable<NewDishOffer>) => void
}) {
  const found = searchSections(sections, query)
  const offer = newDishOffer(query, all)
  return (
    <>
      <p className="muted">
        Найдено {sectionsSize(found)} из {sectionsSize(sections)}
      </p>
      {found.map((section) => (
        <div key={section.id ?? 'loose'} className="pick__found">
          <h3 className="pick__label">{section.name}</h3>
          <DishChips dishes={section.dishes} present={present} onTap={onTap} />
        </div>
      ))}
      {offer && (
        <button type="button" className="btn pick__new" disabled={busy} onClick={() => onAdd(offer)}>
          {offer.kind === 'restore'
            ? `Вернуть «${offer.dish.name}» из архива и записать`
            : `Завести «${offer.name}» и записать`}
        </button>
      )}
    </>
  )
}
