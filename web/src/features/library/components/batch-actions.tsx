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
import { putCollectionBooks } from "../shelves/api"
import { useShelves } from "../shelves/hooks"
import { AlertDialogConfirm } from "../shelves/confirm-dialog"
import { BATCH_LIMIT } from "./book-selection"
import { isDocumentFormat, type BookFormat, type BookSummary } from "../types"

const labels = {
  finish: "标为已读完", unfinish: "撤销手动读完标记", favorite: "加入收藏", unfavorite: "取消收藏",
  trash: "移入回收站", restore: "恢复到书库", tag: "添加标签", untag: "移除标签",
  add: "加入书架", remove: "从书架移出",
  download: "下载所选图书", metadata: "联网补全书目和封面",
}
type Action = keyof typeof labels
interface Item { bookId: string; title: string; format: BookFormat }
interface Report { book: Item; result: string; state: "done" | "skipped" | "failed" }
interface Props {
  series?: string
  scope?: string
  exit?: () => void
  replace: (ids: string[]) => void
  selected: Item[]; count: number; all: () => void; clear: () => void; trash: boolean; lock: (value: boolean) => void }
interface Consent {
  private: boolean
  metadataQuery: { title?: string; author?: string; isbn?: string }
}

export function BatchActions({ selected, count, all, clear, trash, lock, replace, series, scope, exit }: Props) {
  const client = useQueryClient()
  const { devNoAuth } = useAuth()
  const shelves = useShelves()
  const [shelfId, setShelfId] = useState("")
  const shelf = shelves.data?.collections.find(s => s.collectionId === shelfId)
  const [tag, setTag] = useState("")
  const [target, setTarget] = useState<{ action: Action; books: Item[] } | null>(null)
  const [message, setMessage] = useState("")
  const [reports, setReports] = useState<Report[]>([])
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  const operation = useMutation({
    onMutate: () => lock(true),
    mutationFn: async ({ action, books }: { action: Action; books: Item[] }) => {
      const signal = (active.current = new AbortController()).signal
      if (action === "add" || action === "remove") {
        if (!shelf || series || trash) throw new Error("请重新选择书架。")
        const ids = books.map(item => item.bookId)
        const members = new Set(await putCollectionBooks(shelf.collectionId, { [action]: ids }, signal))
        const unconfirmed = ids.filter(id => members.has(id) !== (action === "add"))
        replace(unconfirmed)
        return `「${shelf.name}」已确认 ${ids.length - unconfirmed.length} 本${action === "add" ? "在书架中" : "不在书架中"}。` +
          (unconfirmed.length ? "未确认项已保留。" : "")
      }
      if (action !== "download" && action !== "metadata") {
        const response = await apiPost<{ updated: number }>("/api/v1/books/batch", {
          action, series: series || undefined, bookIds: books.map(item => item.bookId), tag: action === "tag" || action === "untag" ? tag.trim() : undefined,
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
      const completed = new Set<string>()
      const generation = offlineGeneration()
      for (const [index, item] of books.entries()) {
        if (signal.aborted || generation !== offlineGeneration()) break
        setMessage(`正在处理 ${index + 1} / ${books.length} · ${item.title}`)
        const record = (result: string, state: Report["state"] = "done") => {
          if (state !== "failed") completed.add(item.bookId)
          setReports(old => [...old, { book: item, result, state }])
        }
        try {
          const volume = series ? await fetchBookDetail(item.bookId, signal) : null
          if (volume && (volume.series?.trim() !== series || volume.trashed)) {
            record("图书已不在此系列，请刷新列表。", "failed")
            continue
          }
          if (action === "metadata") {
            const permission = await apiGet<Consent>("/api/v1/books/" + encodeURIComponent(item.bookId) + "/privacy", signal)
            if (permission.private !== false) { record("私密书籍，已跳过", "skipped"); continue }
            const result = await refreshBookMetadata(item.bookId, signal)
            const fields = [...result.filledFields, ...(result.coverFilled ? ["封面"] : [])]
            record((fields.length ? "已补全 " + fields.join("、") : "没有可补全的字段") +
              (result.failedSources.length ? " · 部分来源失败，可单独重试" : ""), result.failedSources.length ? "failed" : "done")
          } else if (isDocumentFormat(item.format)) record("该格式暂不支持离线，已跳过", "skipped")
          else {
            const detail = volume ?? await fetchBookDetail(item.bookId, signal)
            if (!detail.readingCapabilities.canRead) { record("图书尚不可读", "failed"); continue }
            if (signal.aborted || generation !== offlineGeneration()) break
            const cancel = () => cancelOfflineDownload(item.bookId)
            signal.addEventListener("abort", cancel, { once: true })
            try {
              const status = await startOfflineDownload(detail)
              record(status ?? "已有下载任务", status !== "已下载" ? "failed" : "done")
            }
            finally { signal.removeEventListener("abort", cancel) }
          }
        } catch (error) {
          if (!signal.aborted) record(describeApiError(error, { fallback: "处理失败，可重试。" }), "failed")
        }
      }
      const remaining = books.filter(book => !completed.has(book.bookId))
      replace(remaining.map(book => book.bookId))
      const stopped = signal.aborted || generation !== offlineGeneration()
      return (stopped ? "已停止，已完成的操作仍保留。" : "处理结束，请查看逐本结果。") +
        (remaining.length ? `已保留失败或未处理的 ${remaining.length} 本。` : "")
    },
    onSuccess: (result, { action }) => {
      setMessage(result)
      setTarget(null)
      if (!["download", "metadata", "add", "remove"].includes(action)) clear()
    },
    onSettled: async () => {
      active.current = null
      await Promise.all([libraryQueryKeys.root, readingQueryKeys.root, readingEntriesKey, ["text-search"], ["text-search-index"]]
        .map(queryKey => client.invalidateQueries({ queryKey }))).finally(() => lock(false))
    },
  })

  function actionButton(action: Action) {
    return <Button key={action} variant="outline" size="sm"
      disabled={operation.isPending || !selected.length || selected.length > BATCH_LIMIT ||
        ((action === "add" || action === "remove") && !shelf) ||
        ((action === "tag" || action === "untag") && !tag.trim())}
      onClick={() => {
        operation.reset()
        setMessage("")
        setReports([])
        setTarget({ action, books: selected })
      }}>{labels[action]}</Button>
  }
  const unsupported = target?.books.filter(book => isDocumentFormat(book.format)).length ?? 0
  const description = target?.action === "add" || target?.action === "remove" ? `目标书架「${shelf?.name}」，其他书架和原件不变。`
    : target?.action === "trash" ? "原件和阅读记录会保留。本机离线包请在“已下载”中另行移除。"
    : target?.action === "unfinish" ? "仅撤销手动设置的已读完标记，自动判定的读完状态及阅读进度保留。"
    : target?.action === "metadata" ? "将按书向已配置的联网服务发送书名、作者和 ISBN 并请求候选封面。私密书籍跳过。已发出的请求无法撤回。"
    : target?.action === "download" ? `将依次下载支持离线的图书。${unsupported ? "不支持的 " + unsupported + " 本将跳过。" : ""}离开此页会中止剩余队列。`
    : target?.action === "tag" || target?.action === "untag" ? "标签 “" + tag.trim() + "”" : "将对本次选择的全部图书生效。"

  const failures = reports.filter(row => row.state === "failed")
  const skipped = reports.filter(row => row.state === "skipped").length
  return <div className="iread-batch" data-selection={selected.length > 0}>
    {(count > 0 || exit) && <div className="iread-batch__controls">
      {exit && <Button variant="ghost" size="sm" disabled={operation.isPending} onClick={exit}>退出多选</Button>}
      <Button variant="ghost" size="sm" onClick={all} disabled={operation.isPending || !count}>{count > BATCH_LIMIT ? `选择已加载的前 ${BATCH_LIMIT} 本` : `选择已加载的 ${count} 本`}</Button>
      <Button variant="ghost" size="sm" disabled={operation.isPending || !selected.length} onClick={clear}>取消选择</Button>
      <span role="status">已选 {selected.length} 本{selected.length >= BATCH_LIMIT ? "，已达单次上限" : ""}</span>
    </div>}
    {selected.length > 0 && <div className="iread-batch__options">
      {trash ? actionButton("restore") : <>
        {(["finish", "unfinish", "favorite", "unfavorite", "trash", "metadata"] as const).map(actionButton)}
        {!devNoAuth && offlineGeneration() && actionButton("download")}
        <Input disabled={operation.isPending} aria-label="标签名称" placeholder="输入标签名称" value={tag} maxLength={60} onChange={event => setTag(event.target.value)} />
        {actionButton("tag")}{actionButton("untag")}
        {!series && !!shelves.data?.collections.length && <>
          <select aria-label="目标书架" value={shelf?.collectionId ?? ""} disabled={operation.isPending} onChange={e => setShelfId(e.target.value)}>
            <option value="">选择书架</option>
            {shelves.data.collections.map(s => <option key={s.collectionId} value={s.collectionId}>{s.name}</option>)}
          </select>
          {actionButton("add")}{actionButton("remove")}
        </>}
      </>}
    </div>}
    {message && <p role="status">{message}</p>}
    {operation.isPending && !target && <Button variant="outline" onClick={() => active.current?.abort()}>停止队列</Button>}
    {!!reports.length && <details open><summary>处理结果 · {reports.length} 本，跳过 {skipped} 本，失败 {failures.length} 本</summary>
      {failures.length > 0 && <Button size="sm" variant="outline" disabled={operation.isPending}
        onClick={() => replace(failures.map(row => row.book.bookId))}>重选失败项</Button>}
      {operation.variables?.action === "download" && <Link to={DOWNLOADED_BOOKS_PATH}>查看已下载</Link>}
      <ul>{reports.map(({ book, result, state }) => <li key={book.bookId} className={state === "failed" ? "iread-failure" : undefined}>
        <Link to={"/books/" + encodeURIComponent(book.bookId)}>{book.title} · {book.format.toUpperCase()}</Link> · {result}
      </li>)}</ul>
    </details>}
    <AlertDialogConfirm destructive={target?.action === "trash" || target?.action === "remove"} open={!!target} title={target ? `${labels[target.action]} · ${target.books.length} 本` : ""}
      description={`${scope ? scope + " · " : ""}仅处理已选的 ${target?.books.length ?? 0} 本。${description}`} confirmLabel="确认处理" busy={operation.isPending}
      error={operation.isError ? describeApiError(operation.error, { fallback: "处理失败，请刷新后重试。" }) : null}
      onConfirm={() => { if (target) operation.mutate(target) }}
      onOpenChange={open => { if (!open && !operation.isPending) setTarget(null) }} />
  </div>
}
