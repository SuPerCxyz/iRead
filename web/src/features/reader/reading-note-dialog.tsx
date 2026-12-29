import { useReaderViewport } from "./use-reader-viewport"
import { useDraftProtection } from "@/features/settings/use-draft-protection"
import { useId, useRef, useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { describeApiError } from "@/features/library/errors"

export function ReadingNoteDialog({ note, excerpt, clearOnly, onSave, onClose }: {
  note: string
  excerpt: string
  clearOnly?: boolean
  onSave: (note: string) => Promise<void>
  onClose: () => void
}) {
  const id = useId()
  const dialog = useRef<HTMLDivElement>(null)
  useReaderViewport(dialog, true, true)
  const [draft, setDraft] = useState(note)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const saving = useRef(false)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const maxBytes = 8_192
  const tooLong = new TextEncoder().encode(draft).length > maxBytes

  const dirty = draft !== note
  const close = () => {
    if (!saving.current && (!dirty || window.confirm("放弃这次笔记修改？"))) onClose()
  }
  useDraftProtection(dirty)
  const save = async (value: string) => {
    if (saving.current || (!clearOnly && note && !value.trim() && !window.confirm("清空已保存的笔记？"))) return
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      await onSave(value)
      saving.current = false
      onClose()
    } catch (error) {
      saving.current = false
      setBusy(false)
      setError(error)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent ref={dialog} className="iread-reading-note" onOpenAutoFocus={event => {
        restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        if (!clearOnly) return
        event.preventDefault()
        document.getElementById(`${id}-cancel`)?.focus()
      }} onCloseAutoFocus={event => {
        if (!restoreFocus.current?.isConnected) return
        event.preventDefault()
        restoreFocus.current.focus({ preventScroll: true })
      }}>
        <DialogHeader>
          <DialogTitle>{clearOnly ? "清空笔记" : note ? "编辑笔记" : "添加笔记"}</DialogTitle>
          <DialogDescription>{clearOnly ? "清空将移除已保存的笔记。" : "把笔记保存到原文位置。"}</DialogDescription>
        </DialogHeader>
        <form className="iread-reading-note__form" onSubmit={event => {
          event.preventDefault()
          if (!tooLong) void save(clearOnly ? "" : draft)
        }}>
          <p className="iread-reading-note__excerpt">{excerpt}</p>
          {clearOnly ? null : (
            <>
              <label htmlFor={id}>笔记内容</label>
              <textarea id={id} className="iread-reading-note__input" rows={5} value={draft} readOnly={busy}
                aria-invalid={tooLong || undefined} aria-describedby={tooLong ? `${id}-limit` : undefined}
                onChange={event => setDraft(event.currentTarget.value)} />
              {tooLong ? <p id={`${id}-limit`} role="status">笔记最多 8 KiB，请缩短后再保存。</p> : null}
            </>
          )}
          {error ? <Alert variant="destructive"><AlertDescription>{describeApiError(error, {
            fallback: "未能保存笔记，请重试。",
          })}</AlertDescription></Alert> : null}
          <DialogFooter>
            <Button id={`${id}-cancel`} type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
            {note && !clearOnly ? <Button type="button" variant="ghost" disabled={busy} onClick={() => void save("")}>清空笔记</Button> : null}
            <Button type="submit" disabled={busy || tooLong || !clearOnly && (draft === note || !draft.trim() && !note)}>
              {busy ? "正在保存…" : clearOnly ? "清空笔记" : "保存笔记"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
