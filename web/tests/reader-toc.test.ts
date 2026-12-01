import { afterEach, describe, expect, it, vi } from "vitest"

import type { PdfOutlineEntry } from "../src/features/reader/pdf/outline"
import { INITIAL_READER_SHELL_STATE, readerShellReducer } from "../src/features/reader/session/reader-session"
import {
  findCurrentPdfOutlineId,
  findCurrentTocEntry,
  findEpubTocEntryInRange,
  flattenPdfOutline,
  flattenToc,
  tocAncestorIds,
  tocItemHasTarget,
} from "../src/features/reader/shell/toc"
import type { ReaderLocation, ReaderTocItem } from "../src/features/reader/types"

afterEach(() => vi.unstubAllGlobals())

describe("reader navigation placement", () => {
  it("keeps the pinned navigation through settings, search, and their close actions", () => {
    const opened = readerShellReducer(INITIAL_READER_SHELL_STATE, { type: "open-panel", panel: "toc", sidebars: true })
    const pinned = readerShellReducer(opened, { type: "pin-toc", pinned: true })
    const settings = readerShellReducer(pinned, { type: "open-panel", panel: "settings", sidebars: true })
    expect(settings).toMatchObject({ toc: "pinned", panel: "settings" })
    const search = readerShellReducer(settings, { type: "open-panel", panel: "search", sidebars: true })
    expect(search).toMatchObject({ toc: "pinned", panel: "search" })
    const closedSearch = readerShellReducer(search, { type: "close-panel", panel: "search", sidebars: true })
    expect(closedSearch).toMatchObject({ toc: "pinned", panel: null })
  })

  it("allows unpinning and retains the desktop pin without opening a second drawer", () => {
    const opened = readerShellReducer(INITIAL_READER_SHELL_STATE, { type: "open-panel", panel: "toc", sidebars: true })
    const pinned = readerShellReducer(opened, { type: "pin-toc", pinned: true })
    expect(readerShellReducer(pinned, { type: "pin-toc", pinned: false }).toc).toBe("open")
    const settings = readerShellReducer(pinned, { type: "open-panel", panel: "settings", sidebars: false })
    expect(settings).toMatchObject({ toc: "pinned-sidebar", panel: "settings" })
    const closedSettings = readerShellReducer(settings, { type: "close-panel", panel: "settings", sidebars: false })
    expect(closedSettings).toMatchObject({ toc: "pinned-sidebar", panel: null })
    const toc = readerShellReducer(settings, { type: "open-panel", panel: "toc", sidebars: false })
    expect(toc).toMatchObject({ toc: "pinned", panel: null })
  })
})

describe("reader TOC branches", () => {
  it("selects the closest earlier PDF destination regardless of outline order", () => {
    const leaf: PdfOutlineEntry = { title: "Section", page: 20, url: null, level: 2, children: [] }
    const entries = flattenPdfOutline([
      {
        title: "Part", page: 1, url: null, level: 0, children: [
          { title: "Group", page: null, url: null, level: 1, children: [leaf] },
        ],
      },
      { title: "Cross-reference", page: 3, url: null, level: 0, children: [] },
    ])
    const current = findCurrentPdfOutlineId(entries, 22)
    expect(current).toBe("0.0.0")
    expect(tocAncestorIds(current)).toEqual(["0", "0.0"])
    expect(findCurrentPdfOutlineId(entries, 3)).toBe("1")
  })

  it("uses a reported EPUB anchor and falls back to a known chapter", () => {
    const manifest = { format: "epub" } as const
    const chapter: ReaderTocItem = {
      title: "Chapter", href: "ch.xhtml", resourceId: "ch", fragment: "", level: 2,
      children: [
        { title: "First", href: "ch.xhtml", resourceId: "ch", fragment: "first", level: 3, children: [] },
        { title: "Second", href: "ch.xhtml", resourceId: "ch", fragment: "second", level: 3, children: [] },
      ],
    }
    const group: ReaderTocItem = { title: "Group", href: "", resourceId: "", fragment: "", level: 1, children: [chapter] }
    const entries = flattenToc([group])
    const locatorPayload = {
      locatorVersion: 1, spineIndex: 0, resourceId: "ch", href: "ch.xhtml",
      anchorId: "first", chapterProgress: 0, textQuote: null,
    }
    const current: ReaderLocation = { locatorType: "epub-anchor", locatorPayload, progressPercent: 0 }
    expect(tocItemHasTarget(manifest, group)).toBe(false)
    expect(tocItemHasTarget(manifest, chapter)).toBe(true)
    expect(findCurrentTocEntry(manifest, entries, current, true)?.id).toBe("0.0.0")
    const resourceOnly: ReaderLocation = { ...current, locatorPayload: { ...locatorPayload, anchorId: null } }
    expect(findCurrentTocEntry(manifest, entries, resourceOnly, true)?.id).toBe("0.0")
    expect(findCurrentTocEntry(manifest, flattenToc(chapter.children), resourceOnly, true)).toBeNull()
  })

  it("recognizes a complete same-resource anchor in the restored visible range", () => {
    const follows = 4
    vi.stubGlobal("Node", { DOCUMENT_POSITION_FOLLOWING: follows })
    const anchors = [
      { fragment: "previous", resourceId: "ch", start: 52, end: 57 },
      { fragment: "same-file-later", resourceId: "ch", start: 93, end: 94 },
      { fragment: "cut-off", resourceId: "ch", start: 80, end: 104 },
      { fragment: "target", resourceId: "ch", start: 90, end: 92 },
      { fragment: "other-file", resourceId: "other", start: 77, end: 78 },
    ]
    const elements = new Map(anchors.map(({ fragment, start, end }) => [fragment, {
      start,
      end,
      childNodes: { length: 1 },
      compareDocumentPosition: (other: { start: number }) => start < other.start ? follows : 0,
    }]))
    const doc = {
      body: { contains: () => true },
      getElementById: (fragment: string) => elements.get(fragment) ?? null,
    } as unknown as Document
    const range = (start: number, end: number) => ({
      comparePoint(element: { start: number; end: number }, offset: number) {
        const point = offset === 0 ? element.start : element.end
        return point < start ? -1 : point > end ? 1 : 0
      },
    }) as unknown as Range
    const entries = flattenToc(anchors.map(({ fragment, resourceId }) => ({
      title: fragment, href: `${resourceId}.xhtml`, resourceId, fragment, level: 1, children: [],
    })))
    const position = {
      locatorVersion: 1, spineIndex: 1, href: "ch.xhtml", resourceId: "ch", cfi: "fixture",
      chapterProgress: 0, textQuote: null,
    }
    expect(findEpubTocEntryInRange(entries, position, doc, range(76, 98))).toBe("3")
    expect(findEpubTocEntryInRange(entries, position, doc, range(95, 98))).toBe("1")
    expect(findEpubTocEntryInRange(entries, position, doc, range(1, 6))).toBeNull()
  })
})
