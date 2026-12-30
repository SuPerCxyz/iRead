import { useMutation } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { formatByteSize } from "@/features/library/types"

import { downloadBudget, MIB, setDownloadBudget } from "./budget"
import { cleanSelectedDownloads, refreshOfflineCatalog } from "./downloads"
import { inspectOfflineBook } from "./pack"
import type { OfflineCatalogBook } from "./pack-store"

function readLimit() {
  try { return downloadBudget() } catch { return null }
}

export function DownloadManagement({ books }: { books: OfflineCatalogBook[] }) {
  const [opened, setOpened] = useState(false)
  const [limit, setLimit] = useState(readLimit)
  const [amount, setAmount] = useState(String((limit ?? 0) / MIB))
  const [notice, setNotice] = useState("")
  const [progress, setProgress] = useState("")
  const [selected, setSelected] = useState<string[]>([])
  const [confirm, setConfirm] = useState<OfflineCatalogBook[] | null>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const used = books.reduce((sum, item) => sum + item.bytes, 0)
  const candidates = books.filter(item => selected.includes(item.id) && !item.pendingEdits)
  const job = useMutation({
    networkMode: "always",
    mutationFn: async (remove: OfflineCatalogBook[] | null) => {
      setProgress("")
      if (remove) return cleanSelectedDownloads(remove)
      const controller = new AbortController()
      active.current = controller
      let checked = 0, invalid = 0
      try {
        for (const pack of books) {
          setProgress(`正在检查 ${checked + 1} / ${books.length} · ${pack.book.title}`)
          if (!await inspectOfflineBook(pack, controller.signal)) invalid++
          checked++
        }
        return `已检查 ${checked} 本，${invalid} 本失效或不完整。${invalid ? "请在书目列表中修复。" : ""}`
      } catch (error) {
        if (controller.signal.aborted) return `已停止，已检查 ${checked} 本。`
        throw error
      } finally {
        active.current = null
        refreshOfflineCatalog()
      }
    },
    onSettled: () => { setConfirm(null); setSelected([]); setProgress("") },
  })
  return <details className="iread-panel iread-download-management" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary>下载预算、巡检与清理</summary>
    <section className="iread-settings-section">
      <p>预算计入已发布的本机正文资源和随书保存的字体。0 表示不设额外限制，仍受浏览器配额约束。超出预算时停止新下载，不会自动删除已有副本。</p>
      <p>{limit === null ? "无法读取预算" : limit ? "预算 " + formatByteSize(limit) + (used > limit
        ? "，超出 " + formatByteSize(used - limit) : "，剩余 " + formatByteSize(limit - used)) : "未设置额外限制"}</p>
      <form className="iread-offline-actions" onSubmit={event => {
        event.preventDefault()
        try {
          setDownloadBudget(Number(amount))
          setLimit(downloadBudget())
          setNotice("已保存本机下载预算。")
        } catch { setNotice("保存失败，请输入非负整数并确认浏览器允许本机存储。") }
      }}>
        <label>下载预算（MiB）
          <Input type="number" min={0} step={1} required value={amount} onChange={event => setAmount(event.target.value)} />
        </label>
        <Button type="submit" size="sm" disabled={job.isPending}>保存下载预算</Button>
      </form>
      {notice && <p role="status">{notice}</p>}
      <p>巡检逐本核对资源是否缺失和字节数是否相符。清理会跳过待同步的进度、书签和笔记。</p>
      <div className="iread-offline-actions">
        <Button size="sm" variant="outline" disabled={job.isPending || !books.length} onClick={() => job.mutate(null)}>检查本机副本</Button>
        {progress && <Button size="sm" variant="ghost" onClick={() => active.current?.abort()}>停止检查</Button>}
        <Button size="sm" variant="outline" disabled={job.isPending || !books.length}
          onClick={() => setSelected(books.filter(item => !item.complete && !item.pendingEdits).map(item => item.id))}>
          选择失效副本
        </Button>
        <Button size="sm" variant="ghost" disabled={job.isPending || !selected.length} onClick={() => setSelected([])}>取消选择</Button>
      </div>
      {job.isPending && <p role="status">{progress || "正在处理…"}</p>}
      {job.isSuccess && <p role="status">{job.data}</p>}
      {job.isError && <p role="alert">{job.error.message}</p>}
      {opened && [...books].sort((a, b) => b.bytes - a.bytes).map(item =>
        <label key={item.id}>
          <input type="checkbox" checked={selected.includes(item.id)} disabled={job.isPending || !!item.pendingEdits}
            onChange={event => setSelected(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
          {" "}{item.book.title} · {formatByteSize(item.bytes)}{item.pendingEdits ? " · 有待同步修改" : item.complete ? "" : " · 失效或不完整"}
        </label>)}
      <Button variant="outline" disabled={job.isPending || !candidates.length} onClick={() => setConfirm(candidates)}>
        清理所选副本（{candidates.length} 本）
      </Button>
      <AlertDialogConfirm open={!!confirm} title={"移除本机的 " + confirm?.length + " 本副本？"} busy={job.isPending}
        description={"预计可释放 " + formatByteSize(confirm?.reduce((sum, item) => sum + item.bytes, 0) ?? 0) +
          "。只移除本机文件，原件和阅读记录会保留。再次离线阅读前需要重新下载。"}
        confirmLabel="确认清理副本" onConfirm={() => { if (confirm) job.mutate(confirm) }}
        onOpenChange={open => { if (!open && !job.isPending) setConfirm(null) }} />
    </section>
  </details>
}
