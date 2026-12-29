import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/features/auth/context"
import { offlineGeneration } from "@/features/offline/access"
import { cancelOfflineDownload, startOfflineDownload } from "@/features/offline/downloads"
import { DOWNLOADED_BOOKS_PATH } from "@/features/offline/routes"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { readingEntriesKey } from "@/features/reader/reading-tools"
import { readingQueryKeys } from "@/features/reading/query-keys"
import { apiGet, apiPost } from "@/lib/api"

import { fetchBookDetail, refreshBookMetadata } from "../api"
import { describeApiError } from "../errors"
import { libraryQueryKeys } from "../query-keys"
import { AlertDialogConfirm } from "../shelves/confirm-dialog"
import { isDocumentFormat, type BookFormat, type BookSummary } from "../types"

const labels = {
  finish: "标为已读完", unfinish: "撤销手动读完标记", favorite: "加入收藏", unfavorite: "取消收藏",
  trash: "移入回收站", restore: "恢复到书库", tag: "添加标签", untag: "移除标签",
  download: "下载所选图书", metadata: "联网补全书目和封面",
}
type Action = keyof typeof labels
interface Item { bookId: string; title: string; format: BookFormat }
interface Props { selected: Item[]; count: number; all: () => void; clear: () => void; trash: boolean; lock: (value: boolean) => void }
interface Consent {
  private: boolean
  metadataQuery: { title?: string; author?: string; isbn?: string }
}

export function BatchActions({ selected, count, all, clear, trash, lock }: Props) {
  const client = useQueryClient()
  const { devNoAuth } = useAuth()
  const [tag, setTag] = useState("")
  const [target, setTarget] = useState<{ action: Action; books: Item[] } | null>(null)
  const [message, setMessage] = useState("")
  const [reports, setReports] = useState<{ title: string; result: string }[]>([])
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  const operation = useMutation({
    onMutate: () => lock(true),
    mutationFn: async ({ action, books }: { action: Action; books: Item[] }) => {
      const signal = (active.current = new AbortController()).signal
      if (action !== "download" && action !== "metadata") {
        const response = await apiPost<{ updated: number }>("/api/v1/books/batch", {
          action, bookIds: books.map(item => item.bookId), tag: action === "tag" || action === "untag" ? tag.trim() : undefined,
        }, signal)
        if (action === "trash" || action === "restore") {
          const ids = new Set(books.map(item => item.bookId))
          client.setQueriesData<BookSummary>({ predicate: query => {
            const [root, kind, id] = query.queryKey
            return kind === "book" && typeof id === "string" && ids.has(id) &&
              (root === readerQueryKeys.root[0] || root === libraryQueryKeys.root[0])
          } }, previous => previous && ({ ...previous, trashed: action === "trash" }))
        }
        return `已处理 ${response.updated} 本图书。`
      }
      setTarget(null)
      const generation = offlineGeneration()
      for (const [index, item] of books.entries()) {
        if (signal.aborted || generation !== offlineGeneration()) return "已停止，已完成的操作仍保留。"
        setMessage(`正在处理 ${index + 1} / ${books.length} · ${item.title}`)
        const record = (result: string) => setReports(old => [...old, { title: item.title, result }])
        try {
          if (action === "metadata") {
            const permission = await apiGet<Consent>("/api/v1/books/" + encodeURIComponent(item.bookId) + "/privacy", signal)
            if (permission.private !== false) { record("私密书籍，已跳过"); continue }
            const result = await refreshBookMetadata(item.bookId)
            const fields = [...result.filledFields, ...(result.coverFilled ? ["封面"] : [])]
            record((fields.length ? "已补全 " + fields.join("、") : "没有可补全的字段") +
              (result.failedSources.length ? " · 部分来源失败，可单独重试" : ""))
          } else if (isDocumentFormat(item.format)) record("该格式暂不支持离线")
          else {
            const detail = await fetchBookDetail(item.bookId, signal)
            if (!detail.readingCapabilities.canRead) { record("图书尚不可读"); continue }
            if (signal.aborted || generation !== offlineGeneration()) return "已停止。"
            const cancel = () => cancelOfflineDownload(item.bookId)
            signal.addEventListener("abort", cancel, { once: true })
            try { record(await startOfflineDownload(detail) ?? "已有下载任务") }
            finally { signal.removeEventListener("abort", cancel) }
          }
        } catch (error) {
          if (!signal.aborted) record(describeApiError(error, { fallback: "处理失败，请重新选择该书重试。" }))
        }
      }
      return signal.aborted ? "已停止，已完成的操作仍保留。" : "处理结束，请查看逐本结果。"
    },
    onSuccess: result => { setMessage(result); setTarget(null); clear() },
    onSettled: async () => {
      active.current = null
      lock(false)
      await Promise.all([libraryQueryKeys.root, readingQueryKeys.root, readingEntriesKey, ["text-search"], ["text-search-index"]]
        .map(queryKey => client.invalidateQueries({ queryKey })))
    },
  })

  function actionButton(action: Action) {
    return <Button key={action} variant="outline" size="sm"
      disabled={operation.isPending || !selected.length || selected.length > 1000 ||
        ((action === "tag" || action === "untag") && !tag.trim())}
      onClick={() => {
        operation.reset()
        setMessage("")
        setReports([])
        setTarget({ action, books: selected })
      }}>{labels[action]}</Button>
  }
  const description = target?.action === "trash" ? "原件和阅读记录会保留。本机离线包请在“已下载”中另行移除。"
    : target?.action === "unfinish" ? "仅撤销手动设置的已读完标记，自动判定的读完状态及阅读进度保留。"
    : target?.action === "metadata" ? "将按书向已配置的联网服务发送书名、作者和 ISBN 并请求候选封面。私密书籍跳过。已发出的请求无法撤回。"
    : target?.action === "download" ? "将依次下载支持离线的图书。离开此页会中止剩余队列。"
    : target?.action === "tag" || target?.action === "untag" ? "标签 “" + tag.trim() + "”" : "将对本次选择的全部图书生效。"

  return <>
    {count > 0 && <div className="iread-excerpts__header">
      <Button variant="ghost" size="sm" disabled={operation.isPending} onClick={all}>选择已加载的 {count} 本</Button>
      <Button variant="ghost" size="sm" disabled={operation.isPending || !selected.length} onClick={clear}>取消选择</Button>
      <span role="status">已选 {selected.length} 本{selected.length > 1000 ? "，单次最多 1000 本" : ""}</span>
      {trash ? actionButton("restore") : <>
        {(["finish", "unfinish", "favorite", "unfavorite", "trash", "metadata"] as const).map(actionButton)}
        {!devNoAuth && offlineGeneration() && actionButton("download")}
        <Input aria-label="标签名称" placeholder="输入标签名称" value={tag} maxLength={60} onChange={event => setTag(event.target.value)} />
        {actionButton("tag")}{actionButton("untag")}
      </>}
    </div>}
    {message && <p role="status">{message}</p>}
    {operation.isPending && !target && <Button variant="outline" onClick={() => active.current?.abort()}>停止队列</Button>}
    {!!reports.length && <details open><summary>处理结果</summary>
      <Link to={DOWNLOADED_BOOKS_PATH}>查看已下载</Link>
      <ul>{reports.map(({ title, result }, i) => <li key={i}>{title} · {result}</li>)}</ul>
    </details>}
    <AlertDialogConfirm open={!!target} title={target ? `${labels[target.action]} · ${target.books.length} 本` : ""}
      description={description} confirmLabel="确认处理" busy={operation.isPending}
      error={operation.isError ? describeApiError(operation.error, { fallback: "处理失败，请刷新后重试。" }) : null}
      onConfirm={() => { if (target) operation.mutate(target) }}
      onOpenChange={open => { if (!open && !operation.isPending) setTarget(null) }} />
  </>
}
