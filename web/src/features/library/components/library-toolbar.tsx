import { Check, EllipsisVertical, LayoutGrid, List } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { useState, type RefObject } from "react"
import { Link } from "react-router-dom"

import { AppTopbar } from "@/app/app-topbar"
import { SearchControl } from "@/components/app/search-control"
import { Button } from "@/components/ui/button"
import { DOWNLOADED_BOOKS_PATH } from "@/features/offline/routes"
import { useIsMobile } from "@/hooks/use-mobile"

import { buildLibrarySearchParams, activeFilterCount, hasNarrowingFilters, libraryFilterSummary, type LibraryFilters } from "../filters"
import type { LibraryViewMode } from "../settings/model"
import { LibraryFilterFields } from "./library-filter-fields"

const viewModes = [
  { value: "grid", label: "网格视图", icon: LayoutGrid },
  { value: "list", label: "列表视图", icon: List },
] as const

type FilterFields = Pick<LibraryFilters, "format" | "readingState" | "sort">

interface LibraryToolbarProps {
  shelfTitle: string | null
  count: number | null
  filtering: boolean
  searchText: string
  searchInputRef: RefObject<HTMLInputElement | null>
  onSearchChange: (value: string) => void
  onClearSearch: () => void
  onSelectBooks?: () => void
  compact: boolean
  searchOpen: boolean
  onSearchOpenChange: (open: boolean) => void
  filters: LibraryFilters
  onFiltersChange: (patch: Partial<LibraryFilters>) => void
  onClearFilters: () => void
  viewMode: LibraryViewMode
  onViewChange: (value: LibraryViewMode) => void
  onReturnToLibrary?: () => void
}

export function LibraryToolbar({ shelfTitle, count, filtering, searchText, searchInputRef, onSearchChange, onClearSearch,
  compact, onSelectBooks, searchOpen, onSearchOpenChange, filters, onFiltersChange, onClearFilters,
  viewMode, onViewChange, onReturnToLibrary }: LibraryToolbarProps) {
  const mobile = useIsMobile()
  const [draft, setDraft] = useState<FilterFields | null>(null)
  const activeCount = activeFilterCount(filters)
  const conditions = libraryFilterSummary(draft ? { ...filters, ...draft } : filters)
  const scope = shelfTitle ?? "书库"
  const manage = buildLibrarySearchParams({ ...filters, q: searchText.trim(), cursor: null })
  const origin = { fromLibrary: manage.toString() }
  const fullText = "/library?scope=text&q=" + encodeURIComponent(Array.from(searchText.trim()).slice(0, 120).join(""))
  manage.set("manage", filters.shelf?.kind === "series" ? "series" : "batch")
  const manageUrl = "/library?" + manage
  const manageLabel = filters.shelf?.kind === "series" ? "管理系列" : "批量整理"
  const countPrefix = filtering ? "显示" : hasNarrowingFilters(filters) ? "匹配" : "共"
  const countLabel = count === null ? null : `${countPrefix} ${count} 本图书`

  const search = (
    <div className="iread-library__search">
      <SearchControl value={searchText} onValueChange={onSearchChange} onClear={onClearSearch} inputRef={searchInputRef}
        searchPopup={compact ? { open: searchOpen, onOpenChange: onSearchOpenChange } : undefined}
        inputProps={{ id: "library-search", "aria-label": "搜索图书", placeholder: "书名、作者、ISBN、系列或文件名",
          "aria-describedby": shelfTitle === null ? undefined : "library-search-scope" }}
        panel={{
          kind: "filters",
          label: "筛选与排序",
          activeCount,
          onOpenChange: (open) => setDraft(open && mobile ? {
            format: filters.format, readingState: filters.readingState, sort: filters.sort,
          } : null),
          renderFields: (close) => <>
            <LibraryFilterFields value={draft ?? filters} idPrefix="library" onChange={(patch) => {
              if (draft) setDraft({ ...draft, ...patch })
              else onFiltersChange(patch)
            }} />
            {conditions.length > 0 ? <div className="iread-library__active-filter-list" aria-label="当前筛选">
              {conditions.map(({ key, label }) => <span className="iread-library__active-filter" key={key} title={label}>{label}</span>)}
            </div> : null}
            {draft || conditions.length > 0 ? <div className="iread-library__filter-actions">
              {draft ? <Button type="button" size="sm" onClick={() => {
                onFiltersChange(draft)
                close()
              }}>应用筛选</Button> : null}
              {conditions.length > 0 ? <Button type="button" size="sm" variant="ghost" onClick={() => {
                onClearFilters()
                close()
              }}>清除筛选</Button> : null}
            </div> : null}
          </>,
        }} />
      {shelfTitle !== null ? <span id="library-search-scope" className="iread-sr-only">在「{shelfTitle}」内搜索</span> : null}
    </div>
  )

  const overflow = (
    <div className="iread-library__toolbar-overflow">
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <Button type="button" variant={compact ? "ghost" : "outline"} size="icon" aria-label="更多书库操作" title="更多书库操作">
            <EllipsisVertical aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="iread-book-actions__menu" align="end" sideOffset={6} collisionPadding={12}>
            <DropdownMenu.RadioGroup value={viewMode} onValueChange={(value) => onViewChange(value === "list" ? "list" : "grid")}>
              {viewModes.map(({ value, label, icon: Icon }) => (
                <DropdownMenu.RadioItem key={value} value={value} className="iread-book-actions__item">
                  <Icon aria-hidden="true" />{label}
                  <DropdownMenu.ItemIndicator><Check aria-hidden="true" /></DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
            {onSelectBooks && <DropdownMenu.Item className="iread-book-actions__item" onSelect={onSelectBooks}>多选</DropdownMenu.Item>}
            <DropdownMenu.Item asChild className="iread-book-actions__item"><Link to={manageUrl}>{manageLabel}</Link></DropdownMenu.Item>
            <DropdownMenu.Item asChild className="iread-book-actions__item">
              <Link to={fullText} state={origin}>搜索正文</Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild className="iread-book-actions__item"><Link to={DOWNLOADED_BOOKS_PATH}>已下载</Link></DropdownMenu.Item>
            <DropdownMenu.Item asChild className="iread-book-actions__item"><Link to="/settings?group=bookshelf">视图设置</Link></DropdownMenu.Item>
            {onReturnToLibrary ? <DropdownMenu.Item className="iread-book-actions__item" onSelect={onReturnToLibrary}>
              返回全部图书
            </DropdownMenu.Item> : null}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )

  const summary = countLabel === null ? null : <p className="iread-library__summary"
    data-shelf-meta={shelfTitle === null ? undefined : ""} aria-label={compact ? countLabel : undefined}
    title={compact ? countLabel : undefined}>{compact ? `${count} 本` : countLabel}</p>

  if (compact) {
    return (
      <AppTopbar compact>
        {summary}
        {search}
        {overflow}
      </AppTopbar>
    )
  }

  return (
    <header className="iread-library__toolbar">
      <div className="iread-library__scope">
        <h1 className="iread-library__scope-title" title={scope} data-route-heading tabIndex={-1}>{scope}</h1>
        {summary}
      </div>
      {search}
      <div className="iread-library__toolbar-end">
        <div className="iread-library__view-toggle" role="group" aria-label="书库视图">
          {viewModes.map(({ value, label, icon: Icon }) => (
            <Button type="button" size="icon-sm" key={value} variant={viewMode === value ? "secondary" : "ghost"}
              aria-label={label} aria-pressed={viewMode === value} onClick={() => onViewChange(value)}>
              <Icon aria-hidden="true" />
            </Button>
          ))}
        </div>
        {onSelectBooks && <Button size="sm" variant="outline" onClick={onSelectBooks}>多选</Button>}
        <Button asChild variant="ghost" size="sm"><Link to={manageUrl}>{manageLabel}</Link></Button>
        <Button asChild variant="ghost" size="sm"><Link to={fullText} state={origin}>搜索正文</Link></Button>
        <Button asChild variant="ghost" size="sm"><Link to={DOWNLOADED_BOOKS_PATH}>已下载</Link></Button>
        <Button asChild variant="ghost" size="sm"><Link to="/settings?group=bookshelf">视图设置</Link></Button>
        {onReturnToLibrary ? <Button type="button" size="sm" variant="outline" onClick={onReturnToLibrary}>返回全部图书</Button> : null}
      </div>
      {overflow}
    </header>
  )
}
