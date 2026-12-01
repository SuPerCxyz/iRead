import type { PdfOutlineEntry } from "../pdf"
import { chapterFragment } from "../epub/sanitize"
import type { PdfAnnotationRect } from "../reading-tools"
import {
  progressPercentForPage,
  type EpubCfiLocatorPayload,
  type EpubReaderManifest,
  type ReaderLocation,
  type ReaderManifest,
  type ReaderTocItem,
} from "../types"

export interface FlatTocEntry {
  id: string
  item: ReaderTocItem
  level: number
}

export interface FlatPdfOutlineEntry {
  id: string
  entry: PdfOutlineEntry
  level: number
}

export function tocEntryId(parentId: string, index: number): string {
  return parentId.length === 0 ? String(index) : `${parentId}.${index}`
}

export function tocNodeAt<T extends { children: T[] }>(items: readonly T[], path: readonly number[]): T | null {
  let node: T | null = null
  for (const index of path) {
    const next = items[index]
    if (next === undefined) return null
    node = next
    items = next.children
  }
  return node
}

export function pdfSectionTitles(items: PdfOutlineEntry[], rect: PdfAnnotationRect): string[] | undefined {
  let page = 0
  let top = Infinity
  let matches: string[][] = []
  const visit = (items: PdfOutlineEntry[], parents: string[]) => {
    for (const item of items) {
      const titles = [...parents, item.title]
      const target = item.destination
      if (target && target.page <= rect.page && (target.page < rect.page || target.top === undefined || target.top >= rect.top)) {
        const coordinate = target.top ?? Infinity
        if (target.page > page || target.page === page && coordinate < top) {
          matches = [titles]
          page = target.page
          top = coordinate
        } else if (target.page === page && coordinate === top) {
          matches.push(titles)
        }
      }
      visit(item.children, titles)
    }
  }
  visit(items, [])
  const common = matches[0]?.filter((_, index, first) => matches.every(path =>
    first.slice(0, index + 1).every((title, i) => title === path[i]))) ?? []
  return common.length ? common : undefined
}

export function tocAncestorIds(id: string | null): string[] {
  if (id === null) return []
  const parts = id.split(".")
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("."))
}

export function flattenPdfOutline(
  entries: PdfOutlineEntry[],
): FlatPdfOutlineEntry[] {
  const result: FlatPdfOutlineEntry[] = []
  const walk = (items: PdfOutlineEntry[], parentId: string, depth: number) => {
    items.forEach((entry, index) => {
      const id = tocEntryId(parentId, index)
      result.push({ id, entry, level: depth })
      if (entry.children.length > 0) {
        walk(entry.children, id, depth + 1)
      }
    })
  }
  walk(entries, "", 0)
  return result
}

export function findCurrentPdfOutlineId(entries: FlatPdfOutlineEntry[], page: number | null): string | null {
  if (page === null) return null
  let current: FlatPdfOutlineEntry | null = null
  let nearestPage = 0
  for (const row of entries) {
    const entryPage = row.entry.page
    if (entryPage !== null && entryPage <= page && entryPage >= nearestPage) {
      current = row
      nearestPage = entryPage
    }
  }
  return current?.id ?? null
}

export function flattenToc(toc: ReaderTocItem[]): FlatTocEntry[] {
  const result: FlatTocEntry[] = []
  const walk = (items: ReaderTocItem[], parentId: string, depth: number) => {
    items.forEach((item, index) => {
      const id = tocEntryId(parentId, index)
      result.push({ id, item, level: depth })
      if (item.children.length > 0) {
        walk(item.children, id, depth + 1)
      }
    })
  }
  walk(toc, "", 0)
  return result
}

function pdfPageFromHref(item: ReaderTocItem): number | null {
  for (const value of [item.href, item.fragment]) {
    if (value.length === 0) {
      continue
    }
    const match = /(?:^|[#?&])page=(\d+)/i.exec(value)
    if (match !== null) {
      const page = Number(match[1])
      return Number.isFinite(page) && page >= 1 ? page : null
    }
    const numericFragment = /^#?(\d+)$/.exec(value)
    if (numericFragment !== null) {
      const page = Number(numericFragment[1])
      return Number.isFinite(page) && page >= 1 ? page : null
    }
  }
  return null
}

export function tocItemHasTarget(manifest: Pick<ReaderManifest, "format">, item: ReaderTocItem): boolean {
  if (manifest.format === "pdf") return pdfPageFromHref(item) !== null
  return manifest.format === "epub" && (item.resourceId.length > 0 || item.href.length > 0)
}

function normalizeHref(value: string): string {
  return value.replace(/^\.\//, "").split("#")[0] ?? value
}

export function epubTocHasTarget(manifest: EpubReaderManifest, entries: FlatTocEntry[]): boolean {
  const ids = new Set(manifest.formatData.spine.map(section => section.resourceId))
  const paths = new Set(manifest.formatData.spine.map(section => normalizeHref(section.href)))
  return entries.some(({ item }) => item.resourceId ? ids.has(item.resourceId) : paths.has(normalizeHref(item.href)))
}

function epubResourceMatches(
  item: ReaderTocItem,
  resourceId: string,
  href: string,
): boolean {
  if (item.resourceId.length > 0 && resourceId.length > 0) {
    return item.resourceId === resourceId
  }
  if (item.href.length === 0 || href.length === 0) {
    return false
  }
  return normalizeHref(item.href) === normalizeHref(href)
}

export function findEpubTocEntryInRange(
  entries: FlatTocEntry[],
  location: EpubCfiLocatorPayload,
  doc: Document,
  range: Range,
): string | null {
  type Anchor = { id: string; element: Element }
  let firstComplete: Anchor | null = null
  let firstVisible: Anchor | null = null
  let closestBefore: Anchor | null = null
  const precedes = (left: Element, right: Element) =>
    (left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

  for (const entry of entries) {
    if (!entry.item.fragment || !epubResourceMatches(entry.item, location.resourceId, location.href)) continue
    const element = chapterFragment(doc, entry.item.fragment)
    if (element === null || !doc.body.contains(element)) continue
    const point = range.comparePoint(element, 0)
    const anchor = { id: entry.id, element }
    if (point < 0) {
      if (closestBefore === null || precedes(closestBefore.element, element)) closestBefore = anchor
    } else if (point === 0) {
      if (firstVisible === null || precedes(element, firstVisible.element)) firstVisible = anchor
      if (range.comparePoint(element, element.childNodes.length) === 0 &&
        (firstComplete === null || precedes(element, firstComplete.element))) {
        firstComplete = anchor
      }
    }
  }

  return (firstComplete ?? firstVisible ?? closestBefore)?.id ?? null
}

export function findCurrentTocEntry(
  manifest: Pick<ReaderManifest, "format"> | null,
  entries: FlatTocEntry[],
  location: ReaderLocation | null,
  requireKnownEpubEntry = false,
): FlatTocEntry | null {
  if (manifest === null || location === null || entries.length === 0) {
    return null
  }

  if (manifest.format === "pdf") {
    if (location.locatorType !== "pdf-page") {
      return null
    }
    const page = location.locatorPayload.page
    let exact: FlatTocEntry | null = null
    let nearest: FlatTocEntry | null = null
    let nearestPage = 0
    for (const entry of entries) {
      const entryPage = pdfPageFromHref(entry.item)
      if (entryPage === null) {
        continue
      }
      if (entryPage === page) {
        exact = entry
      }
      if (entryPage <= page && entryPage >= nearestPage) {
        nearest = entry
        nearestPage = entryPage
      }
    }
    return exact ?? nearest
  }

  if (manifest.format === "epub") {
    if (
      location.locatorType !== "epub-cfi" &&
      location.locatorType !== "epub-anchor"
    ) {
      return null
    }
    const payload = location.locatorPayload
    const matches = entries.filter((entry) =>
      epubResourceMatches(entry.item, payload.resourceId, payload.href),
    )
    const anchorId = location.locatorType === "epub-anchor" ? location.locatorPayload.anchorId : null
    const exact = anchorId ? matches.find((entry) => entry.item.fragment === anchorId) : undefined
    if (exact !== undefined) return exact
    if (requireKnownEpubEntry && matches.length > 1) {
      return matches.find((entry) => entry.item.fragment.length === 0) ?? null
    }
    return matches.at(-1) ?? null
  }

  return null
}

export function locationForTocEntry(
  manifest: ReaderManifest,
  item: ReaderTocItem,
  current: ReaderLocation | null,
): ReaderLocation | null {
  if (manifest.format === "pdf") {
    const page = pdfPageFromHref(item)
    if (page === null) {
      return null
    }
    const total = manifest.formatData.pageCount
    const view =
      current !== null && current.locatorType === "pdf-page"
        ? current.locatorPayload.view
        : null
    return {
      locatorType: "pdf-page",
      progressPercent: progressPercentForPage(page, total),
      locatorPayload: {
        locatorVersion: 1,
        page,
        pageOffset: 0,
        relativeViewport: null,
        view,
      },
    }
  }

  if (manifest.format === "epub") {
    if (!tocItemHasTarget(manifest, item)) return null
    const spine = manifest.formatData.spine
    const spineIndex = spine.findIndex((entry) =>
      epubResourceMatches(item, entry.resourceId, entry.href),
    )
    const index = spineIndex >= 0 ? spineIndex : 0
    const progressPercent =
      spine.length > 0 ? Math.min(100, (index / spine.length) * 100) : 0
    return {
      locatorType: "epub-anchor",
      progressPercent,
      locatorPayload: {
        locatorVersion: 1,
        spineIndex: index,
        resourceId:
          item.resourceId.length > 0
            ? item.resourceId
            : spine[index]?.resourceId ?? "",
        href: item.href.length > 0 ? item.href : spine[index]?.href ?? "",
        anchorId: item.fragment.length > 0 ? item.fragment : null,
        chapterProgress: 0,
        textQuote: null,
      },
    }
  }

  return null
}
