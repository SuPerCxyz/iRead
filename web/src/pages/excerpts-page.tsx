import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiGet } from "@/lib/api"
import { useLocation, useSearchParams } from "react-router-dom"

import { SearchControl } from "@/components/app/search-control"
import { useReadingEntries } from "@/features/reader/reading-entries"
import { useEntryFilter } from "@/features/reader/use-entry-filter"
import { ReadingEntriesList, ReadingNotesExport } from "@/features/reader/reading-entries-view"

export function ExcerptsPage() {
  const [params, setParams] = useSearchParams()
  const bookId = params.get("book") ?? ""
  const location = useLocation()
  const [input, setInput] = useState<string>(() => typeof location.state?.excerptSearch === "string" ? location.state.excerptSearch : "")
  const [keyword, setKeyword] = useState(input.trim())
  useEffect(() => {
    if (input.trim() === keyword) return
    const timer = window.setTimeout(() => {
      setKeyword(input.trim())
      setParams(params, { replace: true, preventScrollReset: true,
        state: { ...location.state, excerptSearch: input.trim() } })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [input, keyword, location.state, params, setParams])
  const tag = params.get("tag") ?? ""
  const tags = useQuery({ queryKey: ["library", "tags"], queryFn: ({ signal }) => apiGet<{ items: string[] }>("/api/v1/tags", signal), retry: false })
  const { filter, controls, group, filtered } = useEntryFilter()
  const query = useReadingEntries(bookId, true, keyword, tag, filter)
  const key = JSON.stringify([bookId, keyword, tag, filter])
  const select = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true, state: location.state })
  }
  const books = query.data?.pages[0]?.books ?? []
  const book = books.find(entry => entry.id === bookId)
  const [bookSearch, setBookSearch] = useState("")
  const search = bookSearch.trim().toLocaleLowerCase()
  const choices = [
    { value: "all", label: "全部书籍" },
    ...books.map(entry => ({ value: entry.id, label: entry.title })),
    ...(bookId && !book ? [{ value: bookId, label: "当前书籍" }] : []),
  ].filter(choice => choice.label.toLocaleLowerCase().includes(search))

  return (
    <section className="iread-page iread-excerpts" aria-labelledby="excerpts-title">
      <h1 id="excerpts-title" className="iread-sr-only" data-route-heading tabIndex={-1}>书摘</h1>
      <div className="iread-page__content iread-excerpts__content">
        <header className="iread-excerpts__header iread-panel">
          {controls}
          {tags.isError && <span role="alert">标签加载失败。<button type="button" onClick={() => void tags.refetch()}>重试标签</button></span>}
          <SearchControl value={bookSearch} onValueChange={setBookSearch}
            inputProps={{ "aria-label": "搜索书摘书籍", placeholder: "搜索书名" }}
            panel={{ kind: "picker", label: "按书籍筛选书摘", selectedValue: bookId || "all",
              selectedLabel: bookId ? (book?.title ?? "当前书籍") : "全部书籍", choices,
              emptyLabel: "没有找到匹配的书籍。", onOpenChange: (open) => { if (!open) setBookSearch("") },
              onSelect: (value) => select("book", value === "all" ? "" : value) }} />
          <SearchControl value={input} onValueChange={setInput}
            inputProps={{ "aria-label": "搜索书摘内容", placeholder: "原文、笔记或章节", maxLength: 500 }} />
          {(tag || !!tags.data?.items.length) && <label>图书标签
            <select value={tag} onChange={e => select("tag", e.target.value)}>
              <option value="">全部标签</option>
              {[...new Set([tag, ...(tags.data?.items ?? [])])].filter(Boolean).map(name => <option key={name}>{name}</option>)}
            </select>
          </label>}
          <ReadingNotesExport tag={tag} key={key} filter={filter} bookId={bookId}
            bookTitle={book?.title ?? "全部书摘"} search={keyword}
            disabled={input.trim() !== keyword || !query.data?.pages[0]?.items.length} />
          {(bookId || input || filtered || tag) && <button type="button" onClick={() => {
            setInput("")
            setKeyword("")
            setParams({}, { replace: true })
          }}>清除筛选</button>}
        </header>
        <ReadingEntriesList key={key} group={group} query={query} searching={Boolean(keyword || tag || filtered || bookId)} showBook />
      </div>
    </section>
  )
}
