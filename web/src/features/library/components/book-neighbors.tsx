import { ChevronLeft, ChevronRight } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"

import { Button } from "@/components/ui/button"

import { BOOKS_PAGE_SIZE, fetchBookListPage } from "../api"
import { readLibraryDetailSource, type LibraryDetailSequence } from "../detail-navigation"
import { describeApiError } from "../errors"
import { parseLibraryFilters } from "../filters"

export function BookNeighbors({ bookId }: { bookId: string }) {
  const { state } = useLocation()
  const navigate = useNavigate()
  const source = readLibraryDetailSource(state)
  const [loaded, setLoaded] = useState<LibraryDetailSequence | null>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  if (!source) return null
  const sequence = loaded ?? source.sequence
  const index = sequence.books.findIndex(book => book.bookId === bookId)
  if (index < 0) return null

  const filters = parseLibraryFilters(new URL(source.from, window.location.origin).searchParams)
  const previous = sequence.books[index - 1]
  const next = sequence.books[index + 1]
  const canGoNext = next !== undefined || sequence.nextCursor !== null
  const open = (id: string, nextSequence = sequence) => navigate(`/books/${encodeURIComponent(id)}`, {
    replace: true, state: { ...source, sequence: nextSequence },
  })

  async function advance() {
    if (next) {
      open(next.bookId)
      return
    }
    const cursor = sequence.nextCursor
    if (cursor === null || request.current) return
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setFailure(null)
    try {
      const page = await fetchBookListPage({ ...filters, cursor, limit: filters.limit ?? BOOKS_PAGE_SIZE }, controller.signal)
      if (controller.signal.aborted) return
      const known = new Set(sequence.books.map(book => book.bookId))
      const additional = page.books.filter(book => !known.has(book.bookId)).map(({ bookId, title }) => ({ bookId, title }))
      const extended = { books: [...sequence.books, ...additional], total: page.total ?? sequence.total, nextCursor: page.nextCursor }
      if (additional.length > 0) open(additional[0].bookId, extended)
      else setLoaded(extended)
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error)
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setPending(false)
      }
    }
  }

  const position = filters.cursor
    ? `本段第 ${index + 1} 本`
    : `第 ${index + 1} 本${sequence.total === null ? "" : ` / 共 ${sequence.total} 本`}`

  return (
    <nav className="iread-book__neighbors" aria-label="书库顺序">
      <div>
        <Button type="button" size="sm" variant="outline" title={previous?.title}
          disabled={!previous || pending} onClick={() => { if (previous) open(previous.bookId) }}>
          <ChevronLeft aria-hidden="true" />上一本
        </Button>
        <span>{position}</span>
        <Button type="button" size="sm" variant="outline" title={next?.title}
          disabled={!canGoNext || pending} onClick={() => void advance()}>
          {pending ? "正在查找…" : failure ? "重试下一本" : "下一本"}<ChevronRight aria-hidden="true" />
        </Button>
      </div>
      {failure ? <p role="alert">{describeApiError(failure, { fallback: "无法读取下一本书。" })}</p> : null}
    </nav>
  )
}
