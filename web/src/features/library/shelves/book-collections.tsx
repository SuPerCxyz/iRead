import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { BookmarkPlus, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

import { describeApiError } from "../errors"
import { libraryQueryKeys } from "../query-keys"
import { AddToShelfDialog } from "./add-to-shelf-dialog"
import { fetchBookCollections, putBookCollections } from "./api"
import { useRefreshShelves } from "./hooks"
import { collectionColorKey } from "./icon-model"
import { CollectionIcon } from "./icons"
import type { Collection } from "./types"

/**
 * 详情页收藏区：显示所属收藏 chips，可直接移出或打开多选对话框。
 * 写操作走 PUT /books/{id}/collections，与卡片「加入书架」一致。
 */
export function BookCollections({
  bookId,
  title,
}: {
  bookId: string
  title: string
}) {
  const queryClient = useQueryClient()
  const refreshShelves = useRefreshShelves()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<unknown | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const query = useQuery({
    queryKey: libraryQueryKeys.bookCollections(bookId),
    queryFn: ({ signal }) => fetchBookCollections(bookId, signal),
  })

  const remove = async (collection: Collection) => {
    const current = query.data ?? []
    const next = current
      .filter((item) => item.collectionId !== collection.collectionId)
      .map((item) => item.collectionId)
    setBusyId(collection.collectionId)
    setError(null)
    setNotice(null)
    try {
      const saved = await putBookCollections(bookId, next)
      queryClient.setQueryData(
        libraryQueryKeys.bookCollections(bookId),
        saved,
      )
      await refreshShelves()
      setNotice(`已从「${collection.name}」移出。`)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusyId(null)
    }
  }

  const collections = query.data ?? []

  return (
    <section className="iread-book-collections" aria-label="所属收藏">
      <div className="iread-book-collections__header">
        <h2 className="iread-book-collections__title">书架</h2>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="iread-book-collections__action"
          onClick={() => {
            setDialogOpen(true)
          }}
        >
          <BookmarkPlus aria-hidden="true" />
          加入书架
        </Button>
      </div>

      {query.isPending ? (
        <Skeleton className="iread-book-collections__skeleton" />
      ) : query.isError ? (
        <p className="iread-book-collections__note" role="status">
          {describeApiError(query.error, {
            fallback: "无法读取所属收藏。",
          })}
        </p>
      ) : collections.length === 0 ? (
        <p className="iread-book-collections__note">
          还没有加入任何收藏。
        </p>
      ) : (
        <ul className="iread-book-collections__chips">
          {collections.map((collection) => (
            <li key={collection.collectionId}>
              <span
                className="iread-book-collections__chip"
                data-color={collectionColorKey(collection.color)}
              >
                <CollectionIcon icon={collection.icon} />
                <span>{collection.name}</span>
                <button
                  type="button"
                  className="iread-book-collections__remove"
                  aria-label={`从收藏「${collection.name}」移出`}
                  disabled={busyId !== null}
                  onClick={() => {
                    void remove(collection)
                  }}
                >
                  <X aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {notice !== null ? (
        <p className="iread-book-collections__note" role="status">
          {notice}
        </p>
      ) : null}
      {error !== null ? (
        <p className="iread-book-collections__note" role="alert">
          {describeApiError(error)}
        </p>
      ) : null}

      <AddToShelfDialog
        bookId={bookId}
        title={title}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onSaved={(message) => {
          setError(null)
          setNotice(message)
          void queryClient.invalidateQueries({
            queryKey: libraryQueryKeys.bookCollections(bookId),
          })
        }}
      />
    </section>
  )
}
