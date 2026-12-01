import { useQuery } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

import { describeApiError } from "../errors"
import { libraryQueryKeys } from "../query-keys"
import { fetchBookCollections } from "./api"
import { collectionColorKey } from "./icon-model"
import { CollectionIcon } from "./icons"

export function BookCollections({ bookId }: { bookId: string }) {
  const query = useQuery({
    queryKey: libraryQueryKeys.bookCollections(bookId),
    queryFn: ({ signal }) => fetchBookCollections(bookId, signal),
  })

  return (
    <section className="iread-book-collections" aria-label="所属书架">
      <h2 className="iread-book-collections__title">所属书架</h2>
      {query.isPending ? (
        <Skeleton className="iread-book-collections__skeleton" />
      ) : query.isError ? (
        <div>
          <p className="iread-book-collections__note" role="alert">
            {describeApiError(query.error, { fallback: "无法读取所属书架。" })}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>重试</Button>
        </div>
      ) : query.data.length === 0 ? (
        <p className="iread-book-collections__note">还没有加入任何书架。</p>
      ) : (
        <ul className="iread-book-collections__chips">
          {query.data.map((collection) => (
            <li key={collection.collectionId}>
              <span className="iread-book-collections__chip" data-color={collectionColorKey(collection.color)}>
                <CollectionIcon icon={collection.icon} />
                <span>{collection.name}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
