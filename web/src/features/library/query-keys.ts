import type { LibraryShelf } from "./shelves/shelf"
import { shelfParamValue } from "./shelves/shelf"
import type { BookFormat, BookSort } from "./types"

export interface LibraryBooksQuery {
  q?: string
  format?: BookFormat | null
  readingState?: "unread" | "reading" | "finished" | null
  sort?: BookSort
  shelf?: LibraryShelf | null
  cursor?: string | null
  limit?: number
}

export const libraryQueryKeys = {
  root: ["library"] as const,
  booksRoot: ["library", "books"] as const,
  books: (params: LibraryBooksQuery = {}) =>
    [
      "library",
      "books",
      params.q ?? "",
      params.format ?? "",
      params.readingState ?? "",
      params.sort ?? "recent-added",
      params.shelf === null || params.shelf === undefined
        ? ""
        : shelfParamValue(params.shelf),
      params.cursor ?? "",
      params.limit ?? 0,
    ] as const,
  bookRoot: ["library", "book"] as const,
  book: (bookId: string) => ["library", "book", bookId] as const,
  taskRoot: ["library", "task"] as const,
  task: (taskId: string) => ["library", "task", taskId] as const,
  shelvesRoot: ["library", "shelves"] as const,
  shelves: () => ["library", "shelves", "snapshot"] as const,
  bookCollectionsRoot: ["library", "book-collections"] as const,
  bookCollections: (bookId: string) =>
    ["library", "book-collections", bookId] as const,
}
