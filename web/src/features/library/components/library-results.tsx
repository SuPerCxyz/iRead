import { Component, createRef, type ReactNode } from "react"

import type { BookSummary } from "../types"

interface LibraryResultsProps {
  books: BookSummary[]
  viewKey: string
  loadingMore: boolean
  children: ReactNode
}

interface VisibleBook {
  element: HTMLElement
  top: number
}

export class LibraryResults extends Component<LibraryResultsProps, object, VisibleBook | null> {
  private results = createRef<HTMLDivElement>()

  getSnapshotBeforeUpdate(previous: LibraryResultsProps): VisibleBook | null {
    const { books, viewKey } = this.props
    const container = this.results.current
    if (container === null || viewKey !== previous.viewKey || window.scrollY <= 0) return null
    if (books.length === previous.books.length && books.every((book, index) => book.bookId === previous.books[index]?.bookId)) {
      return null
    }

    // 在 React 替换列表前取当前视口位置，包含用户等待响应时的实际滚动。
    const surviving = new Set(books.map((book) => book.bookId))
    const navTop = document.querySelector(".iread-mobile-nav")?.getBoundingClientRect().top ?? 0
    const bottom = navTop > 0 ? navTop : window.innerHeight
    for (const element of container.querySelectorAll<HTMLElement>("[data-book-card]")) {
      const rect = element.getBoundingClientRect()
      if (rect.top >= bottom) break
      if (rect.bottom > 0 && surviving.has(element.dataset.bookCard ?? "")) {
        return { element, top: rect.top }
      }
    }
    return null
  }

  componentDidUpdate(_previous: LibraryResultsProps, _state: object, snapshot: VisibleBook | null) {
    if (!snapshot?.element.isConnected) return
    const offset = snapshot.element.getBoundingClientRect().top - snapshot.top
    if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: "instant" })
  }

  render() {
    return (
      <div ref={this.results} className="iread-library__results" aria-busy={this.props.loadingMore}>
        {this.props.children}
      </div>
    )
  }
}
