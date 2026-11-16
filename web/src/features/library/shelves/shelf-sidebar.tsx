import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  LibraryBig,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react"
import { useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"

import { QueryError } from "../components/query-error"
import { useShelfGroupState, useShelves } from "./hooks"
import { collectionColorKey } from "./icon-model"
import { CollectionIcon, SystemShelfIcon } from "./icons"
import {
  sameShelf,
  shelfDisplayCount,
  shelfParamValue,
  visibleSeries,
  type LibraryShelf,
} from "./shelf"
import type { Collection, ShelvesSnapshot } from "./types"
import { useShelfCollectionActions } from "./use-collection-actions"

const SERIES_PREVIEW_LIMIT = 5

interface ShelfSelectionProps {
  shelf: LibraryShelf | null
  onSelectShelf: (shelf: LibraryShelf | null) => void
}

function shelfHref(shelf: LibraryShelf | null): string {
  if (shelf === null) {
    return "/library"
  }
  return `/library?shelf=${encodeURIComponent(shelfParamValue(shelf))}`
}

function isPlainLeftClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

function ShelfLink({
  shelf,
  current,
  label,
  count,
  icon,
  onSelect,
}: {
  shelf: LibraryShelf
  current: LibraryShelf | null
  label: string
  count: number | null
  icon?: ReactNode
  onSelect: (shelf: LibraryShelf) => void
}) {
  const active = sameShelf(shelf, current)
  return (
    <li>
      <a
        className="iread-shelf-nav__item"
        href={shelfHref(shelf)}
        data-shelf={shelfParamValue(shelf)}
        data-active={active}
        aria-current={active ? "page" : undefined}
        title={label}
        onClick={(event) => {
          if (!isPlainLeftClick(event)) {
            return
          }
          event.preventDefault()
          onSelect(shelf)
        }}
      >
        <span className="iread-shelf-nav__icon">
          {icon ?? <LibraryBig aria-hidden="true" />}
        </span>
        <span className="iread-shelf-nav__label">{label}</span>
        {shelfDisplayCount(count) !== null ? (
          <span className="iread-shelf-nav__count" data-shelf-count>
            {shelfDisplayCount(count)}
          </span>
        ) : null}
      </a>
    </li>
  )
}

function ShelfGroupHeader({
  id,
  title,
  open,
  onToggle,
  action,
  count,
}: {
  id: string
  title: string
  open: boolean
  onToggle: () => void
  action?: ReactNode
  count: number
}) {
  return (
    <div className="iread-shelf-group__header">
      <button
        type="button"
        className="iread-shelf-group__toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
      >
        {open ? (
          <ChevronDown aria-hidden="true" />
        ) : (
          <ChevronRight aria-hidden="true" />
        )}
        <span>{title}</span>
        <span className="iread-shelf-group__count">{count}</span>
      </button>
      {action}
    </div>
  )
}

function CollectionRow({
  collection,
  current,
  onSelect,
  onEdit,
  onDelete,
}: {
  collection: Collection
  current: LibraryShelf | null
  onSelect: (shelf: LibraryShelf) => void
  onEdit: (collection: Collection) => void
  onDelete: (collection: Collection) => void
}) {
  const shelf: LibraryShelf = {
    kind: "collection",
    collectionId: collection.collectionId,
  }
  const active = sameShelf(shelf, current)
  return (
    <li className="iread-shelf-nav__row" data-active={active}>
      <a
        className="iread-shelf-nav__item"
        href={shelfHref(shelf)}
        data-shelf={shelfParamValue(shelf)}
        data-active={active}
        aria-current={active ? "page" : undefined}
        title={collection.name}
        onClick={(event) => {
          if (!isPlainLeftClick(event)) {
            return
          }
          event.preventDefault()
          onSelect(shelf)
        }}
      >
        <span
          className="iread-shelf-nav__icon"
          data-color={collectionColorKey(collection.color)}
        >
          <CollectionIcon icon={collection.icon} />
        </span>
        <span className="iread-shelf-nav__label">{collection.name}</span>
        <span className="iread-shelf-nav__count" data-shelf-count>
          {shelfDisplayCount(collection.bookCount)}
        </span>
      </a>
      <div className="iread-shelf-nav__actions">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={`重命名收藏「${collection.name}」`}
          onClick={() => {
            onEdit(collection)
          }}
        >
          <Pencil aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={`删除收藏「${collection.name}」`}
          onClick={() => {
            onDelete(collection)
          }}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </li>
  )
}

function ShelvesBody({
  idPrefix,
  shelves,
  shelf,
  onSelectShelf,
  groups,
  onCreate,
  onEdit,
  onDelete,
  notice,
}: {
  /** 桌面侧栏与手机 Sheet 同时挂载，分组 id 必须按实例区分。 */
  idPrefix: string
  shelves: ShelvesSnapshot
  shelf: LibraryShelf | null
  onSelectShelf: (shelf: LibraryShelf | null) => void
  groups: ReturnType<typeof useShelfGroupState>
  onCreate: () => void
  onEdit: (collection: Collection) => void
  onDelete: (collection: Collection) => void
  notice: string | null
}) {
  const [seriesExpanded, setSeriesExpanded] = useState(false)
  const series = visibleSeries(
    shelves.series,
    SERIES_PREVIEW_LIMIT,
    seriesExpanded,
  )
  const activeCollectionMissing =
    shelf?.kind === "collection" &&
    !shelves.collections.some(
      (item) => item.collectionId === shelf.collectionId,
    )

  return (
    <>
      <nav className="iread-shelf-nav" aria-label="书架">
        <section className="iread-shelf-group" data-group="system">
          <ShelfGroupHeader
            id={`${idPrefix}-system`}
            title="智能范围"
            open={groups.state.system}
            onToggle={() => {
              groups.toggle("system")
            }}
            count={shelves.system.length}
          />
          <ul
            className="iread-shelf-nav__list"
            id={`${idPrefix}-system`}
            hidden={!groups.state.system}
          >
            {shelves.system.map((item) => (
              <ShelfLink
                key={item.key}
                shelf={{ kind: "system", key: item.key }}
                current={shelf}
                label={item.label}
                count={item.count}
                icon={<SystemShelfIcon shelfKey={item.key} />}
                onSelect={onSelectShelf}
              />
            ))}
          </ul>
        </section>

        <section className="iread-shelf-group" data-group="collections">
          <ShelfGroupHeader
            id={`${idPrefix}-collections`}
            title="收藏"
            open={groups.state.collections}
            onToggle={() => {
              groups.toggle("collections")
            }}
            count={shelves.collections.length}
            action={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="iread-shelf-group__action"
                aria-label="快速新建收藏"
                onClick={onCreate}
              >
                <FolderPlus aria-hidden="true" />
              </Button>
            }
          />
          {groups.state.collections ? (
            <>
              {activeCollectionMissing ? (
                <p className="iread-shelf-nav__note" role="status">
                  当前收藏已不存在，已回到全部图书。
                </p>
              ) : null}
              {shelves.collections.length === 0 ? (
                <p className="iread-shelf-nav__note">
                  还没有收藏，点上面的 + 新建。
                </p>
              ) : (
                <ul
                  className="iread-shelf-nav__list"
                  id={`${idPrefix}-collections`}
                >
                  {shelves.collections.map((collection) => (
                    <CollectionRow
                      key={collection.collectionId}
                      collection={collection}
                      current={shelf}
                      onSelect={onSelectShelf}
                      onEdit={onEdit}
                      onDelete={onDelete}
                    />
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </section>

        <section className="iread-shelf-group" data-group="series">
          <ShelfGroupHeader
            id={`${idPrefix}-series`}
            title="系列"
            open={groups.state.series}
            onToggle={() => {
              groups.toggle("series")
            }}
            count={shelves.series.length}
          />
          {groups.state.series ? (
            shelves.series.length === 0 ? (
              <p className="iread-shelf-nav__note">
                整理出系列后会显示在这里。
              </p>
            ) : (
              <>
                <ul
                  className="iread-shelf-nav__list"
                  id={`${idPrefix}-series`}
                >
                  {series.items.map((item) => (
                    <ShelfLink
                      key={item.name}
                      shelf={{ kind: "series", name: item.name }}
                      current={shelf}
                      label={item.name}
                      count={item.count}
                      onSelect={onSelectShelf}
                    />
                  ))}
                </ul>
                {series.hidden > 0 ? (
                  <button
                    type="button"
                    className="iread-shelf-nav__more"
                    onClick={() => {
                      setSeriesExpanded(true)
                    }}
                  >
                    查看全部系列（{shelves.series.length}）
                  </button>
                ) : null}
                {seriesExpanded &&
                shelves.series.length > SERIES_PREVIEW_LIMIT ? (
                  <button
                    type="button"
                    className="iread-shelf-nav__more"
                    onClick={() => {
                      setSeriesExpanded(false)
                    }}
                  >
                    收起系列
                  </button>
                ) : null}
              </>
            )
          ) : null}
        </section>
      </nav>

      {notice !== null ? (
        <p className="iread-shelf-nav__note" role="status">
          {notice}
        </p>
      ) : null}
    </>
  )
}

function ShelfStatus({
  isPending,
  isError,
  error,
  onRetry,
}: {
  isPending: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
}) {
  if (isPending) {
    return (
      <div className="iread-shelf-sidebar__skeleton" aria-busy="true">
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
        <Skeleton className="iread-shelf-sidebar__skeleton-row" />
      </div>
    )
  }
  if (isError) {
    return (
      <QueryError title="无法加载书架" error={error} onRetry={onRetry} />
    )
  }
  return null
}

export function ShelfSidebar({ shelf, onSelectShelf }: ShelfSelectionProps) {
  const shelvesQuery = useShelves()
  const groups = useShelfGroupState()
  const shelves = shelvesQuery.data
  const actions = useShelfCollectionActions({
    collectionCount: shelves?.collections.length ?? 0,
    activeCollectionId:
      shelf?.kind === "collection" ? shelf.collectionId : null,
    onCollectionRemoved: () => {
      onSelectShelf(null)
    },
    onSelectCreated: (collection) => {
      onSelectShelf({
        kind: "collection",
        collectionId: collection.collectionId,
      })
    },
  })

  return (
    <aside className="iread-shelf-sidebar" aria-label="书架">
      <div className="iread-shelf-sidebar__header">
        <h2 className="iread-shelf-sidebar__title">书架</h2>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="iread-shelf-sidebar__create"
          onClick={actions.openCreate}
        >
          <FolderPlus aria-hidden="true" />
          新建收藏
        </Button>
      </div>

      {shelves === undefined ? (
        <ShelfStatus
          isPending={shelvesQuery.isPending}
          isError={shelvesQuery.isError}
          error={shelvesQuery.error}
          onRetry={() => {
            void shelvesQuery.refetch()
          }}
        />
      ) : (
        <ShelvesBody
          idPrefix="iread-shelf-desktop"
          shelves={shelves}
          shelf={shelf}
          onSelectShelf={onSelectShelf}
          groups={groups}
          onCreate={actions.openCreate}
          onEdit={actions.openEdit}
          onDelete={actions.requestDelete}
          notice={actions.notice}
        />
      )}

      {actions.dialogs}
    </aside>
  )
}

function MobileChip({
  shelf,
  current,
  label,
  count,
  onSelect,
  icon,
}: {
  /** null 表示「全部图书」，不高亮任何具体书架。 */
  shelf: LibraryShelf | null
  current: LibraryShelf | null
  label: string
  count: number | null
  onSelect: (shelf: LibraryShelf | null) => void
  icon?: ReactNode
}) {
  const active = sameShelf(shelf, current)
  return (
    <a
      className="iread-shelf-chips__chip"
      href={shelfHref(shelf)}
      data-shelf={shelf === null ? "all" : shelfParamValue(shelf)}
      data-active={active}
      aria-current={active ? "page" : undefined}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) {
          return
        }
        event.preventDefault()
        onSelect(shelf)
      }}
    >
      {icon}
      <span>{label}</span>
      {shelfDisplayCount(count) !== null ? (
        <span className="iread-shelf-chips__count" data-shelf-count>
          {shelfDisplayCount(count)}
        </span>
      ) : null}
    </a>
  )
}

export function ShelfMobileBar({ shelf, onSelectShelf }: ShelfSelectionProps) {
  const shelvesQuery = useShelves()
  const groups = useShelfGroupState()
  const [sheetOpen, setSheetOpen] = useState(false)
  const shelves = shelvesQuery.data
  const actions = useShelfCollectionActions({
    collectionCount: shelves?.collections.length ?? 0,
    activeCollectionId:
      shelf?.kind === "collection" ? shelf.collectionId : null,
    onCollectionRemoved: () => {
      onSelectShelf(null)
    },
    onSelectCreated: (collection) => {
      onSelectShelf({
        kind: "collection",
        collectionId: collection.collectionId,
      })
    },
  })

  const closeSheet = () => {
    setSheetOpen(false)
    actions.clearNotice()
  }

  return (
    <div className="iread-shelf-mobile" data-shelf-mobile>
      <div className="iread-shelf-chips" role="group" aria-label="书架快捷筛选">
        <MobileChip
          shelf={null}
          current={shelf}
          label="全部"
          count={null}
          onSelect={() => {
            onSelectShelf(null)
          }}
        />
        {(shelves?.system ?? []).map((item) => (
          <MobileChip
            key={item.key}
            shelf={{ kind: "system", key: item.key }}
            current={shelf}
            label={item.label}
            count={item.count}
            icon={<SystemShelfIcon shelfKey={item.key} />}
            onSelect={onSelectShelf}
          />
        ))}
        {(shelves?.collections ?? []).map((collection) => (
          <MobileChip
            key={collection.collectionId}
            shelf={{
              kind: "collection",
              collectionId: collection.collectionId,
            }}
            current={shelf}
            label={collection.name}
            count={collection.bookCount}
            icon={<CollectionIcon icon={collection.icon} />}
            onSelect={onSelectShelf}
          />
        ))}
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="iread-shelf-mobile__more"
        onClick={() => {
          setSheetOpen(true)
        }}
      >
        <MoreHorizontal aria-hidden="true" />
        更多
      </Button>

      <Sheet
        open={sheetOpen}
        onOpenChange={(open) => {
          if (!open) {
            closeSheet()
          } else {
            setSheetOpen(true)
          }
        }}
      >
        <SheetContent side="bottom" className="iread-shelf-sheet">
          <SheetHeader>
            <SheetTitle>全部书架</SheetTitle>
            <SheetDescription>
              智能范围、收藏与系列；选择后立即筛选书库。
            </SheetDescription>
          </SheetHeader>
          <div className="iread-shelf-sheet__scroll">
            {shelves !== undefined ? (
              <ShelvesBody
                idPrefix="iread-shelf-mobile"
                shelves={shelves}
                shelf={shelf}
                onSelectShelf={(next) => {
                  onSelectShelf(next)
                  setSheetOpen(false)
                }}
                groups={groups}
                onCreate={() => {
                  setSheetOpen(false)
                  actions.openCreate()
                }}
                onEdit={(collection) => {
                  setSheetOpen(false)
                  actions.openEdit(collection)
                }}
                onDelete={(collection) => {
                  setSheetOpen(false)
                  actions.requestDelete(collection)
                }}
                notice={actions.notice}
              />
            ) : (
              <ShelfStatus
                isPending={shelvesQuery.isPending}
                isError={shelvesQuery.isError}
                error={shelvesQuery.error}
                onRetry={() => {
                  void shelvesQuery.refetch()
                }}
              />
            )}
          </div>
          <SheetFooter>
            <Button
              type="button"
              onClick={() => {
                setSheetOpen(false)
                actions.openCreate()
              }}
            >
              <FolderPlus aria-hidden="true" />
              新建收藏
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {actions.dialogs}
    </div>
  )
}
