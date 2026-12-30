import { useQueryClient, useMutation } from "@tanstack/react-query"
import { useEffect, useId, useRef, useState } from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { describeApiError } from "@/features/library/errors"
import { ApiError } from "@/lib/api"

import {
  deleteReaderFont,
  readerFontsKey,
  uploadReaderFont,
  useReaderFont,
  useReaderFonts,
  type ReaderFont,
} from "../reader-fonts"

function describeFontError(error: unknown, fallback: string): string {
  if (error instanceof ApiError && (error.code === "invalid_reader_font" || error.code.startsWith("reader_font"))) {
    return error.message
  }
  return describeApiError(error, { fallback })
}

function FontPreview({ font }: { font: ReaderFont }) {
  const { font: loaded, failed } = useReaderFont(font.id)
  useEffect(() => {
    if (loaded === null) return
    document.fonts.add(loaded.face)
    return () => { document.fonts.delete(loaded.face) }
  }, [loaded])

  if (failed) return <p role="alert">该字体无法预览。</p>
  if (loaded === null) return <p role="status">正在加载字体…</p>
  return <p className="iread-reader-font-preview" aria-label={`${font.name}预览`}>潮汐涨落，群星入海。<br />Tidal Atlas · 0123456789 · <span>{'f(x) = x + 1'}</span></p>
}

export function CustomReaderFonts() {
  const uploadId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState("")
  const fonts = useReaderFonts()
  const visible = fonts.data?.filter(font =>
    (font.name + " " + font.format).toLowerCase().includes(filter.trim().toLowerCase()))
  const queryClient = useQueryClient()
  const [preview, setPreview] = useState<ReaderFont | null>(null)
  const [removing, setRemoving] = useState<ReaderFont | null>(null)
  const [feedback, setFeedback] = useState<{ error?: boolean; message: string } | null>(null)
  const upload = useMutation({
    mutationFn: uploadReaderFont,
    onSuccess: font => {
      const exists = fonts.data?.some(item => item.id === font.id)
      setFilter("")
      setFeedback({ message: exists ? `字体已存在，仍使用「${font.name}」。` : `${font.name}已上传` })
      void queryClient.invalidateQueries({ queryKey: readerFontsKey, exact: true })
    },
    onError: error => {
      setFeedback({ error: true, message: describeFontError(error, error instanceof Error ? error.message : "字体上传失败，请重试。") })
    },
  })
  const remove = useMutation({
    mutationFn: deleteReaderFont,
    onSuccess: (cleaned, id) => {
      setRemoving(null)
      setPreview(current => current?.id === id ? null : current)
      setFeedback(cleaned
        ? { message: "已删除字体" }
        : { error: true, message: "服务器字体已删除，本机离线字体未能清理。请检查浏览器存储权限，再移除或重新下载本机副本。" })
      void queryClient.invalidateQueries({ queryKey: readerFontsKey })
    },
    onError: error => {
      setRemoving(null)
      setFeedback({ error: true, message: describeFontError(error, "字体删除失败，请重试。") })
    },
  })
  const busy = upload.isPending || remove.isPending

  return (
    <div className="iread-reader-fonts">
      <Field>
        <div className="iread-reader-font-heading">
          <strong>自定义字体</strong>
          <Button type="button" variant="outline" disabled={busy}
            aria-describedby={uploadId + "-hint"} onClick={() => fileInput.current?.click()}>
            导入字体
          </Button>
        </div>
        <input
          ref={fileInput}
          aria-label="上传自定义字体"
          className="iread-sr-only"
          tabIndex={-1}
          type="file"
          accept=".woff2,.ttf,.otf,font/woff2,font/ttf,font/otf"
          disabled={busy}
          aria-describedby={uploadId + "-hint"}
          onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ""
            if (file === undefined) return
            setFeedback(null)
            upload.mutate(file)
          }}
        />
        <FieldDescription id={uploadId + "-hint"}>支持 WOFF2、TTF 和 OTF，每个文件最多 32 MiB。</FieldDescription>
      </Field>
      {busy ? <p role="status">{upload.isPending ? "正在上传字体…" : "正在删除字体…"}</p> : null}
      {feedback ? <p role={feedback.error ? "alert" : "status"}>{feedback.message}</p> : null}
      {fonts.isError ? (
        <div>
          <p role="alert">无法加载自定义字体。</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void fonts.refetch()}>重试</Button>
        </div>
      ) : null}
      {fonts.data?.length ? (
        <Field>
          <Input type="search" aria-label="搜索字体" placeholder="搜索字体名称或格式"
            value={filter} onChange={event => { setFilter(event.currentTarget.value); setPreview(null) }} />
          {!visible?.length ? <FieldDescription role="status">没有匹配的字体。</FieldDescription> : null}
        </Field>
      ) : null}
      {visible?.length ? (
        <ul className="iread-reader-font-list">
          {visible.map(font => (
            <li key={font.id}>
              <span title={font.name}>{font.name} <small>{font.format.toUpperCase()}</small></span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`预览${font.name}`}
                aria-pressed={preview?.id === font.id}
                onClick={() => setPreview(current => current?.id === font.id ? null : font)}
              >
                预览
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={`删除${font.name}`}
                onClick={() => setRemoving(font)}
              >
                删除
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {preview !== null ? <FontPreview font={preview} /> : null}
      <AlertDialog open={removing !== null} onOpenChange={open => { if (!open) setRemoving(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除自定义字体</AlertDialogTitle>
            <AlertDialogDescription>删除「{removing?.name}」后，使用它的书将回退到设备字体。本机离线副本中的该字体也会移除。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (removing === null) return
              setFeedback(null)
              remove.mutate(removing.id)
            }}>删除字体</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
