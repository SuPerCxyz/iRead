import { LibraryBig } from "lucide-react"
import type { ReactNode } from "react"

import { Skeleton } from "@/components/ui/skeleton"

import { QueryError } from "../components/query-error"
import { collectionColorKey } from "./icon-model"
import { CollectionIcon, SystemShelfIcon } from "./icons"
import { sameShelf, shelfDisplayCount, shelfHref, shelfParamValue, type LibraryShelf } from "./shelf"
import type { Collection, ShelvesSnapshot } from "./types"

interface ShelfChoice {
  current: LibraryShelf | null
  onSelect: (shelf: LibraryShelf) => void
}

export function ShelfLink({ shelf, current, label, count, icon, iconColor, onSelect, actions }: ShelfChoice & {
  shelf: LibraryShelf
  label: string
  count: number | null
  icon?: ReactNode
  iconColor?: string
  actions?: ReactNode
}) {
  const active = sameShelf(shelf, current)
  const displayCount = shelfDisplayCount(count)
  return (
    <li className={actions ? "iread-shelf-nav__row" : undefined} data-active={actions ? active : undefined}>
      <a className="iread-shelf-nav__item" href={shelfHref(shelf)} data-shelf={shelfParamValue(shelf)}
        data-active={active} aria-current={active ? "page" : undefined} title={label} onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          onSelect(shelf)
        }}>
        <span className="iread-shelf-nav__icon" data-color={iconColor}>
          {icon ?? <LibraryBig aria-hidden="true" />}
        </span>
        <span className="iread-shelf-nav__label">{label}</span>
        {displayCount !== null ? <span className="iread-shelf-nav__count" data-shelf-count>{displayCount}</span> : null}
      </a>
      {actions}
    </li>
  )
}

export function CollectionShelfLink({ collection, current, onSelect, actions }: ShelfChoice & {
  collection: Collection
  actions?: ReactNode
}) {
  return (
    <ShelfLink shelf={{ kind: "collection", collectionId: collection.collectionId }} current={current}
      label={collection.name} count={collection.bookCount} icon={<CollectionIcon icon={collection.icon} />}
      iconColor={collectionColorKey(collection.color)} onSelect={onSelect} actions={actions} />
  )
}

export function SystemShelfLinks({ items, current, onSelect }: ShelfChoice & { items: ShelvesSnapshot["system"] }) {
  return items.map((item) => (
    <ShelfLink key={item.key} shelf={{ kind: "system", key: item.key }} current={current}
      label={item.label} count={item.count} icon={<SystemShelfIcon shelfKey={item.key} />} onSelect={onSelect} />
  ))
}

export function ShelfStatus({ isPending, isError, error, onRetry }: {
  isPending: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
}) {
  if (isPending) {
    return (
      <div className="iread-shelf-sidebar__skeleton" role="status" aria-label="正在加载书架" aria-busy="true">
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
      </div>
    )
  }
  if (isError) return <QueryError title="无法加载书架" error={error} onRetry={onRetry} />
  return null
}
