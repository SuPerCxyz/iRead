import { Component, createRef, type ReactNode } from "react"

import { rowOffsets, visibleRows } from "./library-window"
import type { BookSummary } from "../types"

interface LibraryResultsProps {
  books: BookSummary[]
  viewKey: string
  loadingMore: boolean
  children: (visible: BookSummary[]) => ReactNode
}

interface VisibleBook {
  element: HTMLElement
  top: number
}

const WINDOW_THRESHOLD = 96
const BUFFER_ROWS = 4

type Layout = { first: number; end: number; above: number; below: number }

export class LibraryResults extends Component<LibraryResultsProps, Layout, VisibleBook | null> {
  state = { first: 0, end: WINDOW_THRESHOLD, above: 0, below: 0 }
  private resize?: ResizeObserver
  private frame = 0
  private heights = new Map<number, number>()
  private offsets: number[] = []
  private geometry = ""

  componentDidMount() {
    this.resize = new ResizeObserver(this.schedule)
    this.observe()
    window.addEventListener("scroll", this.schedule, { passive: true })
    window.addEventListener("resize", this.schedule)
    this.measure()
  }

  componentWillUnmount() {
    this.resize?.disconnect()
    window.removeEventListener("scroll", this.schedule)
    window.removeEventListener("resize", this.schedule)
    window.cancelAnimationFrame(this.frame)
  }

  private observe() {
    this.resize?.disconnect()
    const grid = this.results.current?.querySelector(".iread-book-grid, .iread-book-list")
    if (!grid) return
    this.resize?.observe(grid)
    if (this.props.books.length > WINDOW_THRESHOLD) {
      for (const card of grid.querySelectorAll("[data-book-card]")) this.resize?.observe(card)
    }
  }

  private schedule = () => {
    if (this.frame) return
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0
      this.measure()
    })
  }

  private measure() {
    const container = this.results.current
    const count = this.props.books.length
    if (!container || count <= WINDOW_THRESHOLD) return
    const grid = container.querySelector<HTMLElement>(".iread-book-grid, .iread-book-list")
    const first = grid?.querySelector<HTMLElement>("[data-book-card]")
    if (!grid || !first) return
    // 读取已经应用的响应式列数与实际行距，避免在脚本里再定义一套断点。
    const style = window.getComputedStyle(grid)
    const columns = style.display === "grid" ? style.gridTemplateColumns.split(" ").length : 1
    const gap = Number.parseFloat(style.rowGap) || 0
    const list = grid.classList.contains("iread-book-list")
    const width = list ? Number.parseFloat(style.getPropertyValue("--iread-list-cover-width")) : first.getBoundingClientRect().width
    if (!(width > 0)) return
    const ratio = first.querySelector("[data-cover-ratio]")?.getAttribute("data-cover-ratio") === "3:4" ? 3 / 4 : 2 / 3
    const geometry = [this.props.viewKey, columns, width, gap, grid.clientWidth, ratio].join("|")
    const changed = geometry !== this.geometry
    if (changed) {
      this.heights.clear()
      this.offsets = []
      this.geometry = geometry
    }

    const start = this.state.first < count ? this.state.first : 0
    const cards = grid.querySelectorAll<HTMLElement>("[data-book-card]")
    if (start % columns === 0) {
      for (let i = 0; i < cards.length; i += columns) {
        if (i + columns > cards.length && start + cards.length < count) break
        const height = cards[i].getBoundingClientRect().height
        if (height > 0 && height !== this.heights.get(start + i)) {
          this.heights.set(start + i, height)
          this.offsets = []
        }
      }
    }
    let top = -container.getBoundingClientRect().top
    if (!this.offsets.length) {
      this.offsets = rowOffsets(count, { columns, width, gap, list, ratio }, this.heights)
      // 已挂载行上方的预估高度改变时，先按当前可见内容定位，再校正滚动位置。
      if (!changed && start && top >= this.state.above) {
        top += this.offsets[start / columns] - this.state.above
      }
    }
    const next = visibleRows(this.offsets, columns, top, window.innerHeight, BUFFER_ROWS)
    const previous = this.state
    if (previous.first !== next.first || previous.end !== next.end || previous.above !== next.above || previous.below !== next.below) {
      this.setState(next)
    }
  }

  private results = createRef<HTMLDivElement>()

  getSnapshotBeforeUpdate(previous: LibraryResultsProps): VisibleBook | null {
    const { books, viewKey } = this.props
    const container = this.results.current
    if (container === null || viewKey !== previous.viewKey || window.scrollY <= 0) return null
    if (books !== previous.books && books.length === previous.books.length && books.every((book, index) => book.bookId === previous.books[index]?.bookId)) {
      return null
    }

    // 在 React 替换列表前取当前视口位置，包含用户等待响应时的实际滚动。
    const surviving = books === previous.books ? null : new Set(books.map((book) => book.bookId))
    const navTop = document.querySelector(".iread-mobile-nav")?.getBoundingClientRect().top ?? 0
    const bottom = navTop > 0 ? navTop : window.innerHeight
    for (const element of container.querySelectorAll<HTMLElement>("[data-book-card]")) {
      const rect = element.getBoundingClientRect()
      if (rect.top >= bottom) break
      if (rect.bottom > 0 && (!surviving || surviving.has(element.dataset.bookCard ?? ""))) {
        return { element, top: rect.top }
      }
    }
    return null
  }

  componentDidUpdate(previous: LibraryResultsProps, _state: Layout, snapshot: VisibleBook | null) {
    if (previous.books !== this.props.books) {
      this.offsets = []
      for (const start of this.heights.keys()) {
        if (previous.books[start] !== this.props.books[start]) this.heights.delete(start)
      }
    }
    this.observe()
    if (previous !== this.props) this.measure()
    if (!snapshot?.element.isConnected) return
    const offset = snapshot.element.getBoundingClientRect().top - snapshot.top
    if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: "instant" })
  }

  render() {
    const { books } = this.props
    const windowed = books.length > WINDOW_THRESHOLD
    const { first, end, above, below } = this.state
    const visible = windowed ? books.slice(first < books.length ? first : 0, first < books.length ? end : WINDOW_THRESHOLD) : books
    return (
      <div ref={this.results} className="iread-library__results" data-windowed={windowed} aria-busy={this.props.loadingMore}>
        {windowed && above > 0 ? <svg aria-hidden="true" width="1" height={above} /> : null}
        {this.props.children(visible)}
        {windowed && below > 0 ? <svg aria-hidden="true" width="1" height={below} /> : null}
      </div>
    )
  }
}
