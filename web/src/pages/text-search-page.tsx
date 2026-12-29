import { reflowableFormat } from "@/features/library/formats"
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useLocation, useSearchParams } from "react-router-dom"

import { SearchControl } from "@/components/app/search-control"
import { Button } from "@/components/ui/button"
import { QueryError } from "@/features/library/components/query-error"
import { apiGet, apiPost } from "@/lib/api"

interface IndexStatus {
  running: boolean
  checked: number
  total: number
  indexed: number
  failed: number
  skipped: number
  pending: number
}

interface TextMatch {
  bookId: string
  title: string
  format: string
  indexVersion: number
  fileVersion: string
  kind: "chapter" | "page" | "line"
  number: number
  excerpt: string
}

function matchLink(match: TextMatch) {
  const id = encodeURIComponent(match.bookId)
  const path = match.format === "pdf" || reflowableFormat(match.format) ? "/read/" + id : "/books/" + id + "/preview"
  const query = new URLSearchParams({ source: match.kind, at: String(match.number), version: match.fileVersion, index: String(match.indexVersion) })
  return path + "?" + query
}

function Highlight({ text, phrase }: { text: string; phrase: string }) {
  if (!phrase) return text
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return text.split(new RegExp("(" + escaped + ")", "iu")).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)
}

const path = "/api/v1/search/index"

export function TextSearchPage() {
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const relocate = typeof state?.relocate === "string" ? Array.from(state.relocate.trim()).slice(0, 60).join("") : ""
  const fromLibrary = typeof state?.fromLibrary === "string" ? state.fromLibrary : ""
  const back = fromLibrary ? "/library?" + fromLibrary : "/library"
  const keyword = params.get("q")?.trim() ?? relocate
  const [input, setInput] = useState(keyword)
  const [previous, setPrevious] = useState(keyword)
  if (previous !== keyword) {
    setPrevious(keyword)
    setInput(keyword)
  }
  function changeInput(value: string) {
    setInput(value)
    if (!value.trim() && keyword) {
      setParams({ scope: "text" }, { replace: true, state: { fromLibrary, focusTextSearch: true } })
    }
  }
  const index = useQuery({
    queryKey: ["text-search-index"],
    queryFn: ({ signal }) => apiGet<IndexStatus>(path, signal),
    refetchInterval: query => query.state.data?.running ? 1500 : false,
    retry: false,
  })
  const status = index.data
  const start = useMutation({
    mutationFn: () => apiPost<IndexStatus>(path),
    onSettled: () => index.refetch(),
  })
  const query = useInfiniteQuery({
    queryKey: ["text-search", keyword, status?.running ? "building" : status?.indexed],
    enabled: !!keyword && !!status,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => {
      const args = new URLSearchParams({ q: keyword })
      if (pageParam) args.set("before", pageParam)
      return apiGet<{ items: TextMatch[]; next: string | null }>("/api/v1/search?" + args, signal)
    },
    getNextPageParam: page => page.next,
    retry: false,
  })
  const matches = query.data?.pages.flatMap(page => page.items) ?? []
  return <section className="iread-page iread-excerpts iread-text-search" aria-labelledby="text-search-title">
    <div className="iread-page__content iread-excerpts__content">
      <header className="iread-excerpts__header">
        <h1 id="text-search-title" data-route-heading tabIndex={-1}>搜索正文</h1>
        <Button variant="ghost" asChild><Link to={back}>返回书库</Link></Button>
      </header>
      {relocate && <p role="status">正按原文片段查找新位置，请核对版本和上下文。旧书摘仍保留。</p>}
      <div className="iread-panel iread-search-summary">
      <form className="iread-excerpts__header" onSubmit={event => {
        event.preventDefault()
        if (keyword === input.trim()) void query.refetch()
        else setParams({ scope: "text", q: input.trim() }, { state: { fromLibrary, focusTextSearch: true } })
      }}>
        <SearchControl key={keyword} value={input} onValueChange={changeInput}
          inputProps={{ "aria-label": "搜索正文", autoFocus: state?.focusTextSearch === true, placeholder: "正文关键词", maxLength: 120 }} />
        <Button type="submit" disabled={!input.trim()}>搜索</Button>
      </form>
      {index.isPending && <p role="status">正在读取索引状态…</p>}
      {index.isError && <QueryError title="无法读取索引" error={index.error} onRetry={() => void index.refetch()} />}
      {status && <div className="iread-excerpts__header">
        <p role="status">{status.running ? `正在建立索引 ${status.checked} / ${status.total}` :
          `已索引 ${status.indexed} 本 · 待处理 ${status.pending} 本 · 跳过 ${status.skipped} 本 · 失败 ${status.failed} 本`}</p>
        <Button variant="outline" size="sm" disabled={start.isPending || status.running}
          onClick={() => start.mutate()}>补建正文索引</Button>
      </div>}
      <p className="iread-excerpts__status">索引保存在服务器上，仅搜索已提取的文字。扫描件和图片中的文字无法检索。</p>
      {start.isError && <QueryError title="索引未启动" error={start.error} onRetry={() => start.mutate()} />}
      </div>
      {keyword && <p role="status" className="iread-search-results-summary">
        全库正文 · “{keyword}” · 已显示 {matches.length} 条{query.hasNextPage ? "，还有更多" : ""}
      </p>}
      {keyword && query.isLoading && <p role="status">正在搜索正文…</p>}
      {query.isSuccess && !matches.length && <p role="status">没有找到“{keyword}”。可补建索引后重试。</p>}
      <ol className="iread-offline-library__list">{matches.map((item, i) =>
        <li key={i}><Link className="iread-excerpts__book" to={matchLink(item)}>
          <span className="iread-search-source">{item.format.toUpperCase()}</span>
          <strong>{item.title} · 第 {item.number} {{ chapter: "章", line: "行", page: "页" }[item.kind]}</strong>
          <p><Highlight text={item.excerpt} phrase={keyword} /></p>
        </Link></li>)}</ol>
      {query.isError && <QueryError title="搜索正文失败" error={query.error}
        onRetry={() => query.isFetchNextPageError ? void query.fetchNextPage() : void query.refetch()} />}
      {query.hasNextPage && !query.isError && <Button variant="outline" disabled={query.isFetchingNextPage}
        onClick={() => void query.fetchNextPage()}>加载更多结果</Button>}
    </div>
  </section>
}
