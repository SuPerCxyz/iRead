import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiGet } from "@/lib/api"
import { useSearchParams } from "react-router-dom"

import { SearchControl } from "@/components/app/search-control"
import { useReadingEntries } from "@/features/reader/reading-entries"
import { ReadingEntriesList, ReadingNotesExport } from "@/features/reader/reading-entries-view"

export function ExcerptsPage() {
  const [params, setParams] = useSearchParams()
  const bookId = params.get("book") ?? ""
  const [input, setInput] = useState("")
  const [keyword, setKeyword] = useState("")
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(input.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [input])
  const tag = params.get("tag") ?? ""
  const tags = useQuery({ queryKey: ["library", "tags"], queryFn: ({ signal }) => apiGet<{ items: string[] }>("/api/v1/tags", signal), retry: false })
  const query = useReadingEntries(bookId, true, keyword, tag)
  const select = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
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
        <header className="iread-excerpts__header">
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
          <ReadingNotesExport tag={tag} key={JSON.stringify([bookId, keyword, tag])} bookId={bookId}
            bookTitle={book?.title ?? "全部书摘"} search={keyword}
            disabled={input.trim() !== keyword || !query.data?.pages[0]?.items.length} />
        </header>
        <ReadingEntriesList key={JSON.stringify([bookId, keyword, tag])} query={query} searching={Boolean(keyword || tag)} showBook />
      </div>
    </section>
  )
}
