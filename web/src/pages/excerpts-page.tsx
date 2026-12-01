import { useState } from "react"
import { useSearchParams } from "react-router-dom"

import { SearchControl } from "@/components/app/search-control"
import { useReadingEntries } from "@/features/reader/reading-entries"
import { ReadingEntriesList, ReadingNotesExport } from "@/features/reader/reading-entries-view"

export function ExcerptsPage() {
  const [params, setParams] = useSearchParams()
  const bookId = params.get("book") ?? ""
  const query = useReadingEntries(bookId)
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
              onSelect: (value) => setParams(value === "all" ? {} : { book: value }, { replace: true }) }} />
          {book ? <ReadingNotesExport key={bookId} bookId={bookId} bookTitle={book.title} /> : null}
        </header>
        <ReadingEntriesList key={bookId} query={query} showBook />
      </div>
    </section>
  )
}
