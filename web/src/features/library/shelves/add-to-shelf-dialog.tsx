import { useQuery } from "@tanstack/react-query"
import { useRef, useState, type RefObject } from "react"
import { Check } from "lucide-react"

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
import { Skeleton } from "@/components/ui/skeleton"

import { describeApiError } from "../errors"
import { libraryQueryKeys } from "../query-keys"
import { fetchBookCollections, putCollectionBooks } from "./api"
import { collectionDiff } from "./shelf"
import { collectionColorKey } from "./icon-model"
import { CollectionIcon } from "./icons"
import { useRefreshShelves, useShelves } from "./hooks"
import type { Collection } from "./types"

interface AddToShelfDialogProps {
  bookId: string
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (message: string) => void
  restoreFocus?: (event: Event) => void
}

export function AddToShelfDialog({
  bookId,
  title,
  open,
  onOpenChange,
  onSaved,
  restoreFocus,
}: AddToShelfDialogProps) {
  const savingRef = useRef(false)
  return (
    <Dialog open={open} onOpenChange={(next) => { if (next || !savingRef.current) onOpenChange(next) }}>
      <DialogContent className="iread-shelf-dialog" onCloseAutoFocus={restoreFocus}>
        <DialogHeader>
          <DialogTitle>管理书架</DialogTitle>
          <DialogDescription>
            选择《{title}》所属的书架。取消勾选会移出对应书架。
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <AddToShelfLoader
            bookId={bookId}
            savingRef={savingRef}
            onCancel={() => {
              onOpenChange(false)
            }}
            onSaved={(message) => {
              onOpenChange(false)
              onSaved?.(message)
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** 先取书架与书籍归属，再以初始值挂载多选表单，避免 effect 回写状态。 */
function AddToShelfLoader({
  bookId,
  savingRef,
  onCancel,
  onSaved,
}: {
  bookId: string
  savingRef: RefObject<boolean>
  onCancel: () => void
  onSaved: (message: string) => void
}) {
  const shelvesQuery = useShelves()
  const collectionsQuery = useQuery({
    queryKey: libraryQueryKeys.bookCollections(bookId),
    queryFn: ({ signal }) => fetchBookCollections(bookId, signal),
    refetchOnMount: "always",
  })
  const [initialIds, setInitialIds] = useState<string[] | null>(null)

  if (initialIds === null && collectionsQuery.isFetchedAfterMount && collectionsQuery.isSuccess) {
    setInitialIds(collectionsQuery.data.map((item) => item.collectionId))
  }

  if (
    (shelvesQuery.data === undefined && shelvesQuery.isError) ||
    (initialIds === null && collectionsQuery.isFetchedAfterMount && collectionsQuery.isError)
  ) {
    return (
      <>
        <Alert variant="destructive">
          <AlertDescription>
            {describeApiError(shelvesQuery.error ?? collectionsQuery.error)}
          </AlertDescription>
        </Alert>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            取消
          </Button>
          <Button
            type="button"
            onClick={() => {
              void shelvesQuery.refetch()
              void collectionsQuery.refetch()
            }}
          >
            重试
          </Button>
        </DialogFooter>
      </>
    )
  }

  if (shelvesQuery.data === undefined || initialIds === null) {
    return (
      <div className="iread-shelf-picker" aria-busy="true">
        <Skeleton className="iread-shelf-picker__skeleton" />
        <Skeleton className="iread-shelf-picker__skeleton" />
      </div>
    )
  }

  return (
    <AddToShelfPicker
      bookId={bookId}
      currentIds={initialIds}
      collections={shelvesQuery.data.collections}
      savingRef={savingRef}
      onCancel={onCancel}
      onSaved={onSaved}
    />
  )
}

function AddToShelfPicker({
  bookId,
  currentIds,
  collections,
  savingRef,
  onCancel,
  onSaved,
}: {
  bookId: string
  currentIds: string[]
  collections: Collection[]
  savingRef: RefObject<boolean>
  onCancel: () => void
  onSaved: (message: string) => void
}) {
  const refreshShelves = useRefreshShelves()
  const [confirmedIds, setConfirmedIds] = useState(currentIds)
  const [selected, setSelected] = useState(() => new Set(currentIds))
  const [saveFailure, setSaveFailure] = useState<{
    updated: number
    remaining: number
    error: unknown
  } | null>(null)
  const [busy, setBusy] = useState(false)

  const toggle = (collectionId: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(collectionId)) {
        next.delete(collectionId)
      } else {
        next.add(collectionId)
      }
      return next
    })
  }

  const submit = async () => {
    if (savingRef.current) return
    const diff = collectionDiff(confirmedIds, [...selected])
    const changes = [
      ...diff.add.map((id) => ({ id, include: true })),
      ...diff.remove.map((id) => ({ id, include: false })),
    ]
    if (changes.length === 0) {
      onSaved("书架归属未变化。")
      return
    }

    savingRef.current = true
    setBusy(true)
    setSaveFailure(null)
    const confirmed = new Set(confirmedIds)
    let remaining = 0
    let firstError: unknown = null
    try {
      for (const { id, include } of changes) {
        try {
          await putCollectionBooks(id, include ? { add: [bookId] } : { remove: [bookId] })
          if (include) {
            confirmed.add(id)
          } else {
            confirmed.delete(id)
          }
        } catch (error) {
          remaining += 1
          firstError ??= error
        }
      }
      setConfirmedIds([...confirmed])
      await refreshShelves()
      if (remaining > 0) {
        setSaveFailure({ updated: changes.length - remaining, remaining, error: firstError })
      } else {
        onSaved("已更新书架归属。")
      }
    } finally {
      savingRef.current = false
      setBusy(false)
    }
  }

  return (
    <form
      className="iread-shelf-picker"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {collections.length === 0 ? (
        <p className="iread-shelf-picker__empty">
          还没有手动书架。请先在书库中新建书架。
        </p>
      ) : (
        <ul className="iread-shelf-picker__list">
          {collections.map((collection) => {
            const checked = selected.has(collection.collectionId)
            return (
              <li key={collection.collectionId}>
                <label
                  className="iread-shelf-picker__item"
                  data-checked={checked}
                >
                  <input
                    type="checkbox"
                    className="iread-shelf-picker__checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={() => {
                      toggle(collection.collectionId)
                    }}
                  />
                  <span
                    className="iread-shelf-picker__icon"
                    data-color={collectionColorKey(collection.color)}
                  >
                    <CollectionIcon icon={collection.icon} />
                  </span>
                  <span className="iread-shelf-picker__name">
                    {collection.name}
                  </span>
                  <span className="iread-shelf-picker__count">
                    {collection.bookCount}
                  </span>
                  <span className="iread-shelf-picker__check" aria-hidden="true">
                    {checked ? <Check /> : null}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}

      {saveFailure !== null ? (
        <Alert variant="destructive">
          <AlertDescription>
            已更新 {saveFailure.updated} 个书架，{saveFailure.remaining} 个待重试。
            {describeApiError(saveFailure.error, { fallback: "无法保存书架归属。" })}
          </AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </Button>
        <Button type="submit" disabled={busy || collections.length === 0}>
          {busy ? "保存中" : saveFailure === null ? "保存" : "重试未完成项"}
        </Button>
      </DialogFooter>
    </form>
  )
}
