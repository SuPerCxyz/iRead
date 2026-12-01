import { useEffect, useMemo, useRef, type MouseEvent } from "react"
import { useLocation, useNavigationType } from "react-router-dom"

import { readSourceState, type NavigationSourceState } from "@/app/navigation"
import { isRecord } from "@/lib/api"
import { normalizePathname } from "@/lib/path"

import type { BookSummary } from "./types"

export interface LibraryDetailSequence {
  books: Array<Pick<BookSummary, "bookId" | "title">>
  total: number | null
  nextCursor: string | null
}

export interface LibraryDetailSource extends NavigationSourceState {
  sequence: LibraryDetailSequence
}

export interface LibraryDetailOrigin {
  sequence: LibraryDetailSequence
  pages: number
}

export function bookDetailLink(bookId: string, from: string, entryKey: string, origin?: LibraryDetailOrigin) {
  return {
    to: `/books/${encodeURIComponent(bookId)}`,
    state: { from, scrollY: 0, sequence: origin?.sequence },
    onClick: origin === undefined ? undefined : (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      rememberLibraryReturn(entryKey, from, bookId, origin.pages)
    },
  }
}

export function readLibraryDetailSource(state: unknown): LibraryDetailSource | null {
  const source = readSourceState(state)
  if (!source || normalizePathname(source.from.split(/[?#]/, 1)[0]) !== "/library" ||
    !isRecord(state) || !isRecord(state.sequence)) return null
  const { books, total, nextCursor } = state.sequence
  if (!Array.isArray(books) || !books.every(book => isRecord(book) && typeof book.bookId === "string" && typeof book.title === "string") ||
    (total !== null && (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0)) ||
    (nextCursor !== null && typeof nextCursor !== "string")) return null
  return { ...source, sequence: { books, total, nextCursor } }
}

interface LibraryReturnAnchor {
  from: string
  bookId: string
  top: number
  scrollY: number
  pages: number
}

const storagePrefix = "iread.library-detail-return.v1:"
const returnAnchors = new Map<string, LibraryReturnAnchor>()

function anchorElement(bookId: string): HTMLElement | null {
  return document.querySelector(`[data-book-card="${CSS.escape(bookId)}"]`)
}

function rememberLibraryReturn(entryKey: string, from: string, bookId: string, pages: number) {
  const book = anchorElement(bookId)
  if (book === null) return
  const key = storagePrefix + entryKey
  const anchor: LibraryReturnAnchor = { from, bookId, pages, top: book.getBoundingClientRect().top, scrollY: window.scrollY }
  returnAnchors.set(key, anchor)
  try { window.sessionStorage.setItem(key, JSON.stringify(anchor)) } catch { /* 同页返回仍可用内存锚点。 */ }
}

function readLibraryReturn(entryKey: string, from: string): LibraryReturnAnchor | null {
  const key = storagePrefix + entryKey
  const memory = returnAnchors.get(key)
  if (memory) return memory.from === from ? memory : null
  try {
    const anchor: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? "null")
    if (isRecord(anchor) && anchor.from === from && typeof anchor.bookId === "string" &&
      typeof anchor.top === "number" && Number.isFinite(anchor.top) &&
      typeof anchor.scrollY === "number" && Number.isFinite(anchor.scrollY) &&
      typeof anchor.pages === "number" && Number.isSafeInteger(anchor.pages) && anchor.pages > 0) {
      return { from, bookId: anchor.bookId, top: anchor.top, scrollY: anchor.scrollY, pages: anchor.pages }
    }
  } catch { /* 首次进入或无法读取存储时使用普通滚动。 */ }
  return null
}

export function useLibraryReturnAnchor(from: string, pages: number, query: {
  hasNextPage: boolean
  isFetching: boolean
  isFetchNextPageError: boolean
  fetchNextPage: () => Promise<unknown>
}) {
  const { key } = useLocation()
  const navigationType = useNavigationType()
  const anchor = useMemo(() => navigationType === "POP" ? readLibraryReturn(key, from) : null, [from, key, navigationType])
  const restored = useRef<string | null>(null)
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = query
  useEffect(() => {
    if (!anchor || pages === 0 || restored.current === key) return
    if (pages < anchor.pages && hasNextPage) {
      if (!isFetching && !isFetchNextPageError) void fetchNextPage()
      return
    }
    const alignBook = () => {
      const book = anchorElement(anchor.bookId)
      const scrollTop = book ? window.scrollY + book.getBoundingClientRect().top - anchor.top : anchor.scrollY
      window.scrollTo({ top: scrollTop, behavior: "instant" })
    }
    let frame = window.requestAnimationFrame(() => {
      alignBook()
      // 滚到书卡附近会让 content-visibility 的占位尺寸变为实际尺寸。
      frame = window.requestAnimationFrame(() => {
        alignBook()
        restored.current = key
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [anchor, fetchNextPage, hasNextPage, isFetchNextPageError, isFetching, key, pages])
}
