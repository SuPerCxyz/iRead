import { useQueryClient, useMutation } from "@tanstack/react-query"
import { useEffect, useState } from "react"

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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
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
  return <p className="iread-reader-font-preview" aria-label={`${font.name}预览`}>温故而知新 · Reading makes a full man.</p>
}

export function CustomReaderFonts() {
  const fonts = useReaderFonts()
  const queryClient = useQueryClient()
  const [preview, setPreview] = useState<ReaderFont | null>(null)
  const [removing, setRemoving] = useState<ReaderFont | null>(null)
  const [feedback, setFeedback] = useState<{ error?: boolean; message: string } | null>(null)
  const upload = useMutation({
    mutationFn: uploadReaderFont,
    onSuccess: font => {
      setFeedback({ message: `${font.name}已上传` })
      void queryClient.invalidateQueries({ queryKey: readerFontsKey, exact: true })
    },
    onError: error => {
      setFeedback({ error: true, message: describeFontError(error, error instanceof Error ? error.message : "字体上传失败，请重试。") })
    },
  })
  const remove = useMutation({
    mutationFn: deleteReaderFont,
    onSuccess: (_, id) => {
      setRemoving(null)
      setPreview(current => current?.id === id ? null : current)
      setFeedback({ message: "已删除字体" })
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
        <FieldLabel htmlFor="reader-font-upload">上传自定义字体</FieldLabel>
        <Input
          id="reader-font-upload"
          type="file"
          accept=".woff2,.ttf,.otf"
          disabled={busy}
          aria-describedby="reader-font-upload-hint"
          onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ""
            if (file === undefined) return
            setFeedback(null)
            upload.mutate(file)
          }}
        />
        <FieldDescription id="reader-font-upload-hint">支持 WOFF2、TTF 和 OTF，每个文件最多 32 MiB。</FieldDescription>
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
        <ul className="iread-reader-font-list">
          {fonts.data.map(font => (
            <li key={font.id}>
              <span title={font.name}>{font.name}</span>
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
            <AlertDialogDescription>删除「{removing?.name}」后，使用它的书将回退到设备字体。</AlertDialogDescription>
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
