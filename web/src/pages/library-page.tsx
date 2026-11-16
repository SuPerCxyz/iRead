import {
  BookmarkPlus,
  LayoutGrid,
  Library,
  List,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState, useCallback } from "react"
import { Link, useLocation, useSearchParams } from "react-router-dom"

import { PageEmpty } from "@/components/app/page-empty"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ItemGroup } from "@/components/ui/item"
import { useAuth } from "@/features/auth/context"
import { BOOKS_PAGE_SIZE, fetchBookListPage } from "@/features/library/api"
import { BookCard } from "@/features/library/components/book-card"
import { BookGridSkeleton } from "@/features/library/components/book-grid-skeleton"
import { BookListItem } from "@/features/library/components/book-list-item"
import { LibraryFilterDrawer } from "@/features/library/components/library-filter-drawer"
import { LibraryFilterFields } from "@/features/library/components/library-filter-fields"
import { QueryError } from "@/features/library/components/query-error"
import {
  activeFilterCount,
  buildLibrarySearchParams,
  hasActiveFilters,
  hasNarrowingFilters,
  libraryFilterSummary,
  parseLibraryFilters,
  type LibraryFilters,
} from "@/features/library/filters"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { useLibraryViewSettings } from "@/features/library/settings/use-library-view-settings"
import { useShelves } from "@/features/library/shelves/hooks"
import {
  shelfCount,
  shelfTitle,
  type LibraryShelf,
} from "@/features/library/shelves/shelf"
import {
  ShelfMobileBar,
  ShelfSidebar,
} from "@/features/library/shelves/shelf-sidebar"
import type { BookSummary } from "@/features/library/types"
import { useUploads } from "@/features/uploads/context"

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

function shelfSignature(shelf: LibraryShelf | null): string {
  if (shelf === null) {
    return ""
  }
  switch (shelf.kind) {
    case "system":
      return `system:${shelf.key}`
    case "collection":
      return `collection:${shelf.collectionId}`
    case "series":
      return `series:${shelf.name}`
  }
  return ""
}

export function LibraryPage() {
  const { phase } = useAuth()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { openUpload } = useUploads()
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
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [shelfNotice, setShelfNotice] = useState<string | null>(null)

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
      setShelfNotice(null)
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
    if (document.activeElement !== searchInputRef.current) {
      setSearchText(filters.q)
    }
  }, [filters.q])

  // 选中的收藏被删除后回到全部图书，避免停在已不存在的书架。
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
    filters.format ?? "",
    filters.readingState ?? "",
    filters.sort,
    shelfSignature(currentShelf),
  ].join("\u0000")
  const previousFilterSignature = useRef(filterSignature)
  useEffect(() => {
    if (previousFilterSignature.current !== filterSignature) {
      previousFilterSignature.current = filterSignature
      window.scrollTo({ top: 0 })
    }
  }, [filterSignature])

  const query = useInfiniteQuery({
    queryKey: libraryQueryKeys.books({
      q: filters.q,
      format: filters.format,
      readingState: filters.readingState,
      sort: filters.sort,
      shelf: filters.shelf,
      cursor: filters.cursor,
      limit: filters.limit ?? BOOKS_PAGE_SIZE,
    }),
    queryFn: ({ pageParam, signal }) =>
      fetchBookListPage(
        {
          ...filters,
          limit: filters.limit ?? BOOKS_PAGE_SIZE,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: filters.cursor,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: phase === "authenticated",
  })

  useLoginOnAuthError(query.error)

  const books = collectBooks(query.data?.pages ?? [])
  const total = query.data?.pages[0]?.total ?? null
  const from = `${location.pathname}${location.search}`
  const activeCount = activeFilterCount(filters)
  const summary = libraryFilterSummary(filters)
  const narrowFilters = hasNarrowingFilters(filters)
  const hasQueryFilters = narrowFilters || filters.sort !== "recent-added"
  const isEmpty = !query.isPending && !query.isError && books.length === 0
  const shelfTitleText =
    currentShelf === null ? null : shelfTitle(currentShelf, shelves)
  const shelfCountValue =
    currentShelf === null ? null : shelfCount(currentShelf, shelves)
  const showEmptyLibrary =
    isEmpty && currentShelf === null && !hasQueryFilters
  const showEmptyShelf = isEmpty && currentShelf !== null && !hasQueryFilters
  const showFilteredEmpty = isEmpty && hasQueryFilters
  const showClearFilters = hasActiveFilters(filters)
  const summaryLabel =
    hasQueryFilters || (currentShelf === null && narrowFilters) ? "匹配" : "共"

  const clearFilters = () => {
    setSearchText("")
    const current = filtersRef.current
    // 清除筛选保留当前书架，只重置关键词、格式、状态与排序。
    setSearchParams(
      buildLibrarySearchParams({
        ...current,
        q: "",
        format: null,
        readingState: null,
        sort: "recent-added",
        cursor: null,
      }),
      { replace: true },
    )
  }

  return (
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
      <h1 className="iread-sr-only" data-route-heading tabIndex={-1}>
        书库
      </h1>

      <div className="iread-page__content iread-library__content">
        <ShelfMobileBar shelf={currentShelf} onSelectShelf={selectShelf} />

        <div className="iread-library__toolbar">
          <div className="iread-library__search">
            <Search aria-hidden="true" className="iread-library__search-icon" />
            <Input
              ref={searchInputRef}
              type="search"
              value={searchText}
              placeholder="搜索书名、作者或文件名"
              aria-label="搜索图书"
              className="iread-library__search-input"
              onChange={(event) => {
                setSearchText(event.target.value)
              }}
            />
            {searchText.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="iread-library__search-clear"
                aria-label="清除搜索"
                onClick={() => {
                  setSearchText("")
                  commitFilters({ ...filtersRef.current, q: "", cursor: null })
                  searchInputRef.current?.focus()
                }}
              >
                <X aria-hidden="true" />
              </Button>
            ) : null}
          </div>

          <div className="iread-library__filters-desktop">
            <LibraryFilterFields
              value={filters}
              onChange={patchFilters}
              idPrefix="library"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            className="iread-library__filter-trigger"
            onClick={() => {
              setDrawerOpen(true)
            }}
          >
            <SlidersHorizontal aria-hidden="true" />
            筛选与视图
            {activeCount > 0 ? `（${activeCount}）` : ""}
          </Button>

          <div className="iread-library__toolbar-end">
            <div
              className="iread-library__view-toggle"
              role="group"
              aria-label="书库视图"
            >
              <Button
                type="button"
                size="icon-sm"
                variant={view.value.viewMode === "grid" ? "secondary" : "ghost"}
                aria-label="网格视图"
                aria-pressed={view.value.viewMode === "grid"}
                onClick={() => {
                  view.update({ viewMode: "grid" })
                }}
              >
                <LayoutGrid aria-hidden="true" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant={view.value.viewMode === "list" ? "secondary" : "ghost"}
                aria-label="列表视图"
                aria-pressed={view.value.viewMode === "list"}
                onClick={() => {
                  view.update({ viewMode: "list" })
                }}
              >
                <List aria-hidden="true" />
              </Button>
            </div>

            <Button
              asChild
              variant="ghost"
              size="sm"
              className="iread-library__settings-button"
            >
              <Link to="/settings?group=bookshelf">视图设置</Link>
            </Button>
            {total !== null ? (
              <p className="iread-library__summary">
                {summaryLabel} {total} 本图书
              </p>
            ) : null}
          </div>
        </div>

        <div className="iread-library__layout">
          <ShelfSidebar shelf={currentShelf} onSelectShelf={selectShelf} />

          <div className="iread-library__main">
            {currentShelf !== null ? (
              <header className="iread-library__shelf-header">
                <div className="iread-library__shelf-heading">
                  <p className="iread-library__eyebrow">
                    {currentShelf.kind === "collection"
                      ? "收藏"
                      : currentShelf.kind === "series"
                        ? "系列"
                        : "智能范围"}
                  </p>
                  <h2 className="iread-library__shelf-title">
                    {shelfTitleText}
                  </h2>
                  <p className="iread-library__shelf-meta" data-shelf-meta>
                    {total !== null
                      ? `${total} 本图书`
                      : shelfCountValue !== null
                        ? `${shelfCountValue} 本图书`
                        : "正在统计"}
                    {hasQueryFilters ? "（已按当前筛选）" : ""}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    selectShelf(null)
                  }}
                >
                  返回全部图书
                </Button>
              </header>
            ) : null}

            {showClearFilters ? (
              <div
                className="iread-library__active-filters"
                aria-label="当前筛选"
              >
                <div className="iread-library__active-filter-list">
                  {summary.map((item) => (
                    <span
                      className="iread-library__active-filter"
                      key={item.key}
                      title={item.label}
                    >
                      {item.label}
                    </span>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={clearFilters}
                >
                  清除筛选
                </Button>
              </div>
            ) : null}

            {shelfNotice !== null ? (
              <p className="iread-library__notice" role="status">
                {shelfNotice}
              </p>
            ) : null}

            {query.isPending ? (
              <BookGridSkeleton
                count={view.value.viewMode === "list" ? 5 : 12}
                label="正在加载书库"
              />
            ) : query.isError && books.length === 0 ? (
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
                description="上传 EPUB、PDF、CBZ 或 CBR 后，图书会显示在这里。"
                actions={[
                  {
                    label: "上传图书",
                    onClick: openUpload,
                  },
                ]}
              />
            ) : showEmptyShelf ? (
              <PageEmpty
                icon={BookmarkPlus}
                title="这个书架还没有书"
                description={
                  currentShelf?.kind === "collection"
                    ? "可以在图书卡片的「加入书架」里把书放进这个收藏，或上传新图书。"
                    : currentShelf?.kind === "series"
                      ? "这个系列下暂时没有可显示的图书，可以浏览全部图书继续查找。"
                      : "当前范围内没有图书，可以浏览全部图书继续查找。"
                }
                actions={[
                  { label: "上传图书", onClick: openUpload },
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
                description="当前搜索或筛选条件下没有结果，可以清除筛选后查看全部图书。"
                actions={[
                  {
                    label: "清除筛选",
                    onClick: clearFilters,
                    variant: "outline",
                  },
                ]}
              />
            ) : (
              <>
                {query.isError ? (
                  <QueryError
                    title="刷新书库失败"
                    error={query.error}
                    onRetry={() => {
                      void query.refetch()
                    }}
                  />
                ) : null}

                <div
                  className="iread-library__results"
                  aria-busy={query.isFetchingNextPage}
                >
                  {view.value.viewMode === "grid" ? (
                    <div className="iread-book-grid">
                      {books.map((book) => (
                        <BookCard
                          key={book.bookId}
                          book={book}
                          from={from}
                          showAuthors={view.value.showAuthors}
                          showProgress={view.value.showProgress}
                          showFormat={view.value.showFormat}
                          showSubtitle={view.value.showSubtitle}
                          coverRatio={view.value.coverRatio}
                          showActions
                          showShelfAction
                          onShelfSaved={setShelfNotice}
                        />
                      ))}
                    </div>
                  ) : (
                    <ItemGroup
                      className="iread-book-list"
                      data-show-format={view.value.showFormat}
                      data-show-authors={view.value.showAuthors}
                      data-show-progress={view.value.showProgress}
                      data-show-subtitle={view.value.showSubtitle}
                    >
                      {books.map((book) => (
                        <BookListItem
                          key={book.bookId}
                          book={book}
                          from={from}
                          showAuthors={view.value.showAuthors}
                          showProgress={view.value.showProgress}
                          showFormat={view.value.showFormat}
                          showSubtitle={view.value.showSubtitle}
                          coverRatio={view.value.coverRatio}
                          showActions
                          showShelfAction
                          onShelfSaved={setShelfNotice}
                        />
                      ))}
                    </ItemGroup>
                  )}
                </div>

                <div className="iread-library__pagination">
                  <p className="iread-library__loaded" aria-live="polite">
                    已显示 {books.length} 本
                    {total !== null ? ` / 共 ${total} 本` : ""}
                  </p>
                  {query.hasNextPage ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={query.isFetchingNextPage}
                      onClick={() => {
                        void query.fetchNextPage()
                      }}
                    >
                      {query.isFetchingNextPage ? "正在加载" : "加载更多"}
                    </Button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>

        <LibraryFilterDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          filters={filters}
          onApply={(next) => {
            commitFilters(next)
          }}
          onClear={clearFilters}
        />
      </div>
    </div>
  )
}
