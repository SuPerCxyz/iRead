import { useCallback, useState } from "react"

import type { BookSummary } from "../types"

type BookAction = "refresh" | "title" | "metadata" | "favorite" | "shelf" | "index" | "completion" | "review"
type BookIdentity = Pick<BookSummary, "bookId" | "title">

export interface BookActionFeedback {
  action: BookAction
  message: string
  error?: boolean
}

export interface BookActionNotice extends BookActionFeedback, BookIdentity {
  key: string
}

export function useBookActionFeedback() {
  const [notices, setNotices] = useState<BookActionNotice[]>([])

  const report = useCallback((book: BookIdentity, feedback: BookActionFeedback) => {
    const key = `${book.bookId}:${feedback.action}`
    setNotices((current) => [
      ...current.filter((notice) => notice.key !== key),
      { bookId: book.bookId, title: book.title, key, ...feedback },
    ].slice(-3))
  }, [])

  const dismiss = (key: string) => setNotices((current) => current.filter((notice) => notice.key !== key))

  return { notices, report, dismiss }
}
