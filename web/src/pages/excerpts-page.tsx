import { ToolLink } from "@/features/hub/tool-link"
import { useEffect, useState } from "react"
import { X } from "lucide-react"
import { useLocation, useSearchParams } from "react-router-dom"

import { SearchControl } from "@/components/app/search-control"
import { Button } from "@/components/ui/button"
import { ExcerptFilters } from "@/features/reader/excerpt-filters"
import { entryTypes, useReadingEntries } from "@/features/reader/reading-entries"
import { ReadingEntriesList, ReadingNotesExport } from "@/features/reader/reading-entries-view"
import { markColors } from "@/features/reader/reading-tools"
import { useEntryFilter } from "@/features/reader/use-entry-filter"

export function ExcerptsPage() {
  const [params, setParams] = useSearchParams()
  const bookId = params.get("book") ?? ""
  const location = useLocation()
  const keyword = typeof location.state?.excerptSearch === "string" ? location.state.excerptSearch : ""
  const [input, setInput] = useState(keyword)
  useEffect(() => {
    if (input.trim() === keyword) return
    const timer = window.setTimeout(() => {
      setParams(params, { replace: true, preventScrollReset: true,
        state: { ...location.state, excerptSearch: input.trim() } })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [input, keyword, location.state, params, setParams])
  const tag = params.get("tag") ?? ""
  const { filter, group, filtered } = useEntryFilter()
  const query = useReadingEntries(bookId, true, keyword, tag, filter)
  const key = JSON.stringify([bookId, keyword, tag, filter])
  const select = (values: Record<string, string>, clearSearch = false) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    if (clearSearch) setInput("")
    setParams(next, { replace: true, preventScrollReset: true,
      state: clearSearch ? { ...location.state, excerptSearch: "" } : location.state })
  }
  const first = query.data?.pages[0]
  const books = first?.books ?? []
  // 标签过滤可能同时缩小候选书目，仍要标清是哪一本书没有匹配项。
  const [rememberedBook, setRememberedBook] = useState<{ id: string; title: string }>()
  const book = books.find(entry => entry.id === bookId)
  const bookLabel = book?.title || (rememberedBook?.id === bookId ? rememberedBook.title : "当前书籍")
  const [bookSearch, setBookSearch] = useState("")
  const search = bookSearch.trim().toLocaleLowerCase()
  const choices = [
    { value: "all", label: "全部书籍" },
    ...books.map(entry => ({ value: entry.id, label: entry.title })),
    ...(bookId && !book ? [{ value: bookId, label: bookLabel }] : []),
  ].filter(choice => choice.label.toLocaleLowerCase().includes(search))
  const chips = [
    { key: "book", label: "书籍", value: bookId && bookLabel },
    { key: "type", label: "类型", value: entryTypes[filter.type as keyof typeof entryTypes] },
    { key: "color", label: "颜色", value: markColors[filter.color as keyof typeof markColors] },
    { key: "tag", label: "标签", value: tag },
    { key: "search", label: "搜索", value: keyword },
  ].filter(item => item.value)
  const loaded = query.data?.pages.reduce((count, page) => count + page.items.length, 0)
  const total = first?.counts?.total ?? (query.hasNextPage ? undefined : loaded)
  const searching = Boolean(keyword || tag || filtered || bookId)
  return (
    <section className="iread-page iread-excerpts" aria-labelledby="excerpts-title">
      <h1 id="excerpts-title" className="iread-sr-only" data-route-heading tabIndex={-1}>书摘</h1>
      <div className="iread-page__content iread-excerpts__content">
        <nav aria-label="书摘工具" className="iread-hub-row">
          <Button size="sm" variant="outline" asChild><ToolLink to="?tab=review">每日回顾</ToolLink></Button>
        </nav>
        <header className="iread-excerpts__toolbar iread-panel">
          <SearchControl value={input} onValueChange={setInput}
            inputProps={{ "aria-label": "搜索书摘内容", placeholder: "搜索原文、笔记或章节", maxLength: 500 }} />
          <SearchControl value={bookSearch} onValueChange={setBookSearch}
            inputProps={{ "aria-label": "搜索书摘书籍", placeholder: "搜索书名" }}
            panel={{ kind: "picker", label: "按书籍筛选书摘", showLabel: true, selectedValue: bookId || "all",
              selectedLabel: bookId ? bookLabel : "全部书籍", choices,
              emptyLabel: "没有找到匹配的书籍。", onOpenChange: (open) => { if (!open) setBookSearch("") },
              onSelect: (value) => {
                if (value !== bookId) setRememberedBook(books.find(entry => entry.id === value))
                select({ book: value === "all" ? "" : value })
              } }} />
          <ExcerptFilters value={{ ...filter, tag }} apply={draft => {
            if (book) setRememberedBook(book)
            select({ ...draft })
          }} />
          <ReadingNotesExport menu tag={tag} key={key} filter={filter} bookId={bookId}
            bookTitle={bookId ? bookLabel : "全部书摘"} search={keyword}
            disabled={input.trim() !== keyword || !first?.items.length} />
          {chips.length > 0 && <div className="iread-excerpts__chips" role="group" aria-label="已选筛选条件">
            {chips.map(chip => <Button key={chip.key} size="sm" variant="secondary" className="iread-chip"
              title={chip.value} aria-label={"移除" + chip.label + "：" + chip.value}
              onClick={() => chip.key === "search" ? select({}, true) : select({ [chip.key]: "" })}>
              <span>{chip.value}</span><X />
            </Button>)}
            <Button variant="ghost" size="sm" className="iread-chip"
              onClick={() => select({ book: "", type: "", color: "", tag: "" }, true)}>清除筛选</Button>
          </div>}
        </header>
        <div className="iread-excerpts__summary">
          <h2>{searching ? "筛选结果" : "全部书摘"}
            {first && <span className="iread-excerpts__total" aria-live="polite">{total ?? ("已加载 " + loaded)}</span>}
          </h2>
          <select aria-label="分组" value={group} onChange={event => select({ group: event.target.value })}>
            <option value="date">按日期</option><option value="chapter">按章节</option>
          </select>
        </div>
        <ReadingEntriesList key={key} group={group} query={query} searching={searching} showBook />
      </div>
    </section>
  )
}
