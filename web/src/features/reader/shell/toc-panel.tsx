import type { OfflineBook } from "@/features/offline/pack-store"
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react"
import { ListTree } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { describeApiError } from "@/features/library/errors"
import type { View } from "@/vendor/foliate-js/view.js"

import { ManifestEpubBook } from "../epub/book"
import type { PdfChapterTarget, PdfOutlineEntry, PdfReaderEngine } from "../pdf"
import { ReadingNoteDialog } from "../reading-note-dialog"
import { chapterNodeKey, type ChapterRecord, type ChapterFavoriteTarget } from "../reading-entries"
import type { ReaderBookmark, ReaderLocation, ReaderManifest, ReaderTocItem } from "../types"
import { ReaderBookmarksPanel } from "./bookmarks-panel"
import { PdfPageThumbnails } from "./pdf-page-thumbnails"
import { isNotFoundError } from "./reader-api"
import {
  epubTocHasTarget,
  findCurrentPdfOutlineId,
  findCurrentTocEntry,
  findEpubTocEntryInRange,
  flattenPdfOutline,
  flattenToc,
  locationForTocEntry,
  tocItemHasTarget,
  type FlatTocEntry,
} from "./toc"
import { ReaderTocTree } from "./toc-tree"
import type { useChapterFavorites } from "./use-chapter-favorites"

function safePdfOutlineUrl(value: string): string | null {
  try {
    const url = new URL(value, window.location.href)
    if (
      url.protocol === "http:" ||
      url.protocol === "https:" ||
      url.protocol === "mailto:"
    ) {
      return url.href
    }
  } catch {
    return null
  }
  return null
}

interface ReaderTocPanelProps {
  bookId: string
  offlineBook?: OfflineBook
  tocOnly?: boolean
  manifest: ReaderManifest | null
  open: boolean
  manifestPending: boolean
  manifestError: unknown
  location: ReaderLocation | null
  tocLocation: ReaderLocation | null
  epubHostRef: RefObject<HTMLDivElement | null>
  engineReady: boolean
  onRetryManifest: () => void
  onSelectTocItem: (item: ReaderTocItem) => void
  pdfOutline: PdfOutlineEntry[] | null
  pdfOutlinePending: boolean
  pdfOutlineError: string | null
  onSelectPdfOutlineTarget: (target: PdfChapterTarget) => void
  pdfEngine?: PdfReaderEngine | null
  onSelectPdfPage?: (page: number) => void
  fallbackRange?: ReactNode
  chapterFavorites?: ReturnType<typeof useChapterFavorites>
  bookmarks: ReaderBookmark[] | null
  bookmarksPending: boolean
  bookmarksError: unknown
  bookmarksNextPage: boolean
  bookmarksFetchingNext: boolean
  onRetryBookmarks: () => void
  onLoadMoreBookmarks: () => void
  onJumpToBookmark: (location: ReaderLocation) => void
  annotations?: ReactNode
}

export function ReaderTocPanel({
  bookId,
  offlineBook,
  tocOnly,
  manifest,
  open,
  manifestPending,
  manifestError,
  location,
  tocLocation,
  epubHostRef,
  engineReady,
  onRetryManifest,
  onSelectTocItem,
  pdfOutline,
  pdfOutlinePending,
  pdfOutlineError,
  onSelectPdfOutlineTarget,
  pdfEngine,
  onSelectPdfPage,
  fallbackRange,
  chapterFavorites,
  bookmarks,
  bookmarksPending,
  bookmarksError,
  bookmarksNextPage,
  bookmarksFetchingNext,
  onRetryBookmarks,
  onLoadMoreBookmarks,
  onJumpToBookmark,
  annotations,
}: ReaderTocPanelProps) {
  const [chapterNote, setChapterNote] = useState<{ record: ChapterRecord; original?: ChapterRecord; version: string } | null>(null)
  const favoriteFor = (target: ChapterFavoriteTarget, titles: string[]) => {
    if (!chapterFavorites || !manifest) return null
    const original = chapterFavorites.entries.get(chapterNodeKey(target))
    const record = { id: original?.id ?? 0, saved: !!original?.saved, note: original?.note ?? "", title: titles.join(" / "), target }
    const version = manifest.fileVersion
    return { saved: record.saved, hasNote: !!record.note, disabled: !chapterFavorites.ready || chapterFavorites.mutation.isPending,
      editNote: () => setChapterNote({ record, original, version }),
      toggle: () => chapterFavorites.mutation.mutate({ record: { ...record, saved: !record.saved }, original, version }),
    }
  }
  const [tab, setTab] = useState("toc")
  const [previousOpen, setPreviousOpen] = useState(open)
  const [expanded, setExpanded] = useState(() => new Map<string, boolean>())
  const [visibleToc, setVisibleToc] = useState<{
    location: ReaderLocation
    entries: FlatTocEntry[]
    id: string | null
  } | null>(null)
  if (previousOpen !== open) {
    setPreviousOpen(open)
    if (open) setExpanded(new Map())
  }
  const setBranchExpanded = (key: string, next: boolean) => {
    setExpanded((previous) => new Map(previous).set(key, next))
  }

  const entries = useMemo(
    () => flattenToc(manifest?.toc ?? []),
    [manifest],
  )
  const currentEntry = useMemo(
    () => findCurrentTocEntry(manifest, entries, tocLocation, true),
    [manifest, entries, tocLocation],
  )
  useEffect(() => {
    if (!open || tab !== "toc" || !engineReady || manifest?.format !== "epub" ||
      tocLocation !== location || location?.locatorType !== "epub-cfi") return

    const view = epubHostRef.current?.querySelector<View>("foliate-view")
    if (!(view?.book instanceof ManifestEpubBook) || !view.book.matchesManifest(manifest)) return
    const position = location.locatorPayload
    if (manifest.formatData.spine[position.spineIndex]?.resourceId !== position.resourceId) return

    let frame: number | null = null
    const refresh = () => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        const last = view.lastLocation
        const range = last?.range
        const doc = view.isConnected && last?.cfi === position.cfi
          ? view.renderer.getContents().find((content) => content.index === position.spineIndex)?.doc
          : undefined
        const id = range && doc &&
          doc.body.contains(range.startContainer) && doc.body.contains(range.endContainer)
          ? findEpubTocEntryInRange(entries, position, doc, range)
          : null
        setVisibleToc((previous) => previous?.id === id && previous.location === location && previous.entries === entries
          ? previous
          : { location, entries, id })
      })
    }
    view.addEventListener("load", refresh)
    view.addEventListener("relocate", refresh)
    refresh()
    return () => {
      view.removeEventListener("load", refresh)
      view.removeEventListener("relocate", refresh)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [engineReady, entries, epubHostRef, location, manifest, open, tab, tocLocation])
  const visibleTocId = engineReady && location === tocLocation &&
    visibleToc?.location === location && visibleToc.entries === entries
    ? visibleToc.id
    : null
  const isPdf = manifest?.format === "pdf"
  const pdfPageCount =
    isPdf && pdfEngine !== null && pdfEngine !== undefined
      ? pdfEngine.getPageCount()
      : manifest?.format === "pdf"
        ? manifest.formatData.pageCount
        : 0
  const showPages = isPdf && pdfEngine !== null && pdfEngine !== undefined && pdfPageCount > 0 && onSelectPdfPage !== undefined
  const pdfEntries = useMemo(
    () => flattenPdfOutline(pdfOutline ?? []),
    [pdfOutline],
  )
  const currentPage =
    location !== null && location.locatorType === "pdf-page"
      ? location.locatorPayload.page
      : null
  const currentPdfOutlineId = useMemo(
    () => findCurrentPdfOutlineId(pdfEntries, currentPage),
    [currentPage, pdfEntries],
  )

  const tocError = manifestError !== null
  const tocUnavailable = tocError && manifest === null
  const hasTocTarget = useMemo(() => {
    if (manifest?.format === "epub") return epubTocHasTarget(manifest, entries)
    if (isPdf && manifest) return entries.some(({ item }) => tocItemHasTarget(manifest, item)) ||
      pdfEntries.some(({ entry }) => entry.page !== null && entry.page >= 1 && entry.page <= pdfPageCount)
    return false
  }, [entries, isPdf, manifest, pdfEntries, pdfPageCount])
  const tocErrorMessage = isNotFoundError(manifestError)
    ? "阅读清单接口尚未接入（后端未实现），当前无法加载目录。"
    : describeApiError(manifestError, { fallback: "无法加载目录。" })

  return (
    <Tabs
      value={tab}
      onValueChange={setTab}
      className="iread-reader-panel__tabs"
    >
      {chapterNote && chapterFavorites && <ReadingNoteDialog note={chapterNote.record.note} excerpt={chapterNote.record.title}
        onClose={() => setChapterNote(null)} onSave={note => chapterFavorites.mutation.mutateAsync({
          ...chapterNote, record: { ...chapterNote.record, note: note.trim() },
        })} />}
      <TabsList className="iread-reader-panel__tabs-list">
        <TabsTrigger
          value="toc"
          data-reader-panel-focus={tab === "toc" ? "" : undefined}
        >
          目录
        </TabsTrigger>
        {showPages ? <TabsTrigger value="pages" data-reader-panel-focus={tab === "pages" ? "" : undefined}>页面</TabsTrigger> : null}
        {!tocOnly ? <TabsTrigger
          value="bookmarks"
          data-reader-panel-focus={tab === "bookmarks" ? "" : undefined}
        >
          书签
        </TabsTrigger> : null}
        {annotations ? <TabsTrigger value="annotations" data-reader-panel-focus={tab === "annotations" ? "" : undefined}>标注</TabsTrigger> : null}
      </TabsList>

      <TabsContent value="toc" className="iread-reader-panel__tab-content">
        <ScrollArea className="iread-reader-panel__scroll">
          <details className="iread-reader-help">
            <summary>键盘和触控操作</summary>
            <p>轻点正文中央显示工具栏。使用左右方向键翻页，S 开关目录，Esc 关闭浮层。</p>
            {isPdf || manifest?.format === "epub"
              ? <p>按 / 搜索正文。{!tocOnly && "选中文字可添加高亮和笔记。"}</p>
              : !tocOnly && <p>在顶部工具栏按页码添加笔记，双页模式可分别选择左右页。</p>}
          </details>
          {manifestPending ? (
            <p className="iread-reader-panel__status" role="status">
              正在加载目录…
            </p>
          ) : tocUnavailable ? (
            <Alert variant="destructive" className="iread-reader-panel__alert">
              <AlertTitle>无法加载目录</AlertTitle>
              <AlertDescription>
                <p>{tocErrorMessage}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onRetryManifest}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          ) : entries.length === 0 && !isPdf ? (
            <div className="iread-reader-panel__empty">
              <ListTree aria-hidden="true" />
              <p>
                {manifest === null
                  ? "阅读清单尚未就绪。"
                  : "这本书的清单没有提供目录。"}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {chapterFavorites && (chapterFavorites.query.isError || chapterFavorites.mutation.isError) ? (
                <Alert variant="destructive">
                  <AlertTitle>无法更新章节收藏</AlertTitle>
                  <AlertDescription>
                    {describeApiError(chapterFavorites.mutation.error ?? chapterFavorites.query.error)}
                    <Button size="sm" variant="outline" onClick={() => {
                      if (chapterFavorites.mutation.isError && chapterFavorites.mutation.variables) {
                        chapterFavorites.mutation.mutate(chapterFavorites.mutation.variables)
                      } else {
                        void chapterFavorites.query.refetch()
                      }
                    }}>重试</Button>
                  </AlertDescription>
                </Alert>
              ) : null}
              {manifest !== null && entries.length > 0 ? (
                <ReaderTocTree
                  items={manifest.toc}
                  currentId={currentPdfOutlineId === null ? visibleTocId ?? currentEntry?.id ?? null : null}
                  open={open && tab === "toc"}
                  source="manifest"
                  expanded={expanded}
                  onExpandedChange={setBranchExpanded}
                  destinationFor={(item) => tocItemHasTarget(manifest, item)
                    ? { kind: "jump", onSelect: () => onSelectTocItem(item) }
                    : null}
                  favoriteFor={(item, path, titles) => {
                    if (manifest.format !== "epub" || !manifest.formatData.spine.some(section => section.resourceId === item.resourceId) ||
                      !locationForTocEntry(manifest, item, null)) return null
                    return favoriteFor({ source: "epub-toc", path }, titles)
                  }}
                />
              ) : null}

              {isPdf ? (
                <section
                  className="flex flex-col gap-2"
                  data-reader-pdf-outline
                >
                  <h3 className="m-0 text-sm font-semibold">PDF 内置目录</h3>
                  {pdfOutlinePending ? (
                    <p className="iread-reader-panel__status" role="status">
                      正在读取 PDF 内置目录…
                    </p>
                  ) : pdfOutlineError !== null ? (
                    <p
                      className="iread-reader-panel__status"
                      role="alert"
                    >
                      {pdfOutlineError}
                    </p>
                  ) : pdfOutline === null || pdfOutline.length === 0 ? (
                    <div className="iread-reader-panel__empty">
                      <ListTree aria-hidden="true" />
                      <p>这份 PDF 没有内置目录。</p>
                    </div>
                  ) : (
                    <ReaderTocTree
                      items={pdfOutline}
                      currentId={currentPdfOutlineId}
                      open={open && tab === "toc"}
                      source="pdf"
                      expanded={expanded}
                      onExpandedChange={setBranchExpanded}
                      destinationFor={(entry) => {
                        const page = entry.page
                        if (page !== null) {
                          return { kind: "jump", pdfPage: page, onSelect: () => onSelectPdfOutlineTarget(entry.destination ?? { page }) }
                        }
                        const externalUrl = entry.url === null ? null : safePdfOutlineUrl(entry.url)
                        return externalUrl === null ? null : { kind: "external", href: externalUrl }
                      }}
                      favoriteFor={(entry, path, titles) => entry.destination
                        ? favoriteFor({ source: "pdf-outline", path, titles, locator: entry.destination }, titles) : null}
                    />
                  )}
                </section>
              ) : null}
            </div>
          )}
          {open && tab === "toc" && !manifestPending && !tocUnavailable && !pdfOutlinePending && !hasTocTarget ? fallbackRange : null}
        </ScrollArea>
      </TabsContent>

      {showPages ? (
        <TabsContent value="pages" className="iread-reader-panel__tab-content">
          <PdfPageThumbnails
            engine={pdfEngine}
            pageCount={pdfPageCount}
            currentPage={currentPage}
            open={open && tab === "pages"}
            onSelectPage={onSelectPdfPage}
          />
        </TabsContent>
      ) : null}

      {!tocOnly ? <TabsContent value="bookmarks" className="iread-reader-panel__tab-content">
        <ScrollArea className="iread-reader-panel__scroll">
          {manifest === null ? (
            <p className="iread-reader-panel__status" role="status">
              阅读清单就绪后才能读取书签。
            </p>
          ) : (
            <ReaderBookmarksPanel offlineBook={offlineBook}
              bookId={bookId}
              manifest={manifest}
              location={location}
              bookmarks={bookmarks}
              pending={bookmarksPending}
              error={bookmarksError}
              hasNextPage={bookmarksNextPage}
              fetchingNextPage={bookmarksFetchingNext}
              onRetry={onRetryBookmarks}
              onLoadMore={onLoadMoreBookmarks}
              onJump={onJumpToBookmark}
            />
          )}
        </ScrollArea>
      </TabsContent> : null}
      {annotations ? (
        <TabsContent value="annotations" className="iread-reader-panel__tab-content">
          <ScrollArea className="iread-reader-panel__scroll">{annotations}</ScrollArea>
        </TabsContent>
      ) : null}
    </Tabs>
  )
}
