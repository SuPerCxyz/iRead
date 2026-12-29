import { OrganizationTransfer } from "./organization-transfer"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { formatByteSize } from "@/features/library/types"
import { apiGet, apiPost } from "@/lib/api"

interface Backup {
  id: string
  createdAt: string
  books: number
  bytes: number
}

interface BackupStatus {
  enabled: boolean
  running: boolean
  message: string
  success: boolean
  missing: number
  damaged: number
  operation: string
  checked: number
  total: number
  orphaned: number
  items: Backup[]
}

const backupKey = ["backups"] as const

export function BackupSettings() {
  const [restore, setRestore] = useState<Backup | null>(null)
  const client = useQueryClient()
  const status = useQuery({
    queryKey: backupKey,
    queryFn: ({ signal }) => apiGet<BackupStatus>("/api/v1/backups", signal),
    refetchInterval: query => query.state.data?.running ? 1500 : false,
    retry: false,
  })
  const job = useMutation({
    mutationFn: (request: { operation: "create" | "verify" | "restore"; id?: string }) =>
      apiPost<BackupStatus>("/api/v1/backups", request),
    onSuccess: result => {
      client.setQueryData(backupKey, result)
      setRestore(null)
    },
    onSettled: () => client.invalidateQueries({ queryKey: backupKey }),
  })
  const data = status.data
  const busy = job.isPending || data?.running
  const error = job.isError ? describeApiError(job.error, { fallback: "任务未启动，请刷新后重试。" }) : null
  return <section className="iread-settings-section" aria-labelledby="backups-heading">
    <h2 id="backups-heading" className="iread-settings-section__title">备份与恢复</h2>
    <OrganizationTransfer />
    {status.isPending ? <p role="status">正在检查备份目录…</p> : null}
    {status.isError ? <QueryError title="无法读取备份目录" error={status.error} onRetry={() => void status.refetch()} /> : null}
    {data?.enabled === false ? <p>请在部署时将 IREAD_BACKUP_DIR 指向独立的备份目录。</p> : null}
    {data?.enabled ? <>
      <div className="iread-setting-row">
        <p className="iread-settings-note">备份包含数据库、原件和自定义字体。请保护备份目录并预留完整副本空间。浏览器上的未同步记录不在备份中。</p>
        <div className="iread-offline-actions">
          <Button disabled={busy} onClick={() => job.mutate({ operation: "create" })}>创建备份</Button>
          <Button variant="outline" disabled={status.isFetching} onClick={() => void status.refetch()}>刷新列表</Button>
        </div>
      </div>
      <details className="iread-backup-help">
        <summary>校验和恢复步骤</summary>
        <ol>
          <li>先校验选中的快照。若原件缺失或损坏，请核对备份目录或换用完整快照。</li>
          <li>在独立目录恢复，保留当前书库。核对恢复结果后再停服、备份旧卷并切换目录。</li>
          <li>重新登录并授权阅读设备。使用思源时，需重新确认授权。</li>
        </ol>
      </details>
      <h3>本次服务启动后的最近任务</h3>
      {data.message ? <p role={data.success || data.running ? "status" : "alert"}>
        <strong>{data.operation === "create" ? "创建" : data.operation === "verify" ? "校验" : data.operation === "restore" ? "恢复" : "任务"}
          {data.running ? "进行中" : data.success ? "成功" : "失败"}</strong> · <span>{data.message}</span>
        <br />已检查 {data.checked} / {data.total} 本 · 缺失 {data.missing} 本 · 损坏 {data.damaged} 本 · 孤立文件 {data.orphaned} 个
      </p> : <p>暂无操作记录。</p>}
      {data.running && data.total > 0 && <progress aria-label="备份任务进度" max={data.total} value={data.checked} />}
      <h3>可用快照 · {data.items.length}</h3>
      {error && !restore ? <p role="alert">{error}</p> : null}
      {!data.items.length ? <p>暂无备份。</p> : null}
      <ul className="iread-offline-library__list">{data.items.map(item =>
        <li key={item.id}>
          <div>
            <strong>{item.createdAt.startsWith("0001-") ? "备份摘要不可用，请先校验" : new Date(item.createdAt).toLocaleString()}</strong>
            <p>{item.books} 本 · {formatByteSize(item.bytes)} · {item.id}</p>
          </div>
          <div className="iread-offline-actions">
            <Button variant="outline" asChild><a download href={`/api/v1/backups/${encodeURIComponent(item.id)}/manifest`}>导出清单</a></Button>
            <Button variant="outline" disabled={busy} onClick={() => job.mutate({ operation: "verify", id: item.id })}>校验备份</Button>
            <Button variant="outline" disabled={busy} onClick={() => { job.reset(); setRestore(item) }}>隔离恢复</Button>
          </div>
        </li>)}</ul>
      <AlertDialogConfirm open={restore !== null} title="恢复到独立目录？" confirmLabel="确认恢复"
        description={`将检查并恢复备份 ${restore?.id}。此操作会创建完整副本，不会覆盖或切换正在使用的书库。`}
        busy={job.isPending} error={error} onOpenChange={open => { if (!open && !job.isPending) setRestore(null) }}
        onConfirm={() => { if (restore) job.mutate({ operation: "restore", id: restore.id }) }} />
    </> : null}
  </section>
}
