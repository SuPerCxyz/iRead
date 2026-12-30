import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { useNavigate } from "react-router-dom"

import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { QueryError } from "@/features/library/components/query-error"
import { isDocumentFormat, type BookFormat } from "@/features/library/types"
import { apiGet } from "@/lib/api"

interface Volume {
  bookId: string
  title: string
  status: string
  format: BookFormat
  canRead: boolean
  canPreview: boolean
}

export function EndOfBook({ id, series, close, leave, save }: {
  id: string; series?: string; close: () => void; leave: () => void; save: () => Promise<boolean>
}) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const query = useQuery({
    queryKey: ["library", "series-detail", series],
    queryFn: ({ signal }) => apiGet<{ items: Volume[] }>("/api/v1/series/detail?name=" + encodeURIComponent(series ?? ""), signal),
    enabled: !!series,
    retry: false,
  })
  const books = query.data?.items ?? []
  const index = books.findIndex(book => book.bookId === id)
  const next = index >= 0 ? books[index + 1] : undefined
  async function continueTo(volume: Volume) {
    setBusy(true)
    try {
      if (!await save()) return
      const key = encodeURIComponent(volume.bookId)
      navigate(isDocumentFormat(volume.format) ? "/books/" + key + "/preview" : "/read/" + key, { replace: true })
    } finally {
      close()
    }
  }
  return <AlertDialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <AlertDialogContent data-reader-alert>
      <AlertDialogHeader>
        <AlertDialogTitle>已到全书末尾</AlertDialogTitle>
        <AlertDialogDescription>
          {next ? "下一卷 · " + next.title : series && query.isFetching ? "正在读取系列…" : "可以返回正文回顾，或保存当前位置后离开。"}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {query.isError && <QueryError title="无法查询下一卷" error={query.error} onRetry={() => void query.refetch()} />}
      {next && (next.status !== "ready" || !(next.canRead || next.canPreview)) && <p>下一卷暂不可读。</p>}
      <AlertDialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>返回正文</Button>
        <Button variant="outline" disabled={busy} onClick={() => { close(); leave() }}>保存并退出</Button>
        {next?.status === "ready" && (next.canRead || next.canPreview) &&
          <Button disabled={busy} onClick={() => void continueTo(next)}>{busy ? "正在保存…" : "阅读下一卷"}</Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
