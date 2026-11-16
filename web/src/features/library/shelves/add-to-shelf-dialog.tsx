import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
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
import { fetchBookCollections, putBookCollections } from "./api"
import { collectionDiff } from "./shelf"
import { collectionColorKey } from "./icon-model"
import { CollectionIcon } from "./icons"
import { useRefreshShelves, useShelves } from "./hooks"

interface AddToShelfDialogProps {
  bookId: string
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (message: string) => void
}

export function AddToShelfDialog({
  bookId,
  title,
  open,
  onOpenChange,
  onSaved,
}: AddToShelfDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="iread-shelf-dialog">
        <DialogHeader>
          <DialogTitle>加入书架</DialogTitle>
          <DialogDescription>
            为《{title}》选择收藏；可以多选，保存后立即生效。
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <AddToShelfLoader
            bookId={bookId}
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
  onCancel,
  onSaved,
}: {
  bookId: string
  onCancel: () => void
  onSaved: (message: string) => void
}) {
  const shelvesQuery = useShelves()
  const collectionsQuery = useQuery({
    queryKey: libraryQueryKeys.bookCollections(bookId),
    queryFn: ({ signal }) => fetchBookCollections(bookId, signal),
  })

  if (shelvesQuery.isPending || collectionsQuery.isPending) {
    return (
      <div className="iread-shelf-picker" aria-busy="true">
        <Skeleton className="iread-shelf-picker__skeleton" />
        <Skeleton className="iread-shelf-picker__skeleton" />
      </div>
    )
  }

  const loadError = shelvesQuery.error ?? collectionsQuery.error
  if (loadError !== null && loadError !== undefined) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{describeApiError(loadError)}</AlertDescription>
      </Alert>
    )
  }

  const current = collectionsQuery.data ?? []
  return (
    <AddToShelfPicker
      bookId={bookId}
      currentIds={current.map((item) => item.collectionId)}
      collections={shelvesQuery.data?.collections ?? []}
      onCancel={onCancel}
      onSaved={onSaved}
    />
  )
}

function AddToShelfPicker({
  bookId,
  currentIds,
  collections,
  onCancel,
  onSaved,
}: {
  bookId: string
  currentIds: string[]
  collections: { collectionId: string; name: string; icon: string | null; color: string | null; bookCount: number }[]
  onCancel: () => void
  onSaved: (message: string) => void
}) {
  const queryClient = useQueryClient()
  const refreshShelves = useRefreshShelves()
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(currentIds),
  )
  const [submitError, setSubmitError] = useState<unknown | null>(null)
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
    setBusy(true)
    setSubmitError(null)
    try {
      const next = [...selected]
      const diff = collectionDiff(currentIds, next)
      if (diff.add.length === 0 && diff.remove.length === 0) {
        onSaved("收藏归属未变化。")
        return
      }
      const saved = await putBookCollections(bookId, next)
      queryClient.setQueryData(libraryQueryKeys.bookCollections(bookId), saved)
      await refreshShelves()
      onSaved(
        saved.length === 0
          ? "已移出全部收藏。"
          : `已保存到 ${saved.length} 个收藏。`,
      )
    } catch (error) {
      setSubmitError(error)
    } finally {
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
          还没有收藏。先在书库左侧书架栏新建收藏，再回来加入。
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

      {submitError !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{describeApiError(submitError)}</AlertDescription>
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
          {busy ? "保存中" : "保存"}
        </Button>
      </DialogFooter>
    </form>
  )
}
