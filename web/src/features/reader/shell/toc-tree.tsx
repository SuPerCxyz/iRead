import { ArrowRight, ChevronDown, ChevronRight, ExternalLink, NotebookPen, Star } from "lucide-react"
import { useEffect, useId, useRef, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { tocAncestorIds, tocEntryId } from "./toc"

interface TocNode<T> {
  title: string
  children: T[]
}

type TocDestination =
  | { kind: "jump"; onSelect: () => void; pdfPage?: number }
  | { kind: "external"; href: string }

interface TocFavorite {
  saved: boolean
  disabled: boolean
  hasNote: boolean
  editNote: () => void
  toggle: () => void
}

function renderDestination(title: string, destination: TocDestination | null, branch: boolean, current: boolean) {
  const itemClass = cn("iread-reader-toc__item", current && "iread-reader-toc__item--current")
  if (destination === null) {
    return branch ? null : <span className={cn(itemClass, "iread-reader-toc__group")}>{title}</span>
  }
  if (destination.kind === "external") {
    const link = (
      <a
        className={branch ? "iread-reader-toc__destination" : cn(itemClass, "iread-reader-toc__external")}
        data-reader-pdf-outline-url={destination.href}
        href={destination.href}
        target="_blank"
        rel="noreferrer noopener"
        aria-label={`打开 PDF 目录外部链接：${title}`}
        title={branch ? "打开外部链接" : undefined}
      >
        {branch ? <ExternalLink aria-hidden="true" /> : title}
      </a>
    )
    return branch ? <Button asChild size="icon-sm" variant="ghost">{link}</Button> : link
  }
  return (
    <Button
      type="button"
      size={branch ? "icon-sm" : "default"}
      variant="ghost"
      className={branch ? "iread-reader-toc__destination" : itemClass}
      data-reader-toc-jump={branch ? "" : undefined}
      data-reader-pdf-outline-page={destination.pdfPage}
      aria-current={current && !branch ? "location" : undefined}
      aria-label={branch ? `跳转到 ${title}` : undefined}
      title={branch ? "跳转到正文" : undefined}
      onClick={destination.onSelect}
    >
      {branch ? <ArrowRight aria-hidden="true" /> : title}
    </Button>
  )
}

export function ReaderTocTree<T extends TocNode<T>>({
  items,
  currentId,
  open,
  source,
  expanded,
  onExpandedChange,
  destinationFor,
  favoriteFor,
}: {
  items: T[]
  currentId: string | null
  open: boolean
  source: "manifest" | "pdf"
  expanded: ReadonlyMap<string, boolean>
  onExpandedChange: (key: string, expanded: boolean) => void
  destinationFor: (item: T) => TocDestination | null
  favoriteFor?: (item: T, path: number[], titles: string[]) => TocFavorite | null
}) {
  const instanceId = useId()
  const rootRef = useRef<HTMLUListElement>(null)
  const currentAncestors = new Set(tocAncestorIds(currentId))

  useEffect(() => {
    if (!open || currentId === null) return
    const scrollCurrentIntoView = () => {
      const node = rootRef.current?.querySelector<HTMLElement>('[aria-current="location"]')
      const viewport = node?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
      if (!node || !viewport) return
      const nodeRect = node.getBoundingClientRect()
      const viewportRect = viewport.getBoundingClientRect()
      if (nodeRect.top < viewportRect.top || nodeRect.bottom > viewportRect.bottom) {
        viewport.scrollTop += nodeRect.top - viewportRect.top - viewport.clientHeight / 2 + nodeRect.height / 2
      }
    }
    const frame = window.requestAnimationFrame(scrollCurrentIntoView)
    const timer = window.setTimeout(scrollCurrentIntoView, 380)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [open, currentId])

  function renderNodes(nodes: T[], parentId = "", level = 1, parentTitles: string[] = []): ReactNode {
    return nodes.map((item, index) => {
      const id = tocEntryId(parentId, index)
      const key = `${source}:${id}`
      const controls = `${instanceId}-${id}`
      const hasChildren = item.children.length > 0
      const isExpanded = expanded.get(key) ?? currentAncestors.has(id)
      const isCurrent = currentId === id
      const destination = destinationFor(item)
      const titles = [...parentTitles, item.title]
      const favorite = favoriteFor?.(item, id.split(".").map(Number), titles) ?? null

      return (
        <li key={id}>
          <div
            className="iread-reader-toc__row"
            data-level={Math.min(6, level)}
            data-branch={hasChildren}
            data-has-destination={hasChildren && destination !== null || favorite !== null}
          >
            {hasChildren ? (
              <Button
                type="button"
                variant="ghost"
                className={cn("iread-reader-toc__item iread-reader-toc__toggle", isCurrent && "iread-reader-toc__item--current")}
                data-reader-toc-toggle
                aria-label={`${isExpanded ? "收起" : "展开"} ${item.title}`}
                aria-current={isCurrent ? "location" : undefined}
                aria-expanded={isExpanded}
                aria-controls={controls}
                onClick={() => onExpandedChange(key, !isExpanded)}
              >
                {isExpanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                <span>{item.title}</span>
              </Button>
            ) : renderDestination(item.title, destination, false, isCurrent)}
            {(hasChildren && destination !== null || favorite !== null) ? <div className="iread-reader-toc__actions">
              {hasChildren ? renderDestination(item.title, destination, true, isCurrent) : null}
              {favorite !== null ? <Button type="button" size="icon-sm" variant="ghost" className="iread-reader-toc__destination"
                aria-label={`${favorite.hasNote ? "编辑章节笔记" : "添加章节笔记"} ${item.title}`}
                aria-disabled={favorite.disabled} title={favorite.hasNote ? "编辑章节笔记" : "添加章节笔记"}
                onClick={() => { if (!favorite.disabled) favorite.editNote() }}>
                <NotebookPen aria-hidden="true" />
              </Button> : null}
              {favorite !== null ? <Button type="button" size="icon-sm" variant="ghost" className="iread-reader-toc__destination"
                data-reader-toc-favorite aria-label={`${favorite.saved ? "取消收藏章节" : "收藏章节"} ${item.title}`}
                aria-pressed={favorite.saved} aria-disabled={favorite.disabled}
                title={favorite.saved ? "取消收藏章节" : "收藏章节"}
                onClick={() => { if (!favorite.disabled) favorite.toggle() }}>
                <Star aria-hidden="true" />
              </Button> : null}
            </div> : null}
          </div>
          {hasChildren ? (
            <ul id={controls} className="iread-reader-toc__list" hidden={!isExpanded}>
              {isExpanded ? renderNodes(item.children, id, level + 1, titles) : null}
            </ul>
          ) : null}
        </li>
      )
    })
  }

  return (
    <ul
      ref={rootRef}
      className="iread-reader-toc__list"
      data-reader-toc-tree
      data-branching={items.some((item) => item.children.length > 0)}
    >
      {renderNodes(items)}
    </ul>
  )
}
