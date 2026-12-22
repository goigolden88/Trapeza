import { Link } from 'react-router-dom'
import type { Dish, Intake } from '../app/model.ts'
import { placeDishes, placeDishText, placesOf, placeSummary, placeVerdict, type Place } from '../modules/food/places.ts'
import { Fold } from '../shared/ui/Fold.tsx'

/**
 * Вкладка «Кафе» на «Блюдах» (Р-70): место → что там ели, со средней по
 * записям этого места, — «что тут брать». Место — свёрнутый блок; порядок
 * мест — как у подсказок поля «Где».
 */
export function Cafe({ intake, dishes }: { intake: Intake[]; dishes: Dish[] }) {
  const places = placesOf(intake)

  if (places.length === 0) {
    return (
      <section className="stub block">
        <p>
          Здесь появятся места из поля «Где»: тап по записи на <Link to="/">«Сегодня»</Link> → «Где» и звёзды.
        </p>
        <p className="muted">Старые заметки «в кафе» сюда не попадают.</p>
      </section>
    )
  }

  return (
    <div className="cafe">
      {places.map((place) => (
        <Fold key={place.key} id={`cafe:${place.key}`} title={place.name} summary={placeSummary(place)} folded>
          <PlaceDishes place={place} dishes={dishes} />
        </Fold>
      ))}
    </div>
  )
}

function PlaceDishes({ place, dishes }: { place: Place; dishes: Dish[] }) {
  return (
    <ul className="plain">
      {placeDishes(place, dishes).map((dish) => {
        const verdict = placeVerdict(dish)
        return (
          <li key={dish.dishId} className="cafe__dish">
            <span className="cafe__name">{dish.name}</span>
            {verdict && <b className="cafe__verdict">{verdict}</b>}
            <span className="cafe__basis muted">{placeDishText(dish)}</span>
          </li>
        )
      })}
    </ul>
  )
}
