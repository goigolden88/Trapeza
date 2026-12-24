import { RATING_STARS, STAR_OFF, STAR_ON } from '../modules/food/rating.ts'

/**
 * Звёзды оценки кнопками (Р-65): в правке записи и под записанным на «Кафе».
 * Что значит тап — поставить или снять, — решает `tapStar` у того, кто слушает.
 */
export function Stars({ rating, onTap }: { rating: number | undefined; onTap: (star: number) => void }) {
  return (
    <div className="stars" role="group" aria-label="Оценка">
      {RATING_STARS.map((star) => (
        <button
          key={star}
          type="button"
          className="star-btn"
          aria-label={`${star} из ${RATING_STARS.length}`}
          aria-pressed={rating === star}
          onClick={() => onTap(star)}
        >
          {rating !== undefined && star <= rating ? STAR_ON : STAR_OFF}
        </button>
      ))}
    </div>
  )
}
