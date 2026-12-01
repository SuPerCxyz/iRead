import { useCallback, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"

import { CollectionFormDialog } from "./collection-form-dialog"
import { AlertDialogConfirm } from "./confirm-dialog"
import { deleteCollection } from "./api"
import { describeApiError } from "../errors"
import { libraryQueryKeys } from "../query-keys"
import { useRefreshShelves } from "./hooks"
import type { Collection, ShelvesSnapshot } from "./types"

export interface ShelfActionState {
  notice: string | null
  openCreate: () => void
  openEdit: (collection: Collection) => void
  requestDelete: (collection: Collection) => void
  dialogs: ReactNode
}

/**
 * 书架的新建/重命名/删除状态与对话框。
 * 主侧栏使用同一套管理对话框，删除书架时保留书籍。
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
  const queryClient = useQueryClient()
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
      setNotice(`已删除书架「${deleting.name}」，图书未受影响。`)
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
          queryClient.setQueryData<ShelvesSnapshot>(
            libraryQueryKeys.shelves(),
            (snapshot) => {
              if (snapshot === undefined) {
                return undefined
              }
              const collections = snapshot.collections.map((item) =>
                item.collectionId === saved.collectionId ? saved : item,
              )
              if (mode === "create") {
                collections.push(saved)
              }
              return { ...snapshot, collections }
            },
          )
          if (mode === "create") {
            setNotice(`已新建书架「${saved.name}」。`)
            onSelectCreated(saved)
          } else {
            setNotice(`已将书架重命名为「${saved.name}」。`)
          }
          void refresh()
        }}
      />
      <AlertDialogConfirm
        open={deleting !== null}
        title={`删除书架「${deleting?.name ?? ""}」？`}
        description="只会删除这个书架及其归属关系，不会删除任何图书或阅读进度。"
        confirmLabel="删除书架"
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
    dialogs,
  }
}
