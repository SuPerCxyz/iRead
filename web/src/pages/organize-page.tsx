import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { fetchBookListPage } from "@/features/library/api"
import { Progress } from "@/components/ui/progress"
import { useBookSelection } from "@/features/library/components/book-selection"
import { SavedFilters } from "@/features/library/components/saved-filters"
import { BatchActions } from "@/features/library/components/batch-actions"
import { QueryError } from "@/features/library/components/query-error"
import { buildLibrarySearchParams, hasNarrowingFilters, libraryFilterSummary, parseLibraryFilters } from "@/features/library/filters"
import { formatProgressPercent, isDocumentFormat, type BookFormat } from "@/features/library/types"
import { apiGet } from "@/lib/api"

interface Volume {
  bookId: string
  title: string
  format: BookFormat
  seriesIndex?: number
  finished?: boolean
  canRead?: boolean
  canPreview?: boolean
  status?: string
  progressPercent?: number
  coverHref?: string
}

function readerPath(book: Volume) {
  const id = encodeURIComponent(book.bookId)
  return isDocumentFormat(book.format) ? "/books/" + id + "/preview" : "/read/" + id
}

function volumeHint(items: Volume[], i: number) {
  const index = items[i].seriesIndex
  if (index === undefined) return "未编号"
  const previous = items[i - 1]?.seriesIndex
  const repeated = index === previous || index === items[i + 1]?.seriesIndex ? " · 重复编号" : ""
  const gap = Number.isInteger(index) && previous !== undefined && Number.isInteger(previous) && index > previous + 1
      ? ` · 前面可能缺 ${index - previous - 1} 卷` : ""
  return `第 ${index} 卷${repeated}${gap}`
}

export function OrganizePage() {
  const [params] = useSearchParams()
  const filters = parseLibraryFilters(params)
  const trash = params.get("manage") === "trash"
  const series = params.get("manage") === "series" && filters.shelf?.kind === "series" ? filters.shelf.name : ""
  const back = "/library?" + buildLibrarySearchParams(filters)
  const constrained = !!series && hasNarrowingFilters(filters)
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("all")
  const books = useInfiniteQuery({
    queryKey: ["library", "selection", trash, filters],
    queryFn: ({ pageParam, signal }) => fetchBookListPage({ ...filters, cursor: pageParam, trash }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    enabled: !series || constrained,
    retry: false,
  })
  const volumes = useQuery({
    queryKey: ["library", "series-detail", series],
    queryFn: ({ signal }) => apiGet<{ items: Volume[] }>("/api/v1/series/detail?name=" + encodeURIComponent(series), signal),
    enabled: !!series,
    retry: false,
  })
  const query = series && (!constrained || !volumes.isSuccess) ? volumes : books
  const loaded = books.data?.pages.flatMap(page => page.books) ?? []
  const eligible = new Set(loaded.map(item => item.bookId))
  const allVolumes = volumes.data?.items ?? []
  const hints = new Map(allVolumes.map((volume, index) => [volume.bookId, volumeHint(allVolumes, index)]))
  const matching = constrained ? allVolumes.filter(item => eligible.has(item.bookId)) : allVolumes
  const items: Volume[] = series ? matching.filter(item => {
    if (!item.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) return false
    if (status === "all") return true
    return status === (item.finished ? "finished" : item.progressPercent != null ? "reading" : "unread")
  }) : loaded.map(book => ({
    ...book, progressPercent: book.progress?.progressPercent, coverHref: book.cover?.href,
  }))
  const selection = useBookSelection(items, JSON.stringify([params.toString(), search, status]))
  const finished = allVolumes.filter(item => item.finished).length
  const scope = [series, ...libraryFilterSummary(filters).map(entry => entry.label), search].filter(Boolean).join(" · ")
  const canRead = (item: Volume) => item.status === "ready" && (item.canRead || item.canPreview)
  const next = items.find(item => !item.finished && canRead(item))
  return <section className="iread-page iread-excerpts iread-organize" aria-labelledby="organize-title">
    <div className="iread-page__content iread-excerpts__content">
      <header className="iread-excerpts__header">
        <h1 id="organize-title" data-route-heading tabIndex={-1}>{series || (trash ? "回收站" : "批量整理")}</h1>
        <Button variant="ghost" asChild><Link to={back}>返回书库</Link></Button>
        {!trash && <Button variant="outline" asChild><Link to="/library?manage=trash">回收站</Link></Button>}
        {series && next && <Button asChild><Link to={readerPath(next)}>继续阅读 · {next.title}</Link></Button>}
      </header>
      {series ? <section className="iread-panel iread-series-tools">
        <p>按卷号排序 · 已读完 {finished} / {allVolumes.length} 本。可在图书详情修改系列名和卷号。</p>
        {!!allVolumes.length && <Progress aria-label="系列完成进度" value={finished / allVolumes.length * 100} />}
        <div className="iread-excerpts__header">
          <Input type="search" aria-label="在系列中搜索" placeholder="搜索卷名" value={search}
            disabled={selection.locked} onChange={event => setSearch(event.target.value)} />
          <select aria-label="系列阅读状态" value={status} disabled={selection.locked} onChange={e => setStatus(e.target.value)}>
            <option value="all">全部状态</option><option value="unread">未读</option>
            <option value="reading">在读</option><option value="finished">已读完</option>
          </select>
          <span role="status">当前显示 {items.length} 本{books.hasNextPage && constrained ? " · 仅搜索已加载卷" : ""}</span>
        </div>
        {constrained && <Button variant="ghost" size="sm" asChild><Link to={"/library?manage=series&series=" + encodeURIComponent(series)}>查看完整系列</Link></Button>}
      </section>
        : trash ? <p>移入回收站的图书保留原件和阅读记录。恢复后重新出现在书库中。</p>
          : <SavedFilters filters={buildLibrarySearchParams(filters).toString()} />}
      {scope && <p className="iread-scope-label">当前范围 · {scope}</p>}
      {query.isPending && <p role="status">正在读取图书…</p>}
      {query.isError && <QueryError title="读取失败" error={query.error}
        onRetry={() => books.isFetchNextPageError ? void books.fetchNextPage() : void query.refetch()} />}
      {query.isSuccess && !items.length && <p role="status">这里还没有图书。</p>}
      <BatchActions key={JSON.stringify([params.toString(), search, status])} {...selection.actions} series={filters.shelf?.kind === "series" ? filters.shelf.name : undefined} scope={scope} trash={trash} />
      <ul className="iread-offline-library__list">
        {items.map(item => <li key={item.bookId}>
          <label className="iread-excerpts__header">
            <input {...selection.input(item)} />
            <span className="iread-organize__cover" aria-hidden="true">
              {item.coverHref?.startsWith("/api/") && <img loading="lazy" src={item.coverHref} alt="" width={40} />}
            </span>
            <span className="iread-excerpts__book"><strong title={item.title}>{item.title}</strong>
              {series ? hints.get(item.bookId) + " · " : ""}{item.format.toUpperCase()} · {item.finished ? "已读完" :
                item.progressPercent != null ? formatProgressPercent(item.progressPercent) : "未读"}</span>
          </label>
          {series && <Progress aria-label={item.title + " 阅读进度"} value={item.finished ? 100 : item.progressPercent ?? 0} />}
          {!trash && <div className="iread-excerpts__header">
            <Button variant="ghost" asChild><Link to={"/books/" + encodeURIComponent(item.bookId)}>详情</Link></Button>
            {series && canRead(item) && <Button variant="outline" asChild><Link to={readerPath(item)}>阅读</Link></Button>}
          </div>}
        </li>)}
      </ul>
      {(!series || constrained) && books.hasNextPage && <Button variant="outline" disabled={books.isFetching}
        onClick={() => void books.fetchNextPage()}>加载更多图书</Button>}
    </div>
  </section>
}
