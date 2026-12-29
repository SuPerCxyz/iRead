import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { fetchBookListPage } from "@/features/library/api"
import { BatchActions } from "@/features/library/components/batch-actions"
import { QueryError } from "@/features/library/components/query-error"
import { buildLibrarySearchParams, parseLibraryFilters } from "@/features/library/filters"
import { formatProgressPercent, isDocumentFormat, type BookFormat } from "@/features/library/types"
import { apiGet, apiPut, apiRequest } from "@/lib/api"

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
  const books = useInfiniteQuery({
    queryKey: ["library", "selection", trash, filters],
    queryFn: ({ pageParam, signal }) => fetchBookListPage({ ...filters, cursor: pageParam, trash }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    enabled: !series,
    retry: false,
  })
  const volumes = useQuery({
    queryKey: ["library", "series-detail", series],
    queryFn: ({ signal }) => apiGet<{ items: Volume[] }>("/api/v1/series/detail?name=" + encodeURIComponent(series), signal),
    enabled: !!series,
    retry: false,
  })
  const [locked, setLocked] = useState(false)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const query = series ? volumes : books
  const items: Volume[] = series ? volumes.data?.items ?? [] : books.data?.pages.flatMap(page => page.books.map(book => ({
    ...book, progressPercent: book.progress?.progressPercent, coverHref: book.cover?.href,
  }))) ?? []
  const selected = items.filter(item => selection.has(item.bookId))
  const canRead = (item: Volume) => item.status === "ready" && (item.canRead || item.canPreview)
  const next = items.find(item => !item.finished && canRead(item))
  return <section className="iread-page iread-excerpts" aria-labelledby="organize-title">
    <div className="iread-page__content iread-excerpts__content">
      <header className="iread-excerpts__header">
        <h1 id="organize-title" data-route-heading tabIndex={-1}>{series || (trash ? "回收站" : "批量整理")}</h1>
        <Button variant="ghost" asChild><Link to={back}>返回书库</Link></Button>
        {!trash && <Button variant="outline" asChild><Link to="/library?manage=trash">回收站</Link></Button>}
        {series && next && <Button asChild><Link to={readerPath(next)}>继续阅读 · {next.title}</Link></Button>}
      </header>
      {series ? <p>按卷号排序 · 已读完 {items.filter(item => item.finished).length} / {items.length} 本。可在图书详情修改系列名和卷号。</p>
        : trash ? <p>移入回收站的图书保留原件和阅读记录。恢复后重新出现在书库中。</p>
          : <SavedFilters filters={buildLibrarySearchParams(filters).toString()} />}
      {query.isPending && <p role="status">正在读取图书…</p>}
      {query.isError && <QueryError title="读取失败" error={query.error}
        onRetry={() => books.isFetchNextPageError ? void books.fetchNextPage() : void query.refetch()} />}
      {query.isSuccess && !items.length && <p role="status">这里还没有图书。</p>}
      <BatchActions lock={setLocked} selected={selected} trash={trash} count={items.length}
        all={() => setSelection(new Set(items.map(item => item.bookId)))} clear={() => setSelection(new Set())} />
      <ul className="iread-offline-library__list">
        {items.map((item, i) => <li key={item.bookId}>
          <label className="iread-excerpts__header">
            <input type="checkbox" disabled={locked} checked={selection.has(item.bookId)} onChange={event => {
              const updated = new Set(selection)
              if (event.target.checked) updated.add(item.bookId)
              else updated.delete(item.bookId)
              setSelection(updated)
            }} />
            {item.coverHref?.startsWith("/api/") && <img loading="lazy" src={item.coverHref} alt="" width={40} />}
            <span className="iread-excerpts__book"><strong>{item.title}</strong><br />
              {series ? volumeHint(items, i) + " · " : ""}{item.format.toUpperCase()} · {item.finished ? "已读完" :
                item.progressPercent ? formatProgressPercent(item.progressPercent) : "未读"}</span>
          </label>
          {!trash && <div className="iread-excerpts__header">
            <Button variant="ghost" asChild><Link to={"/books/" + encodeURIComponent(item.bookId)}>详情</Link></Button>
            {series && canRead(item) && <Button variant="outline" asChild><Link to={readerPath(item)}>阅读</Link></Button>}
          </div>}
        </li>)}
      </ul>
      {!series && books.hasNextPage && <Button variant="outline" disabled={books.isFetching}
        onClick={() => void books.fetchNextPage()}>加载更多图书</Button>}
    </div>
  </section>
}

const key = "iread:smart-shelves:v1"

function storedFilters() {
  const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
  if (!Array.isArray(value)) throw new Error()
  return value.filter((item): item is { name: string; params: string } =>
    item && typeof item.name === "string" && typeof item.params === "string")
}

function SavedFilters({ filters }: { filters: string }) {
  const tags = useQuery({
    queryKey: ["library", "tags"],
    queryFn: ({ signal }) => apiGet<{ items: string[] }>("/api/v1/tags", signal),
    retry: false,
  })
  const client = useQueryClient()
  const endpoint = "/api/v1/library/saved-filters"
  const keyRemote = ["library", "saved-filters"]
  type Remote = { items: { id: string; name: string; params: string }[] }
  const remote = useQuery({
    queryKey: keyRemote, queryFn: ({ signal }) => apiGet<Remote>(endpoint, signal), retry: false,
  })
  const sync = useMutation({
    mutationFn: (item: { id: string } | { name: string; params: string }) => "id" in item
      ? apiRequest<Remote>(endpoint + "?id=" + encodeURIComponent(item.id), { method: "DELETE" })
      : apiPut<Remote>(endpoint, item),
    onSuccess: data => client.setQueryData(keyRemote, data),
  })
  const [saved, setSaved] = useState(() => {
    try { return storedFilters() } catch { return null }
  })
  const [name, setName] = useState("")
  const [failed, setFailed] = useState(false)
  function update(shelf: string, remove: boolean) {
    try {
      const next = storedFilters().filter(item => item.name !== shelf)
      if (!remove) next.push({ name: shelf, params: filters })
      localStorage.setItem(key, JSON.stringify(next))
      setSaved(next)
      setName("")
      setFailed(false)
    } catch { setFailed(true) }
  }
  return <details>
    <summary>标签和动态书架</summary>
    {tags.isError && <QueryError title="标签加载失败" error={tags.error} onRetry={() => void tags.refetch()} />}
    <div className="iread-excerpts__header">
      {tags.data?.items.map(tag => <Button key={tag} asChild variant="ghost"><Link to={"/library?tag=" + encodeURIComponent(tag)}>#{tag}</Link></Button>)}
    </div>
    <p>仅本机保存时，新书匹配当前条件会自动显示。选择同步会将书架名称和筛选条件传到书库服务器，供其他设备访问。</p>
    {remote.isError && <QueryError title="无法读取已同步书架" error={remote.error} onRetry={() => void remote.refetch()} />}
    {sync.isError && <p role="alert">{sync.error.message}</p>}
    {remote.data?.items.map(item => <div key={item.id} className="iread-excerpts__header">
      <Button asChild variant="outline"><Link to={"/library?" + item.params}>已同步 · {item.name}</Link></Button>
      <Button variant="ghost" disabled={sync.isPending} onClick={() => sync.mutate({ id: item.id })}>移除已同步书架</Button>
    </div>)}
    {(!saved || failed) && <p role="alert">无法访问本机保存的书架，请检查浏览器存储权限。</p>}
    <form className="iread-excerpts__header" onSubmit={event => {
      event.preventDefault()
      if (name.trim() && saved && !saved.some(item => item.name === name.trim())) update(name.trim(), false)
    }}>
      <Input aria-label="动态书架名称" value={name} onChange={event => setName(event.target.value)} maxLength={60} />
      <Button disabled={!name.trim() || !saved || saved.some(item => item.name === name.trim())}>保存动态书架</Button>
    </form>
    {saved?.map(item => <div className="iread-excerpts__header" key={item.name}>
      <Button asChild variant="outline"><Link to={"/library?" + item.params}>{item.name}</Link></Button>
      {!remote.data?.items.some(other => other.name === item.name && other.params === item.params) &&
        <Button variant="ghost" disabled={sync.isPending || !remote.data} onClick={() => sync.mutate(item)}>同步这组条件</Button>}
      <Button variant="ghost" onClick={() => update(item.name, true)}>移除书架</Button>
    </div>)}
  </details>
}
