import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { Link, useSearchParams } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { cancelBackgroundTask, retryBackgroundTask } from "@/features/library/api"
import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { parseBackgroundTask, taskPhaseLabel, type BackgroundTask, type TaskState } from "@/features/library/types"
import { apiGet, apiPost, isRecord } from "@/lib/api"

interface ImportStatus {
  enabled: boolean
  running: boolean
  scanned: number
  imported: number
  duplicates: number
  unchanged?: number
  failed: number
  errors: { file: string; reason: string }[] | null
  finishedAt?: string
}

const importKey = ["imports"] as const
const tasksKey = ["tasks"] as const
const labels: Record<TaskState, string> = {
  queued: "排队中", running: "执行中", failed: "失败", succeeded: "成功", cancelled: "已取消",
}

function DirectoryImport() {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: importKey,
    queryFn: ({ signal }) => apiGet<ImportStatus>("/api/v1/imports", signal),
    refetchInterval: query => query.state.data?.running ? 1500 : false,
    retry: false,
  })
  const result = status.data
  const lastFinish = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!result?.finishedAt || result.running || lastFinish.current === result.finishedAt) return
    lastFinish.current = result.finishedAt
    void client.invalidateQueries({ queryKey: libraryQueryKeys.booksRoot })
    void client.invalidateQueries({ queryKey: libraryQueryKeys.shelvesRoot })
    void client.invalidateQueries({ queryKey: tasksKey })
  }, [client, result])
  const scan = useMutation({
    mutationFn: () => apiPost<ImportStatus>("/api/v1/imports"),
    onSuccess: data => client.setQueryData(importKey, data),
    onSettled: () => client.invalidateQueries({ queryKey: importKey }),
  })
  return (
    <section className="iread-settings-section" aria-labelledby="import-title">
      <h2 id="import-title" className="iread-settings-section__title">目录导入</h2>
      {status.isError ? <QueryError title="无法获取导入状态" error={status.error} onRetry={() => void status.refetch()} /> : null}
      {status.isPending ? <p role="status">正在读取导入状态…</p> : null}
      {result?.enabled === false ? <p className="iread-settings-note">请在部署时配置 IREAD_IMPORT_DIR，指定独立的只读导入目录。</p> : null}
      {result?.enabled ? <>
        <div className="iread-setting-row">
          <div>
            <p className="iread-settings-note">扫描导入目录，跳过已入库的相同文件。不会修改目录中的原件。</p>
            <p role="status">{result.running ? "扫描中" : result.finishedAt ? new Date(result.finishedAt).toLocaleString() : "等待扫描"}
              {" · "}已扫描 {result.scanned}，导入 {result.imported}，重复 {result.duplicates}，失败 {result.failed}
              {result.unchanged !== undefined && `（重复中有 ${result.unchanged} 个文件未变化，已跳过重新计算）`}</p>
          </div>
          <Button disabled={scan.isPending || result.running} onClick={() => scan.mutate()}>扫描导入目录</Button>
        </div>
        {scan.isError ? <p role="alert">{describeApiError(scan.error, { fallback: "扫描未启动，请重试。" })}</p> : null}
        {result.errors?.length ? <details>
          <summary>导入错误（显示 {result.errors.length} 条）</summary>
          <ul>{result.errors.map(({ file, reason }, index) => <li key={file + index}>{file} · {reason}</li>)}</ul>
          <p>修正文件后重新扫描即可重试。</p>
        </details> : null}
      </> : null}
    </section>
  )
}

async function tasks(state: string, before: string | null, signal: AbortSignal) {
  const params = new URLSearchParams()
  if (state) params.set("state", state)
  if (before) params.set("before", before)
  const result = await apiGet<unknown>(`/api/v1/tasks?${params}`, signal)
  if (!isRecord(result) || !Array.isArray(result.items) || !(result.next === null || typeof result.next === "string")) {
    throw new Error("任务列表无效")
  }
  return { items: result.items.map(parseBackgroundTask), next: result.next }
}

export function TaskCenter() {
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const state = Object.keys(labels).find(key => params.get("task") === key) ?? ""
  const setState = (value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set("task", value)
    else next.delete("task")
    setParams(next, { replace: true, preventScrollReset: true })
  }
  const list = useInfiniteQuery({
    queryKey: [...tasksKey, state],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => tasks(state, pageParam, signal),
    getNextPageParam: page => page.next,
    refetchInterval: query => query.state.data?.pages.some(page => page.items.some(item =>
      item.state === "running" || item.state === "queued")) ? 2500 : false,
    retry: false,
  })
  const items = list.data?.pages.flatMap(page => page.items) ?? []
  const action = useMutation({
    mutationFn: ({ task, retry }: { task: BackgroundTask; retry: boolean }) =>
      retry ? retryBackgroundTask(task) : cancelBackgroundTask(task),
    onSuccess: task => client.setQueryData(libraryQueryKeys.task(task.taskId), task),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: tasksKey })
      await client.invalidateQueries({ queryKey: libraryQueryKeys.root })
    },
  })

  return <>
    <DirectoryImport />
    <WriterHealth />
    <section className="iread-settings-section" aria-labelledby="tasks-title">
      <h2 id="tasks-title" className="iread-settings-section__title">后台任务</h2>
      <div className="iread-offline-actions">
        {[["", "全部"], ...Object.entries(labels)].map(([key, label]) =>
          <Button key={key} size="sm" variant={key === state ? "default" : "outline"} aria-pressed={key === state}
            onClick={() => setState(key)}>{label}</Button>)}
        <Button size="sm" variant="ghost" disabled={list.isFetching} onClick={() => void list.refetch()}>刷新任务</Button>
      </div>
      {list.isPending ? <p role="status">正在获取任务…</p> : null}
      {list.isError ? <QueryError title="无法读取任务列表" error={list.error} onRetry={() => void (list.isFetchNextPageError ? list.fetchNextPage() : list.refetch())} /> : null}
      {action.isSuccess && <p role="status">{action.variables.retry ? "任务已重新排队，可在全部任务中查看进度。" : "已提交取消请求。"}</p>}
      {action.isError ? <p role="alert">{describeApiError(action.error, { fallback: "任务操作失败，请刷新后重试。" })}</p> : null}
      {list.isSuccess && !items.length ? <p>暂无符合条件的任务。</p> : null}
      {(Object.keys(labels) as TaskState[]).map(key => {
        const rows = items.filter(task => task.state === key)
        if (!rows.length) return null
        return <section key={key} className="iread-task-group" data-state={key}>
          <h3>{labels[key]} · 已加载 {rows.length} 项</h3>
          <ul className="iread-offline-library__list">
            {rows.map(task => {
              const active = task.state === "running" || task.state === "queued"
              const retryable = (task.state === "failed" || task.state === "cancelled") && task.error?.retryable
              return <li key={task.taskId}>
                <div>
                  <strong>{task.kind === "book.index" ? "图书整理" : task.kind === "cache.clear" ? "清理缓存" : task.kind}</strong>
                  <p>{active && task.cancellationRequested ? "正在取消" : labels[task.state]} · 创建于 {new Date(task.createdAt).toLocaleString()}</p>
                  <p>更新于 {new Date(task.updatedAt).toLocaleString()} · 创建到更新 {Math.max(0, Math.round((Date.parse(task.updatedAt) - Date.parse(task.createdAt)) / 1000))} 秒</p>
                  {!!task.progress.totalUnits && <progress aria-label="任务进度" max={task.progress.totalUnits} value={task.progress.completedUnits} />}
                  <p>{taskPhaseLabel(task.progress.phase)} · 已完成 {task.progress.completedUnits}{task.progress.totalUnits === null ? "" : " / " + task.progress.totalUnits} · 第 {task.attempt} 次执行</p>
                  {task.error ? <p>{task.error.message}</p> : null}
                </div>
                <div className="iread-offline-actions">
                  {task.bookId ? <Button asChild variant="outline"><Link to={`/books/${encodeURIComponent(task.bookId)}`}>查看图书</Link></Button> : null}
                  {active || retryable ? <Button disabled={action.isPending || (active && task.cancellationRequested)} variant="outline"
                    onClick={() => action.mutate({ task, retry: !active })}>{active ? "取消任务" : "重试任务"}</Button> : null}
                </div>
              </li>
            })}
          </ul>
          </section>
      })}
      {list.hasNextPage ? <Button variant="outline" disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>加载更多任务</Button> : null}
    </section>
  </>
}

function WriterHealth() {
  const health = useQuery({
    queryKey: ["system", "writer"],
    queryFn: ({ signal }) => apiGet<{ writer: "available" | "missing" | "isolation_unavailable" }>("/api/v1/system/writer", signal),
    retry: false,
  })
  return <section className="iread-settings-section">
    <div className="iread-setting-row">
      <div>
        <h2 className="iread-settings-section__title">Office 预览</h2>
        {health.isPending && <p role="status">正在检查 Writer…</p>}
        {health.isError && <QueryError title="无法读取 Writer 状态" error={health.error} onRetry={() => void health.refetch()} />}
        {health.data && <p role="status">{health.data.writer === "available" ? "Writer 可用" :
          health.data.writer === "missing" ? "未安装 Writer，暂时无法生成新预览。" : "Writer 隔离环境不可用，暂时无法生成新预览。"}</p>}
      </div>
      <Button disabled={health.isFetching} variant="outline" onClick={() => void health.refetch()}>重新检查 Writer</Button>
    </div>
  </section>
}
