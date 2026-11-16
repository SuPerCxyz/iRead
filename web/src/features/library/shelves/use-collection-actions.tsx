import { useCallback, useState, type ReactNode } from "react"

import { CollectionFormDialog } from "./collection-form-dialog"
import { AlertDialogConfirm } from "./confirm-dialog"
import { deleteCollection } from "./api"
import { describeApiError } from "../errors"
import { useRefreshShelves } from "./hooks"
import type { Collection } from "./types"

export interface ShelfActionState {
  notice: string | null
  openCreate: () => void
  openEdit: (collection: Collection) => void
  requestDelete: (collection: Collection) => void
  clearNotice: () => void
  dialogs: ReactNode
}

/**
 * 收藏的新建/重命名/删除状态与对话框。
 * 桌面侧栏和手机 Sheet 共用，删除只移除书架归属，不删图书。
 */
export function useShelfCollectionActions({
  collectionCount,
  activeCollectionId,
  onCollectionRemoved,
  onSelectCreated,
}: {
  collectionCount: number
  activeCollectionId: string | null
  onCollectionRemoved: () => void
  onSelectCreated: (collection: Collection) => void
}): ShelfActionState {
  const refresh = useRefreshShelves()
  const [notice, setNotice] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Collection | null>(null)
  const [deleting, setDeleting] = useState<Collection | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<unknown | null>(null)

  const openCreate = useCallback(() => {
    setEditing(null)
    setFormOpen(true)
  }, [])
  const openEdit = useCallback((collection: Collection) => {
    setEditing(collection)
    setFormOpen(true)
  }, [])
  const requestDelete = useCallback((collection: Collection) => {
    setDeleteError(null)
    setDeleting(collection)
  }, [])

  const confirmDelete = async () => {
    if (deleting === null) {
      return
    }
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await deleteCollection(deleting.collectionId)
      setNotice(`已删除收藏「${deleting.name}」，图书未受影响。`)
      if (deleting.collectionId === activeCollectionId) {
        onCollectionRemoved()
      }
      setDeleting(null)
      await refresh()
    } catch (error) {
      setDeleteError(error)
    } finally {
      setDeleteBusy(false)
    }
  }

  const dialogs = (
    <>
      <CollectionFormDialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open)
          if (!open) {
            setEditing(null)
          }
        }}
        collection={editing}
        defaultSortOrder={collectionCount}
        onSaved={(saved, mode) => {
          setNotice(null)
          if (mode === "create") {
            onSelectCreated(saved)
          }
          void refresh()
        }}
      />
      <AlertDialogConfirm
        open={deleting !== null}
        title={`删除收藏「${deleting?.name ?? ""}」？`}
        description="只会删除这个书架及其归属关系，不会删除任何图书或阅读进度。"
        confirmLabel="删除收藏"
        busy={deleteBusy}
        error={deleteError === null ? null : describeApiError(deleteError)}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) {
            setDeleting(null)
            setDeleteError(null)
          }
        }}
        onConfirm={() => {
          void confirmDelete()
        }}
      />
    </>
  )

  return {
    notice,
    openCreate,
    openEdit,
    requestDelete,
    clearNotice: () => {
      setNotice(null)
    },
    dialogs,
  }
}
