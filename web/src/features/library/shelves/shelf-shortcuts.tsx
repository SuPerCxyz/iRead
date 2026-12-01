import { ChevronDown } from "lucide-react"
import { Popover } from "radix-ui"
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"

import type { useShelves } from "./hooks"
import type { LibraryShelf } from "./shelf"
import { CollectionShelfLink, ShelfStatus, SystemShelfLinks } from "./shelf-list"
import { ShelfNavigation } from "./shelf-sidebar"

const shortcuts = [
  { kind: "collection", label: "书架", empty: "还没有手动书架。" },
  { kind: "system", label: "智能书架", empty: "暂无智能书架。" },
] as const

const currentShelfLink = 'a[aria-current="page"]'
const retryButton = '[role="alert"] button'

type ShelfQuery = ReturnType<typeof useShelves>

function ShelfShortcut({ label, selected, query, children }: {
  label: string
  selected: boolean
  query: ShelfQuery
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const focusedRetry = useRef<HTMLButtonElement | null>(null)
  const { status, fetchStatus } = query

  useLayoutEffect(() => {
    if (!open) {
      focusedRetry.current = null
      return
    }
    const panel = panelRef.current
    const previous = focusedRetry.current
    if (!panel || !previous) return
    if (previous.isConnected) {
      if (fetchStatus === "idle") focusedRetry.current = null
      return
    }

    const { activeElement, body } = panel.ownerDocument
    if (activeElement !== body && activeElement !== panel) {
      focusedRetry.current = null
      return
    }
    // 没有缓存时，重试会先用加载占位替换按钮。
    if (status === "pending") {
      panel.focus({ preventScroll: true })
      return
    }

    focusedRetry.current = null
    const target = status === "error" ? panel.querySelector<HTMLButtonElement>(retryButton) :
      panel.querySelector<HTMLAnchorElement>(currentShelfLink) ??
      panel.querySelector<HTMLElement>("a[data-shelf], button")
    const nextFocus = target ?? panel
    nextFocus.focus()
  }, [open, status, fetchStatus])

  const retry = () => {
    const panel = panelRef.current
    const button = panel?.querySelector<HTMLButtonElement>(retryButton)
    focusedRetry.current = button && button === panel?.ownerDocument.activeElement ? button : null
    void query.refetch()
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button type="button" variant={selected ? "secondary" : "outline"} className="iread-shelf-shortcuts__trigger">
          {label}<ChevronDown aria-hidden="true" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={panelRef} className="iread-shelf-shortcuts__popover" align="start"
          aria-label={label} sideOffset={6} collisionPadding={12} onOpenAutoFocus={(event) => {
            const current = panelRef.current?.querySelector<HTMLAnchorElement>(currentShelfLink)
            if (!current) return
            event.preventDefault()
            current.focus()
          }} onFocusCapture={(event) => {
            if (event.target !== event.currentTarget && !focusedRetry.current?.contains(event.target)) {
              focusedRetry.current = null
            }
          }}>
          <ShelfStatus isPending={query.isPending} isError={query.isError} error={query.error} onRetry={retry} />
          {children(() => setOpen(false))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function ShelfManagement({ shelf }: { shelf: LibraryShelf | null }) {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button type="button" variant="ghost" className="iread-shelf-shortcuts__trigger">管理书架</Button>
      </SheetTrigger>
      <SheetContent side="bottom" className="iread-shelf-management">
        <SheetHeader>
          <SheetTitle>管理书架</SheetTitle>
          <SheetDescription className="iread-sr-only">管理手动书架和浏览书库分组。</SheetDescription>
        </SheetHeader>
        <div className="iread-shelf-management__body">
          <ShelfNavigation shelf={shelf} onNavigate={() => setOpen(false)} />
        </div>
      </SheetContent>
    </Sheet>
  )
}

export function ShelfShortcuts({ query, current, scopeTitle, showManagement, onSelectShelf }: {
  query: ShelfQuery
  current: LibraryShelf | null
  scopeTitle: string | null
  showManagement: boolean
  onSelectShelf: (shelf: LibraryShelf | null) => void
}) {
  const shelves = query.data

  return (
    <nav className="iread-shelf-shortcuts" aria-label="书架快捷入口">
      {shortcuts.map(({ kind, label, empty }) => (
        <ShelfShortcut key={kind} label={label} selected={current?.kind === kind} query={query}>
          {(close) => {
            const select = (shelf: LibraryShelf | null) => {
              onSelectShelf(shelf)
              close()
            }
            const items = kind === "collection" ? shelves?.collections : shelves?.system
            return (
              <>
                {items?.length === 0 ? <p className="iread-shelf-nav__note">{empty}</p> : null}
                {shelves && items && items.length > 0 ? (
                  <ul className="iread-shelf-nav__list">
                    {kind === "collection" ? shelves.collections.map((collection) => (
                      <CollectionShelfLink key={collection.collectionId} collection={collection} current={current} onSelect={select} />
                    )) : <SystemShelfLinks items={shelves.system} current={current} onSelect={select} />}
                  </ul>
                ) : null}
                {current !== null ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => select(null)}>返回全部图书</Button>
                ) : null}
              </>
            )
          }}
        </ShelfShortcut>
      ))}
      {showManagement ? <ShelfManagement shelf={current} /> : null}
      {scopeTitle !== null ? <span className="iread-shelf-shortcuts__scope" title={scopeTitle}>{scopeTitle}</span> : null}
    </nav>
  )
}
