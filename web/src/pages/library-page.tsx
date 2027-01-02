import { ToolLink } from "@/features/hub/tool-link"
import {
  BookmarkPlus,
  Heart,
  Library,
  Search,
} from "lucide-react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useRef, useState, useCallback } from "react"
import { useLocation, useNavigationType, useSearchParams } from "react-router-dom"

import { useBottomNavigation } from "@/app/use-bottom-navigation"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { useBookSelection } from "@/features/library/components/book-selection"
import { PageEmpty } from "@/components/app/page-empty"
import { ItemGroup } from "@/components/ui/item"
import { useSidebar } from "@/components/ui/sidebar"
import { useAuth } from "@/features/auth/context"
import { fetchBookListPage } from "@/features/library/api"
import { useBookActionFeedback } from "@/features/library/components/book-action-feedback"
import { BookActionNotices } from "@/features/library/components/book-action-notices"
import { BookCard } from "@/features/library/components/book-card"
import { BookGridSkeleton } from "@/features/library/components/book-grid-skeleton"
import { BookListItem } from "@/features/library/components/book-list-item"
import { LibraryResults } from "@/features/library/components/library-results"
import { LibraryToolbar } from "@/features/library/components/library-toolbar"
import { QueryError } from "@/features/library/components/query-error"
import { BOOK_FORMAT_NAMES } from "@/features/library/formats"
import { useLibraryReturnAnchor, type LibraryDetailOrigin } from "@/features/library/detail-navigation"
import {
  buildLibrarySearchParams,
  hasNarrowingFilters, DEFAULT_LIBRARY_FILTERS, libraryFilterSummary,
  parseLibraryFilters,
  type LibraryFilters,
} from "@/features/library/filters"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { isLibraryFilterChange, libraryQueryKeys } from "@/features/library/query-keys"
import { useLibraryViewSettings } from "@/features/library/settings/use-library-view-settings"
import { AddToShelfDialog } from "@/features/library/shelves/add-to-shelf-dialog"
import { useShelves } from "@/features/library/shelves/hooks"
import { ShelfShortcuts } from "@/features/library/shelves/shelf-shortcuts"
import {
  shelfCount,
  shelfParamValue,
  shelfTitle,
  type LibraryShelf,
} from "@/features/library/shelves/shelf"
import type { BookSummary } from "@/features/library/types"
import { useUploads } from "@/features/uploads/context"

const BatchActions = lazy(async () => ({ default: (await import("@/features/library/components/batch-actions")).BatchActions }))
const SavedFilters = lazy(async () => ({ default: (await import("@/features/library/components/saved-filters")).SavedFilters }))

const SEARCH_DEBOUNCE_MS = 350

function collectBooks(pages: Array<{ books: BookSummary[] }>): BookSummary[] {
  const seen = new Set<string>()
  const books: BookSummary[] = []
  for (const page of pages) {
    for (const book of page.books) {
      if (!seen.has(book.bookId)) {
        seen.add(book.bookId)
        books.push(book)
      }
    }
  }
  return books
}

export function LibraryPage() {
  const { phase } = useAuth()
  const location = useLocation()
  const navigationType = useNavigationType()
  const historyKey = navigationType === "POP" ? location.key : null
  const [searchParams, setSearchParams] = useSearchParams()
  const { openUpload } = useUploads()
  const { isMobile } = useSidebar()
  const bottomNavigationOnly = useBottomNavigation()
  const compact = isMobile || bottomNavigationOnly
  const view = useLibraryViewSettings()
  const filters = parseLibraryFilters(searchParams)
  const shelvesQuery = useShelves()
  const shelves = shelvesQuery.data
  const currentShelf = filters.shelf
  const filtersRef = useRef(filters)
  useEffect(() => {
    filtersRef.current = filters
  }, [filters])

  const [searchText, setSearchText] = useState(filters.q)
  const [searchOpen, setSearchOpen] = useState(() => navigationType === "PUSH" && location.state?.focusLibrarySearch === true)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const paginationRef = useRef<HTMLDivElement>(null)
  const feedback = useBookActionFeedback()
  const [shelfBook, setShelfBook] = useState<(Pick<BookSummary, "bookId" | "title"> & {
    restoreFocus: (event: Event) => void
  }) | null>(null)

  const commitFilters = useCallback(
    (next: LibraryFilters) => {
      setSearchParams(buildLibrarySearchParams(next), { replace: true })
    },
    [setSearchParams],
  )

  const patchFilters = (patch: Partial<LibraryFilters>) => {
    commitFilters({ ...filtersRef.current, ...patch, cursor: null })
  }

  const selectShelf = useCallback(
    (next: LibraryShelf | null) => {
      commitFilters({ ...filtersRef.current, shelf: next, cursor: null })
    },
    [commitFilters],
  )

  useEffect(() => {
    if (searchText === filters.q) {
      return
    }
    const timer = window.setTimeout(() => {
      const current = filtersRef.current
      if (searchText === current.q) {
        return
      }
      commitFilters({ ...current, q: searchText, cursor: null })
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [commitFilters, filters.q, searchText])

  useEffect(() => {
    if (historyKey !== null || document.activeElement !== searchInputRef.current) {
      setSearchText(filters.q)
    }
  }, [filters.q, historyKey])

  // 选中的手动书架被删除后回到全部图书。
  useEffect(() => {
    if (
      shelves === undefined ||
      currentShelf === null ||
      currentShelf.kind !== "collection"
    ) {
      return
    }
    const exists = shelves.collections.some(
      (item) => item.collectionId === currentShelf.collectionId,
    )
    if (!exists) {
      commitFilters({ ...filtersRef.current, shelf: null, cursor: null })
    }
  }, [commitFilters, currentShelf, shelves])

  const filterSignature = [
    filters.q,
    filters.tag ?? "",
    filters.format ?? "",
    filters.readingState ?? "",
    filters.sort,
    currentShelf === null ? "" : shelfParamValue(currentShelf),
  ].join("\u0000")
  const previousFilterSignature = useRef(filterSignature)
  useEffect(() => {
    if (previousFilterSignature.current !== filterSignature) {
      previousFilterSignature.current = filterSignature
      if (historyKey === null) window.scrollTo({ top: 0 })
    }
  }, [filterSignature, historyKey])

  const queryKey = libraryQueryKeys.books(filters)
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      fetchBookListPage(
        {
          ...filters,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: filters.cursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    placeholderData: (previous, previousQuery) =>
      previousQuery && isLibraryFilterChange(previousQuery.queryKey, queryKey) ? previous : undefined,
    enabled: phase === "authenticated",
  })

  useLoginOnAuthError(query.error)

  const books = collectBooks(query.data?.pages ?? [])
  const showSubtitle = view.value.showSubtitle && books.some((book) => book.subtitle?.trim())
  const showAuthors = view.value.showAuthors && books.some((book) => book.authors.length)
  const total = query.data?.pages[0]?.total ?? null
  const from = `${location.pathname}${location.search}`
  const pagesLoaded = query.data?.pages.length ?? 0
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError, isPlaceholderData: filtering } = query
  const loadNextPage = useCallback(
    () => fetchNextPage({ cancelRefetch: false }),
    [fetchNextPage],
  )
  useEffect(() => {
    const end = paginationRef.current
    if (end === null || !hasNextPage || filtering || isFetching || isFetchNextPageError) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadNextPage()
    }, { rootMargin: "0px 0px 320px" })
    observer.observe(end)
    return () => observer.disconnect()
  }, [from, hasNextPage, filtering, isFetching, isFetchNextPageError, loadNextPage])

  const libraryDetail: LibraryDetailOrigin = {
    pages: pagesLoaded,
    sequence: { books: books.map(({ bookId, title }) => ({ bookId, title })), total, nextCursor: query.data?.pages.at(-1)?.nextCursor ?? null },
  }
  useLibraryReturnAnchor(from, filtering ? 0 : pagesLoaded, { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage: loadNextPage })
  const narrowFilters = hasNarrowingFilters(filters)
  const hasQueryFilters = narrowFilters || filters.sort !== "recent-added"
  const isEmpty = query.data !== undefined && books.length === 0
  const shelfTitleText =
    currentShelf === null ? null : shelfTitle(currentShelf, shelves)
  const shelfCountValue =
    currentShelf === null ? null : shelfCount(currentShelf, shelves)
  const [selecting, setSelecting] = useState(false)
  const ready = !filtering && searchText.trim() === filters.q
  const selection = useBookSelection(ready ? books : [], from)
  const chips = libraryFilterSummary(filters)
  const scope = [shelfTitleText, ...chips.map(entry => entry.label)].filter(Boolean).join(" · ")
  const showEmptyLibrary =
    isEmpty && currentShelf === null && !hasQueryFilters
  const showEmptyShelf = isEmpty && currentShelf !== null && !hasQueryFilters
  const showFilteredEmpty = isEmpty && hasQueryFilters

  const searchAllBooks = () => {
    setSearchOpen(true)
    setSearchParams(
      buildLibrarySearchParams({
        ...filtersRef.current,
        q: searchText,
        shelf: null,
        tag: undefined,
        format: null,
        readingState: null,
        cursor: null,
      }),
      { state: { focusLibrarySearch: true } },
    )
    searchInputRef.current?.focus()
  }

  const clearFilters = () => {
    setSearchText("")
    const current = filtersRef.current
    // 清除筛选保留当前书架，只重置关键词、格式、状态与排序。
    setSearchParams(
      buildLibrarySearchParams({
        ...current,
        q: "",
        tag: undefined,
        format: null,
        readingState: null,
        sort: "recent-added",
        cursor: null,
      }),
      { replace: true },
    )
  }

  const toolbar = (
    <LibraryToolbar
      compact={compact}
      searchOpen={searchOpen}
      onSearchOpenChange={setSearchOpen}
      shelfTitle={shelfTitleText}
      count={total ?? (narrowFilters ? null : shelfCountValue)}
      filtering={filtering}
      onSelectBooks={!selecting && books.length && ready ? () => setSelecting(true) : undefined}
      searchText={searchText}
      searchInputRef={searchInputRef}
      onSearchChange={setSearchText}
      onClearSearch={() => {
        setSearchText("")
        commitFilters({ ...filtersRef.current, q: "", cursor: null })
      }}
      filters={filters}
      onFiltersChange={patchFilters}
      onClearFilters={clearFilters}
      viewMode={view.value.viewMode}
      onViewChange={(viewMode) => view.update({ viewMode })}
      onReturnToLibrary={currentShelf === null ? undefined : () => selectShelf(null)}
    />
  )

  const page = (
    <div
      className="iread-page iread-library"
      data-view-mode={view.value.viewMode}
      data-view-density={view.value.density}
      data-columns={String(view.value.columns)}
      data-cover-ratio={view.value.coverRatio}
      data-cover-radius={view.value.coverRadius}
      data-card-gap={view.value.cardGap}
      data-shelf-kind={currentShelf?.kind ?? "all"}
    >
      <div className="iread-page__content iread-library__content">
        {compact ? <>
          <h1 className="iread-sr-only" data-route-heading tabIndex={-1}>{shelfTitleText ?? "书库"}</h1>
          <ShelfShortcuts query={shelvesQuery} current={currentShelf} scopeTitle={shelfTitleText} showManagement={bottomNavigationOnly}
            onSelectShelf={selectShelf} />
        </> : toolbar}
        <nav aria-label="书库工具" className="iread-hub-row">
          <Button size="sm" variant="outline" asChild><ToolLink to="?tab=daily">阅读计划</ToolLink></Button>
          <Button size="sm" variant="outline" asChild><ToolLink to="?tab=content">剪藏与追更</ToolLink></Button>
          <Button size="sm" variant="outline" asChild><ToolLink to="?tab=audio">有声书</ToolLink></Button>
          <Button size="sm" variant="outline" asChild><ToolLink to="?tab=works">作品版本</ToolLink></Button>
        </nav>

        {(!showEmptyLibrary || selecting) && <div className="iread-library-scope">
          {chips.map(({ key, label }) => <Button key={key} variant="secondary" size="sm" className="iread-chip"
            aria-label={"移除条件 " + label} disabled={selection.locked}
            onClick={() => {
              if (key === "q") setSearchText("")
              patchFilters({ [key]: DEFAULT_LIBRARY_FILTERS[key] })
            }}><span>{label}</span><span aria-hidden>×</span></Button>)}
          {(chips.length > 0 || currentShelf) && <Dialog>
            <DialogTrigger asChild><Button size="sm" variant="outline" disabled={!ready || selection.locked}>保存为动态书架</Button></DialogTrigger>
            <DialogContent className="iread-smart-dialog">
              <DialogHeader><DialogTitle>保存为动态书架</DialogTitle>
                <DialogDescription>{scope}</DialogDescription></DialogHeader>
              <Suspense fallback={<p role="status">正在读取动态书架…</p>}>
                <SavedFilters filters={buildLibrarySearchParams(filters).toString()} expanded />
              </Suspense>
            </DialogContent>
          </Dialog>}
        </div>}
        {selecting && <Suspense fallback={<p role="status">正在加载批量操作…</p>}>
          <BatchActions key={from} {...selection.actions} scope={scope} trash={false}
            series={currentShelf?.kind === "series" ? currentShelf.name : undefined}
            exit={() => { selection.actions.clear(); setSelecting(false) }} />
        </Suspense>}
        <p className="iread-sr-only" role="status">{filtering ? "正在更新筛选结果" : ""}</p>
        <div className="iread-library__layout" aria-busy={filtering || undefined}>
          <div className="iread-library__main" inert={filtering}>
            {query.isPending ? (
              <BookGridSkeleton
                count={view.value.viewMode === "list" ? 5 : 12}
                label="正在加载书库"
              />
            ) : query.isError && query.data === undefined ? (
              <QueryError
                title="无法加载书库"
                error={query.error}
                onRetry={() => {
                  void query.refetch()
                }}
              />
            ) : showEmptyLibrary ? (
              <PageEmpty
                icon={Library}
                title="书库还没有图书"
                description={`上传 ${BOOK_FORMAT_NAMES} 后，图书会显示在这里。`}
                actions={compact ? undefined : [{ label: "上传图书", onClick: openUpload }]}
              />
            ) : showEmptyShelf && currentShelf?.kind === "favorites" ? (
              <PageEmpty
                icon={Heart}
                title="还没有收藏图书"
                description="可从图书卡片、列表或详情收藏整本书。"
                actions={[{ label: "浏览全部图书", onClick: () => selectShelf(null) }]}
              />
            ) : showEmptyShelf ? (
              <PageEmpty
                icon={BookmarkPlus}
                title="这个书架还没有书"
                description={
                  currentShelf?.kind === "collection"
                    ? "可以在图书的「更多」菜单里把书加入这个书架，也可以上传新图书。"
                    : currentShelf?.kind === "series"
                      ? "这个系列下暂时没有可显示的图书，可以浏览全部图书继续查找。"
                      : "当前范围内没有图书，可以浏览全部图书继续查找。"
                }
                actions={[
                  ...(compact ? [] : [{ label: "上传图书", onClick: openUpload }]),
                  {
                    label: "浏览全部图书",
                    onClick: () => {
                      selectShelf(null)
                    },
                    variant: "outline",
                  },
                ]}
              />
            ) : showFilteredEmpty ? (
              <PageEmpty
                icon={Search}
                title="没有匹配的图书"
                description="当前搜索或筛选条件下没有结果。"
                actions={[
                  ...(currentShelf !== null && filters.q !== "" ? [
                    { label: "搜全部图书", controls: !compact || searchOpen ? "library-search" : undefined, onClick: searchAllBooks },
                  ] : []),
                  {
                    label: "清除筛选",
                    onClick: clearFilters,
                    variant: "outline",
                  },
                ]}
              />
            ) : (
              <>
                <LibraryResults books={books} loadingMore={query.isFetchingNextPage}
                  viewKey={JSON.stringify([from, view.value, showAuthors, showSubtitle])}>
                  {visible => view.value.viewMode === "grid" ? (
                    <div className="iread-book-grid">
                      {visible.map((book) => (
                        <BookCard
                          key={book.bookId}
                          book={book}
                          from={from}
                          showAuthors={showAuthors}
                          showProgress={view.value.showProgress}
                          showFormat={view.value.showFormat}
                          showSubtitle={showSubtitle}
                          coverRatio={view.value.coverRatio}
                          selection={selecting ? selection.overlay(book) : undefined}
                          showActions={!selecting}
                          libraryDetail={libraryDetail}
                          onAddToShelf={(restoreFocus) => setShelfBook({ bookId: book.bookId, title: book.title, restoreFocus })}
                          onFeedback={(result) => feedback.report(book, result)}
                        />
                      ))}
                    </div>
                  ) : (
                    <ItemGroup className="iread-book-list">
                      {visible.map((book) => (
                        <BookListItem
                          key={book.bookId}
                          book={book}
                          from={from}
                          showAuthors={showAuthors}
                          showProgress={view.value.showProgress}
                          coverRatio={view.value.coverRatio}
                          selection={selecting ? selection.overlay(book) : undefined}
                          showActions={!selecting}
                          libraryDetail={libraryDetail}
                          onAddToShelf={(restoreFocus) => setShelfBook({ bookId: book.bookId, title: book.title, restoreFocus })}
                          onFeedback={(result) => feedback.report(book, result)}
                        />
                      ))}
                    </ItemGroup>
                  )}
                </LibraryResults>

                {isFetchNextPageError ? (
                  <QueryError
                    title="无法继续加载图书"
                    error={query.error}
                    onRetry={() => { void loadNextPage() }}
                  />
                ) : null}
                <div className="iread-library__pagination" ref={paginationRef}>
                  {!compact || hasNextPage || query.isFetchingNextPage ? <p className="iread-library__loaded" aria-live="polite">
                    已显示 {books.length} 本
                    {total !== null && !compact ? ` / 共 ${total} 本` : ""}
                    {query.isFetchingNextPage ? " · 正在加载" : ""}
                  </p> : null}
                </div>
              </>
            )}
          </div>
        </div>

        {shelfBook !== null ? (
          <AddToShelfDialog
            bookId={shelfBook.bookId}
            title={shelfBook.title}
            restoreFocus={shelfBook.restoreFocus}
            open
            onOpenChange={(open) => {
              if (!open) {
                setShelfBook(null)
              }
            }}
            onSaved={(message) => feedback.report(shelfBook, { action: "shelf", message })}
          />
        ) : null}
      </div>
      <BookActionNotices notices={feedback.notices} dismiss={feedback.dismiss} updateError={query.isRefetchError ? {
        title: "刷新书库失败",
        error: query.error,
        updatedAt: query.errorUpdatedAt,
        retrying: query.isFetching,
        retry: () => void query.refetch(),
      } : undefined} />
    </div>
  )

  return compact ? <>{toolbar}{page}</> : page
}
