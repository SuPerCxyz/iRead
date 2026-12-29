import { useState } from "react"

export const BATCH_LIMIT = 1000

interface Selectable { bookId: string; title: string }

export function useBookSelection<T extends Selectable>(books: T[], scope: string) {
  const [state, setState] = useState(() => ({ scope, ids: new Set<string>() }))
  const [locked, lock] = useState(false)
  const ids = state.scope === scope ? state.ids : new Set<string>()
  if (state.scope !== scope) setState({ scope, ids })
  const selected = books.filter(item => ids.has(item.bookId))
  function replace(next: string[]) {
    setState({ scope, ids: new Set(next.slice(0, BATCH_LIMIT)) })
  }
  function input(book: T) {
    const checked = ids.has(book.bookId)
    return {
      type: "checkbox" as const, checked,
      disabled: locked || (!checked && selected.length >= BATCH_LIMIT),
      onChange: () => replace(checked ? selected.filter(b => b.bookId !== book.bookId).map(b => b.bookId)
        : [...selected.map(b => b.bookId), book.bookId]),
    }
  }
  function overlay(book: T) {
    return <label className="iread-book-select" data-selected={ids.has(book.bookId)}>
      <input {...input(book)} aria-label={`选择《${book.title}》`} />
    </label>
  }
  return {
    input, overlay, locked,
    actions: {
      selected, count: books.length, lock, replace,
      all: () => replace(books.slice(0, BATCH_LIMIT).map(item => item.bookId)), clear: () => replace([]),
    },
  }
}
