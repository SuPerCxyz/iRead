import { useDraftProtection } from "@/features/settings/use-draft-protection"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useId, useRef, useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"

import { fetchBookDetail, updateManualBookMetadata } from "../api"
import { describeApiError } from "../errors"
import { libraryQueryKeys } from "../query-keys"
import type { BookDetail, ManualBookMetadataPatch } from "../types"
import { useEditClose } from "./use-edit-close"
import { QueryError } from "./query-error"

const textFields = [
  ["subtitle", "副标题"],
  ["publisher", "出版社"],
  ["publishedAt", "出版时间"],
  ["language", "语言"],
  ["identifier", "标识"],
  ["series", "系列"],
] as const

type MetadataDraft = Record<(typeof textFields)[number][0] | "authors" | "description" | "seriesIndex", string>

function draftFromBook(book: BookDetail): MetadataDraft {
  const metadata = book.metadata
  return {
    subtitle: metadata?.subtitle ?? book.subtitle ?? "",
    description: metadata?.description ?? "",
    authors: book.authors.join("\n"),
    publisher: metadata?.publisher ?? "",
    publishedAt: metadata?.publishedAt ?? "",
    language: metadata?.language ?? "",
    identifier: metadata?.identifier ?? "",
    series: metadata?.series ?? "",
    seriesIndex: metadata?.seriesIndex == null ? "" : String(metadata.seriesIndex),
  }
}

function authorsFromDraft(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

function metadataChanges(initial: MetadataDraft, draft: MetadataDraft): ManualBookMetadataPatch {
  const changes: ManualBookMetadataPatch = {}
  for (const [field] of textFields) {
    const value = draft[field].trim()
    if (value !== initial[field].trim()) changes[field] = value || null
  }
  const authors = authorsFromDraft(draft.authors)
  if (authors.join("\n") !== authorsFromDraft(initial.authors).join("\n")) changes.authors = authors
  const previousIndex = initial.seriesIndex.trim() === "" ? null : Number(initial.seriesIndex)
  const index = draft.seriesIndex.trim() === "" ? null : Number(draft.seriesIndex)
  if (index !== previousIndex) changes.seriesIndex = index
  const description = draft.description.trim()
  if (description !== initial.description.trim()) changes.description = description || null
  return changes
}

function BookMetadataForm({ book, onSubmit, onCancel, saving, error }: {
  book: BookDetail
  onSubmit: (changes: ManualBookMetadataPatch) => void
  onCancel: () => void
  saving: boolean
  error: unknown
}) {
  const prefix = useId()
  const [initial] = useState(() => draftFromBook(book))
  const [draft, setDraft] = useState(initial)
  const changes = metadataChanges(initial, draft)
  useDraftProtection(Object.keys(changes).length > 0)
  const canSave = Object.keys(changes).length > 0 &&
    (typeof changes.seriesIndex !== "number" || Number.isFinite(changes.seriesIndex))
  const setField = (field: keyof MetadataDraft, value: string) => setDraft((current) => ({ ...current, [field]: value }))

  return (
    <form className="iread-book-metadata-form" aria-busy={saving} data-dirty={Object.keys(changes).length > 0} onSubmit={(event) => {
      event.preventDefault()
      if (!saving && canSave) onSubmit(changes)
    }}>
      <div className="iread-book-metadata-form__fields">
        {textFields.map(([field, label]) => (
          <div className="iread-book-metadata-form__field" key={field}>
            <label htmlFor={`${prefix}-${field}`}>{label}</label>
            <Input id={`${prefix}-${field}`} value={draft[field]} disabled={saving}
              onChange={(event) => setField(field, event.target.value)} />
          </div>
        ))}
        <div className="iread-book-metadata-form__field">
          <label htmlFor={`${prefix}-authors`}>作者（每行一位）</label>
          <textarea id={`${prefix}-authors`} rows={3} value={draft.authors} disabled={saving}
            onChange={(event) => setField("authors", event.target.value)} />
        </div>
        <div className="iread-book-metadata-form__field">
          <label htmlFor={`${prefix}-series-index`}>系列序号</label>
          <Input id={`${prefix}-series-index`} type="number" min={0} max={1_000_000} step="any"
            value={draft.seriesIndex} disabled={saving}
            onChange={(event) => setField("seriesIndex", event.target.value)} />
        </div>
        <div className="iread-book-metadata-form__field iread-book-metadata-form__field--wide">
          <label htmlFor={`${prefix}-description`}>简介</label>
          <textarea id={`${prefix}-description`} rows={5} maxLength={10_000} value={draft.description} disabled={saving}
            onChange={(event) => setField("description", event.target.value)} />
        </div>
      </div>
      {error !== null ? (
        <Alert variant="destructive"><AlertDescription>{describeApiError(error)}</AlertDescription></Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={saving || !Object.keys(changes).length}
          onClick={() => setDraft(initial)}>还原表单</Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>取消</Button>
        <Button type="submit" disabled={saving || !canSave}>
          {saving ? "正在保存…" : "保存"}
        </Button>
      </DialogFooter>
    </form>
  )
}

function BookMetadataLoader({ bookId, ...formProps }: Omit<Parameters<typeof BookMetadataForm>[0], "book"> & {
  bookId: string
}) {
  const query = useQuery({
    queryKey: libraryQueryKeys.book(bookId),
    queryFn: ({ signal }) => fetchBookDetail(bookId, signal),
    refetchOnMount: "always",
  })
  if (query.isPending || !query.isFetchedAfterMount) return <Skeleton className="iread-book-metadata-form__loading" />
  if (!query.data) return <QueryError title="无法读取元数据" error={query.error} onRetry={() => void query.refetch()} />
  return <BookMetadataForm book={query.data} {...formProps} />
}

export function BookMetadataDialog({ bookId, title, open, onOpenChange, onSaved, restoreFocus }: {
  bookId: string
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
  restoreFocus: (event: Event) => void
}) {
  const saving = useRef(false)
  const mutation = useMutation({
    mutationFn: (changes: ManualBookMetadataPatch) => updateManualBookMetadata(bookId, changes),
    networkMode: "always",
    onSuccess: () => { onOpenChange(false); onSaved() },
    onSettled: () => { saving.current = false },
  })
  const { content, requestClose, confirmation } = useEditClose(() => {
    mutation.reset()
    onOpenChange(false)
  })
  const changeOpen = (next: boolean) => {
    if (!next && !saving.current) requestClose()
  }
  const keepOpenWhileSaving = (event: Event) => {
    if (saving.current) event.preventDefault()
  }
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent ref={content} className="iread-book-metadata-dialog" onCloseAutoFocus={restoreFocus}
        showCloseButton={!mutation.isPending} onEscapeKeyDown={keepOpenWhileSaving}
        onInteractOutside={keepOpenWhileSaving}>
        <DialogHeader>
          <DialogTitle>手动编辑</DialogTitle>
          <DialogDescription>编辑《{title}》的元数据。清空字段后，在线刷新和重新整理会保留这个设置。</DialogDescription>
        </DialogHeader>
        {open ? <BookMetadataLoader bookId={bookId} onCancel={() => changeOpen(false)}
          saving={mutation.isPending} error={mutation.error} onSubmit={(changes) => {
            if (saving.current) return
            saving.current = true
            mutation.mutate(changes)
          }} /> : null}
        {confirmation}
      </DialogContent>
    </Dialog>
  )
}
