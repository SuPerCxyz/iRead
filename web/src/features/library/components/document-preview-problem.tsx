import { Link } from "react-router-dom"
import { useMutation, useQueryClient } from "@tanstack/react-query"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ApiError } from "@/lib/api"

import { regenerateDocumentPreview } from "../document-preview"
import { describeApiError } from "../errors"
import { useLoginOnAuthError } from "../hooks"
import { libraryQueryKeys } from "../query-keys"

export function DocumentPreviewProblem({ bookId, error, refresh }: {
  bookId: string
  error: unknown
  refresh: () => void
}) {
  const queryClient = useQueryClient()
  const regenerate = useMutation({
    mutationFn: () => regenerateDocumentPreview(bookId),
    networkMode: "always",
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryQueryKeys.book(bookId) }),
        queryClient.invalidateQueries({ queryKey: libraryQueryKeys.booksRoot }),
      ])
    },
  })
  useLoginOnAuthError(error ?? regenerate.error)

  const code = error instanceof ApiError ? error.code : ""
  const rebuild = code === "document_preview_missing" || code === "document_preview_failed"
  const waiting = code === "not_ready"
  const title = waiting ? "正在生成文档预览" : code === "document_preview_missing"
    ? "文档预览需要重新生成"
    : code === "document_preview_failed" ? "文档预览生成失败" : "无法打开文档预览"

  return (
    <Alert variant={waiting ? "default" : "destructive"}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {waiting ? <p>文件已保存，预览将在生成后显示。</p> : (
          <p>{describeApiError(regenerate.error ?? error, { fallback: "可下载原件查看。" })}</p>
        )}
        {rebuild && <p>原件仍保留。可在<Button asChild variant="link" size="sm">
          <Link to="/settings?group=tasks">任务与导入</Link>
        </Button>检查转换环境与失败原因。</p>}
        {regenerate.isSuccess && <p role="status">已提交重新生成请求，请稍后刷新状态。</p>}
        {(waiting || regenerate.isSuccess) && <Button variant="outline" size="sm" onClick={refresh}>刷新预览状态</Button>}
        {!waiting && (rebuild ? (
          <Button size="sm" variant="outline" disabled={regenerate.isPending} onClick={() => regenerate.mutate()}>
            {regenerate.isPending ? "正在提交" : code === "document_preview_missing" ? "重新生成预览" : "重试预览"}
          </Button>
        ) : code !== "document_preview_too_large" ? (
          <Button size="sm" variant="outline" onClick={refresh}>重试加载</Button>
        ) : null)}
      </AlertDescription>
    </Alert>
  )
}
