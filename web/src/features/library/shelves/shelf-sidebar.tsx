import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Heart,
  Pencil,
  Trash2,
} from "lucide-react"
import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"

import { Button } from "@/components/ui/button"

import { useShelfGroupState, useShelves } from "./hooks"
import { CollectionShelfLink, ShelfLink, ShelfStatus, SystemShelfLinks } from "./shelf-list"
import {
  shelfHref,
  visibleSeries,
  type LibraryShelf,
} from "./shelf"
import type { Collection, ShelvesSnapshot } from "./types"
import { useShelfCollectionActions } from "./use-collection-actions"

const SERIES_PREVIEW_LIMIT = 5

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
  return (
    <CollectionShelfLink collection={collection} current={current} onSelect={onSelect} actions={
      <div className="iread-shelf-nav__actions">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={`重命名书架「${collection.name}」`}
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
          aria-label={`删除书架「${collection.name}」`}
          onClick={() => {
            onDelete(collection)
          }}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    } />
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
      <nav className="iread-shelf-nav" aria-label="书库分组">
        <section className="iread-shelf-group" data-group="collections">
          <ShelfGroupHeader
            id={`${idPrefix}-collections`}
            title="书架"
            open={groups.state.collections}
            onToggle={() => {
              groups.toggle("collections")
            }}
            count={shelves.collections.length}
            action={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="iread-shelf-group__action"
                aria-label="新建书架"
                title="新建书架"
                onClick={onCreate}
              >
                <FolderPlus aria-hidden="true" />
              </Button>
            }
          />
          <div
            className="iread-shelf-group__body"
            id={`${idPrefix}-collections`}
            hidden={!groups.state.collections}
          >
            {activeCollectionMissing ? (
              <p className="iread-shelf-nav__note" role="status">
                当前书架已不存在，已回到全部图书。
              </p>
            ) : null}
            {shelves.collections.length === 0 ? (
              <p className="iread-shelf-nav__note">
                还没有手动书架。
              </p>
            ) : (
              <ul className="iread-shelf-nav__list">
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
          </div>
        </section>

        <section className="iread-shelf-group" data-group="system">
          <ShelfGroupHeader
            id={`${idPrefix}-system`}
            title="智能书架"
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
            <SystemShelfLinks items={shelves.system} current={shelf} onSelect={onSelectShelf} />
          </ul>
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
          <div
            className="iread-shelf-group__body"
            id={`${idPrefix}-series`}
            hidden={!groups.state.series}
          >
            {shelves.series.length === 0 ? (
              <p className="iread-shelf-nav__note">
                整理出系列后会显示在这里。
              </p>
            ) : (
              <>
                <ul className="iread-shelf-nav__list">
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
            )}
          </div>
        </section>

        <section className="iread-shelf-group" data-group="favorites" aria-label="收藏">
          <ul className="iread-shelf-nav__list">
            <ShelfLink
              shelf={{ kind: "favorites" }}
              current={shelf}
              label="收藏"
              count={shelves.favoritesCount}
              icon={<Heart aria-hidden="true" />}
              onSelect={onSelectShelf}
            />
          </ul>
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

export function ShelfNavigation({ shelf, onNavigate }: {
  shelf: LibraryShelf | null
  onNavigate: () => void
}) {
  const navigate = useNavigate()
  const onSelectShelf = (next: LibraryShelf | null) => {
    navigate(shelfHref(next))
    onNavigate()
  }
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
      if (!groups.state.collections) {
        groups.toggle("collections")
      }
      onSelectShelf({
        kind: "collection",
        collectionId: collection.collectionId,
      })
    },
  })

  return (
    <div className="iread-shelf-navigation">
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
          idPrefix="iread-shelf-navigation"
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
    </div>
  )
}
