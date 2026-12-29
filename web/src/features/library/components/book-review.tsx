import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Star } from "lucide-react"
import { useId, useRef, useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"

import { updatePersonalBookReview } from "../api"
import { describeApiError } from "../errors"
import { libraryQueryKeys } from "../query-keys"
import type { BookDetail, PersonalBookReview } from "../types"

const STARS = [1, 2, 3, 4, 5]
const EMPTY_REVIEW: PersonalBookReview = { rating: null, review: null }

export function BookReview({ book, onSaved }: { book: BookDetail; onSaved: () => void }) {
  const [editing, setEditing] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const review = book.personalReview ?? EMPTY_REVIEW
  return (
    <section className="iread-book__section">
      <div className="iread-book__section-header">
        <h2>我的评价</h2>
        <Button ref={trigger} type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>编辑评价</Button>
      </div>
      {review.rating !== null ? (
        <div className="iread-book__rating">
          {STARS.map((star) => <Star key={star} aria-hidden="true" data-filled={star <= (review.rating ?? 0)} />)}
          <span>{review.rating} / 5 星</span>
        </div>
      ) : null}
      {review.review ? <p className="iread-book__prose">{review.review}</p> : null}
      {review.rating === null && !review.review ? <p className="iread-book__muted">暂无评分和书评</p> : null}
      {editing ? <BookReviewDialog bookId={book.bookId} source={review}
        restoreFocus={() => trigger.current?.focus()} onClose={() => setEditing(false)} onSaved={onSaved} /> : null}
    </section>
  )
}

function BookReviewDialog({ bookId, source, restoreFocus, onClose, onSaved }: {
  bookId: string
  source: PersonalBookReview
  restoreFocus: () => void
  onClose: () => void
  onSaved: () => void
}) {
  const labelId = useId()
  const client = useQueryClient()
  const [initial] = useState(source)
  const [rating, setRating] = useState(initial.rating)
  const [review, setReview] = useState(initial.review ?? "")
  const mutation = useMutation({
    mutationFn: (fields: Partial<PersonalBookReview>) => updatePersonalBookReview(bookId, fields),
    onSuccess: (saved, fields) => {
      client.setQueryData<BookDetail>(libraryQueryKeys.book(bookId), (current) => {
        if (!current) return current
        const previous = current.personalReview ?? EMPTY_REVIEW
        return { ...current, personalReview: {
          rating: fields.rating === undefined ? previous.rating : saved.rating,
          review: fields.review === undefined ? previous.review : saved.review,
        } }
      })
      void client.invalidateQueries({ queryKey: libraryQueryKeys.book(bookId), exact: true })
      onSaved()
      onClose()
    },
  })
  const normalized = review.trim() || null
  const fields: Partial<PersonalBookReview> = {}
  if (rating !== initial.rating) fields.rating = rating
  if (normalized !== initial.review) fields.review = normalized
  const changed = Object.keys(fields).length > 0

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose() }}>
      <DialogContent className="iread-book-metadata-dialog"
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus() }}
        onEscapeKeyDown={(event) => { if (mutation.isPending) event.preventDefault() }}
        onInteractOutside={(event) => { if (mutation.isPending) event.preventDefault() }}>
        <DialogHeader>
          <DialogTitle>编辑个人评价</DialogTitle>
          <DialogDescription>保存对这本书的评分和个人书评。</DialogDescription>
        </DialogHeader>
        <form className="iread-book-metadata-form" aria-busy={mutation.isPending} onSubmit={(event) => {
          event.preventDefault()
          if (changed && !mutation.isPending) mutation.mutate(fields)
        }}>
          <div id={`${labelId}-rating`}>评分</div>
          <RadioGroup aria-labelledby={`${labelId}-rating`} className="iread-book__rating-choices"
            value={rating?.toString() ?? ""} onValueChange={(value) => setRating(Number(value))} disabled={mutation.isPending}>
            {STARS.map((star) => (
              <label key={star}>
                <RadioGroupItem value={String(star)} aria-label={`${star} 星`} />
                <span>{star} 星</span>
              </label>
            ))}
          </RadioGroup>
          <div className="iread-book__review-clear">
            <Button type="button" variant="ghost" size="sm" onClick={() => setRating(null)}
              disabled={rating === null || mutation.isPending}>清空评分</Button>
          </div>
          <div className="iread-book-metadata-form__field">
            <label htmlFor={`${labelId}-review`}>书评</label>
            <textarea id={`${labelId}-review`} rows={5} maxLength={10_000} value={review} disabled={mutation.isPending}
              onChange={(event) => setReview(event.target.value)} />
          </div>
          <div className="iread-book__review-clear">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReview("")}
              disabled={!review || mutation.isPending}>清空书评</Button>
          </div>
          {mutation.isError ? <Alert variant="destructive"><AlertDescription>{describeApiError(mutation.error)}</AlertDescription></Alert> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={mutation.isPending}>取消</Button>
            <Button type="submit" disabled={!changed || mutation.isPending}>{mutation.isPending ? "正在保存…" : "保存"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
