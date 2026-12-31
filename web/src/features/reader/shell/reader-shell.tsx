import { use, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ReaderDiagnostics } from "./reader-diagnostics"
import { EndOfBook } from "./end-of-book"
import { useReturnNavigation } from "@/app/use-return-navigation"
import { useAppearance } from "@/features/appearance/context"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { fetchBookDetail } from "@/features/library/api"
import type { DocumentSession } from "@/features/library/document-position"
import { describeApiError } from "@/features/library/errors"
import type { BookDetail } from "@/features/library/types"
import { useMobileReader, useMobileTools } from "./use-mobile-tools"
import { useReaderFullscreen } from "./use-reader-fullscreen"
import { getChapterNavigation } from "./reader-progress-model"
import { useMiniStatus } from "./use-mini-status"
import { useReaderEstimate } from "./use-reader-estimate"
import { ReaderFullscreenGuide } from "./reader-fullscreen-guide"

import {
  EpubReaderError,
  type EpubReaderSettings,
} from "../epub/types"
import { computeLayout, defaultSettings } from "../epub/settings"
import { isComicReaderError, type ComicReaderSettings } from "../comic/types"
import type {
  PdfChapterTarget,
  PdfLayoutMode,
  PdfOutlineEntry,
  PdfViewSettings,
} from "../pdf"
import { DEFAULT_PDF_VIEW } from "../pdf/model"
import {
  isReaderFormat,
  locatorPage,
  pageForProgressPercent,
  sameReaderLocation,
  type PdfReaderManifest,
  type PdfViewState,
  type ReaderLocation,
  type ReaderTocItem,
} from "../types"
import { flattenToc, locationForTocEntry, pdfSectionTitles, tocNodeAt } from "./toc"
import {
  localReaderSnapshotStore,
  snapshotFromLocation,
} from "../session/local-snapshot"
import type { ProgressConflictResolutionChoice } from "../session/progress-outbox"
import {
  readRememberedFileVersion,
  rememberFileVersion,
} from "../session/file-version"
import {
  createReaderCacheRuntime,
  type ReaderCacheRuntime,
} from "../session/reader-cache-runtime"
import type { ReaderExitPhase, ReaderPanelId } from "../session/reader-session"
import {
  readerEngineFactory,
  isComicReaderEngine,
  isEpubReaderEngine,
  isPdfReaderEngine,
  type ReaderEngine,
} from "./engine"
import {
  comicSettingsKey,
  comicSettingsPatch,
} from "./comic-settings"
import {
  epubLocationSection,
  epubSettingsPatch,
  readerSurfaceColors,
  type ReaderSurfaceColors,
} from "./epub-settings"
import { chapterFavoritesKey, getChapterFavorite } from "../reading-entries"
import { ReadingNoteDialog } from "../reading-note-dialog"
import type { AnnotationField, ReaderAnnotation, ReaderSelection } from "../reading-tools"
import { ReaderAnnotationsPanel } from "./annotations-panel"
import { visiblePages as comicVisiblePages } from "../comic/pagination"
import { ReaderSelectionTools } from "./selection-tools"
import { useReaderSelection } from "./use-reader-selection"
import { useReaderAnnotations } from "./use-reader-annotations"
import { useReaderRestart } from "./use-reader-restart"
import { useChapterFavorites } from "./use-chapter-favorites"
import { ReaderPanelFrame } from "./reader-panel"
import { ReaderFormatRange } from "./reader-format-range"
import { useReaderPanels, type PanelNavigation } from "./use-reader-panels"
import { ReaderEpubSearchPanel } from "./epub-search-panel"
import { ReaderPdfSearchPanel } from "./pdf-search-panel"
import {
  legacyPdfViewPatch,
  pdfDraftFields,
  pdfExplicitPatchFromRecord,
  pdfSettingsPatchForApply,
  pdfSettingsPatchKey,
  resolveInitialPdfView,
  resolveProfilePdfView,
  resolveResetPdfView,
} from "./pdf-settings"
import { ReaderSurface, type ReaderChapterFailure } from "./reader-surface"
import {
  initialLocationForManifest,
  isInteractiveTarget,
  isTextInputTarget,
  isToolbarButtonTarget,
  pageLocationForManifest,
  readerPageCount,
  readerScrollKeyDirection,
  readerScrollKeyIsScreen,
} from "./reader-shell-model"
import {
  readerArrowScrollStep,
  readerScreenScrollStep,
} from "./reader-scroll"
import { ReaderTocPanel } from "./toc-panel"
import { ReaderSettingsPanel } from "./settings-panel"
import {
  ReaderBottomToolbar,
  ReaderTopToolbar,
} from "./reader-toolbar"
import { useReaderGestures } from "./use-reader-gestures"
import { ReaderScrollbar } from "./reader-scrollbar"
import type { ReaderDocumentScrollMode } from "./reader-document-scroll"
import { useReaderDocumentScroll } from "./use-reader-document-scroll"
import { useReaderViewport } from "./use-reader-viewport"
import {
  fetchBookReaderOverrides,
  fetchReaderBookmarkPage,
  fetchReaderManifest,
} from "./reader-api"
import { useReaderProgress } from "./use-reader-progress"
import { useReadingCoverage } from "./use-reading-coverage"
import { useReadingSession } from "./use-reading-session"
import { useReadingClose } from "./use-reading-close"
import { useReaderSettingsDraft } from "./use-reader-settings-draft"
import { useReaderProfile } from "../settings/reader-profile"
import { readerQueryKeys } from "./query-keys"
import { authorizedBookFetch } from "@/features/offline/access"
import { readTools } from "@/features/offline/pack-store"
import { offlineBookFetch } from "@/features/offline/pack"
import type { OfflineBook } from "@/features/offline/pack-store"
import { DOWNLOADED_BOOKS_PATH } from "@/features/offline/routes"
import { isRecord } from "@/lib/api"
import { customReaderFontId, useReaderFont, useReflowFontValues } from "../reader-fonts"
import { readSettingValue } from "./settings-model"

interface ReaderShellProps {
  searchTarget?: URLSearchParams
  bookId: string
  preview?: boolean
  documentPreview?: { session: DocumentSession; book: BookDetail; manifest: PdfReaderManifest; refresh: () => void }
  offlineBook?: OfflineBook
  offlineRequested?: boolean
  annotationId?: number | null
  chapterId?: number | null
  restartId?: string
  onRestartAccepted?: () => void
}

const PDF_LAYOUT_ORDER: PdfLayoutMode[] = [
  "single",
  "continuous",
  "horizontal",
  "double",
  "book",
]

const PDF_MIN_SCALE = 0.25
const PDF_MAX_SCALE = 4

function hasActivity(book: BookDetail | OfflineBook["book"] | undefined): book is BookDetail {
  return !!book && "progress" in book
}

function progressPositionLabel(location: ReaderLocation | null): string {
  if (location === null) {
    return "位置未知"
  }
  const page = locatorPage(location)
  const percent = `${Math.round(location.progressPercent)}%`
  return page === null ? `书内位置 ${percent}` : `第 ${page} 页 · ${percent}`
}

function scheduleDeepLink(callback: () => void): () => void {
  let current = true
  queueMicrotask(() => {
    if (current) callback()
  })
  return () => { current = false }
}

export function ReaderShell({ searchTarget, bookId, preview = false, documentPreview, offlineBook, offlineRequested, annotationId, chapterId, restartId, onRestartAccepted }: ReaderShellProps) {
  const offline = offlineBook !== undefined
  const readOnlyTools = preview || offline
  const { goBack, label } = useReturnNavigation(
    preview ? `/books/${encodeURIComponent(bookId)}` : offlineRequested ? DOWNLOADED_BOOKS_PATH : undefined,
    { fallbackSourceOnly: offline },
  )
  const exitLabel = preview ? "返回书籍详情" : label
  const [acceptedRestart, setAcceptedRestart] = useState<string | null>(null)
  const restartPending = restartId !== undefined && acceptedRestart !== restartId
  const openingFromStart = useRef(restartPending || preview)
  const isMobile = useMobileReader()
  const readerProfile = useReaderProfile()
  const appearance = useAppearance()
  const stageRef = useRef<HTMLDivElement | null>(null)
  const documentScrollSpacerRef = useRef<HTMLDivElement | null>(null)
  const {
    shell, dispatch, sidebars, tocOpen, searchOpen, modalOpen, dockedToc, pinned,
    tocTriggerRef, settingsTriggerRef, searchTriggerRef, tocCloseFocusRef, searchCloseFocusRef,
    openPanel, closePanel, togglePin, startNavigation, isCurrentNavigation, finishNavigation,
  } = useReaderPanels(stageRef)
  const [bottomTocTrigger, setBottomTocTrigger] = useState<HTMLButtonElement | null>(null)
  const [jumpOrigin, setJumpOrigin] = useState<{ engine: ReaderEngine; location: ReaderLocation } | null>(null)
  const [sessionLocation, setSessionLocation] = useState<ReaderLocation | null>(
    null,
  )
  const [showEnd, setShowEnd] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [exitPhase, setExitPhase] = useState<ReaderExitPhase>("idle")
  const [exitMessage, setExitMessage] = useState<string | null>(null)
  const [guide, setGuide] = useState<string | null>(null)
  const { installed, fullscreen, canFullscreen, fullscreenHelp, toggleFullscreen } = useReaderFullscreen(isMobile, isMobile ? setGuide : setNotice)
  const [engineReady, setEngineReady] = useState(false)
  const [pdfOpenFailed, setPdfOpenFailed] = useState(false)
  const [settingsBootstrapKey, setSettingsBootstrapKey] = useState<string | null>(null)
  const [pdfDocumentInfo, setPdfDocumentInfo] = useState<{ engine: ReaderEngine; bookId: string; fileVersion: string; pageCount: number } | null>(null)
  const [engineError, setEngineError] = useState<{
    message: string
    retryable: boolean
  } | null>(null)
  const [engineMountNonce, setEngineMountNonce] = useState(0)
  const [chapterFailure, setChapterFailure] =
    useState<ReaderChapterFailure | null>(null)
  const [chapterRetrying, setChapterRetrying] = useState(false)
  const [initialRestoreDone, setInitialRestoreDone] = useState(false)
  const [surfaceColors, setSurfaceColors] = useState<ReaderSurfaceColors>(
    () => readerSurfaceColors(),
  )
  const [pdfView, setPdfView] = useState<PdfViewSettings | null>(null)
  const [readerZoom, setReaderZoom] = useState(1)
  const [pdfOutline, setPdfOutline] = useState<PdfOutlineEntry[] | null>(null)
  const [pdfOutlineError, setPdfOutlineError] = useState<string | null>(null)
  const [tocJump, setTocJump] = useState<{
    bookId: string
    fileVersion: string
    actual: ReaderLocation
    target: ReaderLocation
  } | null>(null)
  const userNavigatedRef = useRef(false)
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const epubHostRef = useRef<HTMLDivElement | null>(null)
  const pdfHostRef = useRef<HTMLDivElement | null>(null)
  const comicHostRef = useRef<HTMLDivElement | null>(null)
  const exitStartedRef = useRef(false)
  const lastRestoredRef = useRef<string | null>(null)
  const lastViewportRef = useRef("")
  const lastAppliedProfileRef = useRef(readerProfile)
  const readerProfileRef = useRef(readerProfile)
  const pdfMigrationRef = useRef("")
  const legacyProgressViewRef = useRef<PdfViewState | null | undefined>(undefined)
  const viewportAnchorLocationRef = useRef<ReaderLocation | null>(null)
  const initialPdfViewRef = useRef(DEFAULT_PDF_VIEW)
  const settingsDraftValuesRef = useRef<Record<string, unknown>>({})
  const appliedSettingsKeyRef = useRef("")
  const appliedPdfSettingsKeyRef = useRef("")
  const pinchActiveRef = useRef(false)
  const appliedComicSettingsKeyRef = useRef("")
  const epubSettingsRef = useRef<Partial<EpubReaderSettings>>({})
  const comicSettingsRef = useRef<ComicReaderSettings | null>(null)
  const latestLocationRef = useRef<ReaderLocation | null>(null)
  const latestLocationAtRef = useRef(0)
  const rememberLatestLocation = useCallback((next: ReaderLocation) => {
    const previous = latestLocationRef.current
    if (
      previous === null ||
      previous.locatorType !== next.locatorType ||
      JSON.stringify(previous.locatorPayload) !==
        JSON.stringify(next.locatorPayload)
    ) {
      latestLocationAtRef.current = Date.now()
    }
    latestLocationRef.current = next
  }, [])
  const persistableRef = useRef(false)
  const activeEngineRef = useRef<ReaderEngine | null>(null)
  const engineLifecycleRef = useRef(0)
  const activeCacheRef = useRef<ReaderCacheRuntime | null>(null)
  const cacheLifecycleRef = useRef(0)
  const mountBarrierRef = useRef<Promise<void>>(Promise.resolve())

  const bookQuery = useQuery<BookDetail | OfflineBook["book"]>({
    queryKey: documentPreview ? [...readerQueryKeys.book(bookId), "document"] :
      offlineBook ? [...readerQueryKeys.book(bookId), "offline", offlineBook.id] : readerQueryKeys.book(bookId),
    queryFn: ({ signal }) => offlineBook ? Promise.resolve(offlineBook.book) : fetchBookDetail(bookId, signal),
    networkMode: offline ? "always" : undefined,
    enabled: documentPreview === undefined,
    retry: false,
  })
  const manifestQuery = useQuery({
    queryKey: documentPreview ? [...readerQueryKeys.manifest(bookId), "document"] :
      offlineBook ? [...readerQueryKeys.manifest(bookId), "offline", offlineBook.id] : readerQueryKeys.manifest(bookId),
    queryFn: ({ signal }) => offlineBook ? Promise.resolve(offlineBook.manifest) : fetchReaderManifest(bookId, signal),
    networkMode: offline ? "always" : undefined,
    enabled: documentPreview === undefined,
    retry: false,
  })
  const manifest = documentPreview?.manifest ?? (bookQuery.isPending ? null : manifestQuery.data ?? null)
  const manifestPending = manifest === null && manifestQuery.isPending
  const activeFileVersion = manifest?.fileVersion ?? null
  const rememberedFileVersion = useMemo(
    () =>
      readOnlyTools || activeFileVersion === null
        ? null
        : readRememberedFileVersion(bookId),
    [activeFileVersion, bookId, readOnlyTools],
  )
  const previousFileVersion =
    rememberedFileVersion !== null &&
    rememberedFileVersion !== activeFileVersion
      ? rememberedFileVersion
      : null
  const readerSettingsEnabled = documentPreview === undefined && !offline && (
    manifest?.format === "epub" ||
    manifest?.format === "pdf" ||
    manifest?.format === "cbz" ||
    manifest?.format === "cbr")
  const progress = useReaderProgress({
    bookId,
    manifest,
    enabled: manifest !== null && !preview,
    restartPending,
    offline,
    cleared: !!bookQuery.data && "progressCleared" in bookQuery.data && bookQuery.data.progressCleared === true,
    offlineProgress: offlineBook?.progress,
  })
  const {
    pending: progressPending,
    location: progressLocation,
    stale: progressStale,
    error: progressError,
    syncMessage: progressSyncMessage,
    conflict: progressConflict,
    conflictOpen: progressConflictOpen,
    conflictBusy: progressConflictBusy,
    conflictMessage: progressConflictMessage,
    recordLocation: recordProgressLocation,
    markPersistable: markProgressPersistable,
    saveNow: saveProgressNow,
    openConflict: openProgressConflict,
    dismissConflict: dismissProgressConflict,
    resolveConflict: resolveProgressConflict,
  } = progress
  const settingsQuery = useQuery({
    queryKey: readerQueryKeys.bookOverrides(
      bookId,
      activeFileVersion ?? "pending",
      readerProfile,
    ),
    queryFn: ({ signal }) =>
      fetchBookReaderOverrides(bookId, readerProfile, signal),
    retry: false,
    enabled: activeFileVersion !== null && readerSettingsEnabled,
  })
  const settingsDraft = useReaderSettingsDraft(
    bookId,
    offline ? null : activeFileVersion,
    settingsQuery.data,
    readerProfile,
    !readOnlyTools,
    manifest?.format === "epub",
  )
  const settingsDraftValues = settingsDraft.values
  const settingsPending =
    readerSettingsEnabled && settingsQuery.isPending

  const bookmarksQuery = useInfiniteQuery({
    queryKey: [...readerQueryKeys.bookmarks(bookId, activeFileVersion ?? "pending"), ...(offlineBook ? [offlineBook.id] : [])],
    networkMode: "always",
    queryFn: ({ pageParam, signal }) => {
      if (activeFileVersion === null) {
        throw new Error("缺少文件版本")
      }
      if (offlineBook) return readTools(offlineBook).then(state => ({ bookmarks: state.bookmarks, nextCursor: null }))
      return fetchReaderBookmarkPage(
        bookId,
        {
          fileVersion: activeFileVersion,
          cursor: pageParam,
        },
        signal,
      )
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: !preview && activeFileVersion !== null,
    retry: false,
  })

  const oldBookmarksQuery = useQuery({
    queryKey: readerQueryKeys.bookmarks(
      bookId,
      previousFileVersion ?? "none",
    ),
    queryFn: ({ signal }) => {
      if (previousFileVersion === null) {
        throw new Error("缺少旧文件版本")
      }
      return fetchReaderBookmarkPage(
        bookId,
        { fileVersion: previousFileVersion, limit: 200 },
        signal,
      )
    },
    enabled: previousFileVersion !== null,
    retry: false,
  })

  useEffect(() => {
    if (!readOnlyTools && activeFileVersion !== null) {
      rememberFileVersion(bookId, activeFileVersion)
    }
  }, [activeFileVersion, bookId, readOnlyTools])

  useLoginOnAuthError(
    bookQuery.error ??
      manifestQuery.error ??
      progressError ??
      settingsQuery.error ??
      bookmarksQuery.error ??
      oldBookmarksQuery.error,
  )

  const book = documentPreview?.book ?? bookQuery.data
  const format = manifest?.format ?? (isReaderFormat(book?.format) ? book.format : null)
  const documentPosition = documentPreview?.session
  const cacheRuntime = useMemo<ReaderCacheRuntime | null>(
    () =>
      activeFileVersion === null
        ? null
        : createReaderCacheRuntime({
            bookId,
            fileVersion: activeFileVersion,
          }),
    [activeFileVersion, bookId],
  )
  const handlePdfOpenStateChange = useCallback(
    (state: "loading" | "ready" | "error", detail: { pageCount: number }) => {
      setPdfOpenFailed(state === "error")
      if (state !== "ready") {
        setEngineReady(false)
        return
      }
      // PDF 引擎内部重试不经过 React 的错误分支；打开成功后清除可能残留
      // 的底部提示与旧错误，避免成功后仍显示上一次失败的信息。
      setEngineReady(true)
      setNotice(null)
      setEngineError(null)
      // 首次失败时 Shell 记录到的是 0 页；重试成功后必须刷新，否则底部
      // 翻页/跳页仍被判定为不可用。
      setPdfDocumentInfo((previous) => {
        if (
          previous === null ||
          detail.pageCount < 1 ||
          previous.pageCount === detail.pageCount
        ) {
          return previous
        }
        return { ...previous, pageCount: detail.pageCount }
      })
    },
    [],
  )
  const fetchBookResource = useMemo(() => offlineBook ? offlineBookFetch(offlineBook) : authorizedBookFetch, [offlineBook])
  const createEngine = format === null ? null : use(readerEngineFactory(format))
  const engine = useMemo<ReaderEngine | null>(
    () =>
      createEngine === null
        ? null
        : createEngine({
            onBack: goBack,
            cache: cacheRuntime,
            fetchImpl: fetchBookResource,
            onOpenStateChange: handlePdfOpenStateChange,
          }),
    [cacheRuntime, createEngine, fetchBookResource, goBack, handlePdfOpenStateChange],
  )
  const currentDocumentInfo = engineReady && pdfDocumentInfo?.engine === engine ? pdfDocumentInfo : null
  const pageCount = readerPageCount(manifest, currentDocumentInfo)
  const canNavigate = !restartPending && engineReady && (engine?.capabilities.canNavigate ?? false) && (format !== "pdf" || (currentDocumentInfo !== null && pageCount !== null))
  const navigationUnavailableReason =
    !engineReady || canNavigate
      ? null
      : engine?.capabilities.unavailableReason.trim() ||
        (format === "pdf" ? "页数尚未就绪" : "翻页暂不可用")
  // 加载中先使用与引擎一致的默认视图，让 PDF 控件组提前占位；
  // 控件在 engineReady 之前保持 disabled，ready 后结构不跳变。
  const effectivePdfView =
    format === "pdf" ? (pdfView ?? DEFAULT_PDF_VIEW) : pdfView

  const progressLocationRef = useRef(progressLocation)
  useEffect(() => { progressLocationRef.current = progressLocation }, [progressLocation])
  const progressLoading = manifest !== null && progressPending
  const staleProgress = progressStale
  const fallbackLocation =
    manifest === null || staleProgress || progressLoading
      ? null
      : initialLocationForManifest(manifest)
  const location = sessionLocation ?? (restartPending ? fallbackLocation : progressLocation ?? fallbackLocation)
  const readingPositionReady = !preview && !restartPending && engineReady && manifest !== null && !progressLoading &&
    (progressLocation === null || initialRestoreDone)
  useReadingClose(bookId, readingPositionReady, offline)

  const acceptRestart = useCallback((id: string) => {
    openingFromStart.current = false
    setInitialRestoreDone(true)
    setAcceptedRestart(id)
    onRestartAccepted?.()
  }, [onRestartAccepted])
  const restart = useReaderRestart({ bookId, id: restartId, pending: restartPending, engine, manifest,
    ready: engineReady && progress.ready && engineError === null && chapterFailure === null,
    commit: progress.commitRestart, onAccepted: acceptRestart })

  // 阅读会话计时：正文引擎就绪（必要时完成初始恢复）后才开始，
  // 不产生任何 React 状态，不影响现有渲染路径。
  const { markInteraction: markReadingInteraction } = useReadingSession({
    bookId,
    enabled: readingPositionReady,
    engine,
    location,
    preview,
  })

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setSurfaceColors(readerSurfaceColors())
    })
    return () => {
      window.cancelAnimationFrame(frame)
    }
  }, [
    appearance.resolvedMode,
    appearance.value.accent,
    appearance.value.lightPreset,
    appearance.value.darkPreset,
  ])

  const reflow = !preview && manifest?.format === "epub" &&
    manifest.formatData.rendition.layout !== "pre-paginated"
  const customFontsAvailable = reflow && !offline
  const storedFonts = useReflowFontValues(bookId, readerProfile, settingsQuery.data, offlineBook)
  const effective = useMemo(() => {
    const values = settingsDraft.effectiveValues
    if (!isRecord(storedFonts?.reflow)) return values
    return { ...values, reflow: { ...(isRecord(values?.reflow) ? values.reflow : {}), ...storedFonts.reflow } }
  }, [settingsDraft.effectiveValues, storedFonts])
  const slot = (name: string) => reflow ? customReaderFontId(
    settingsDraftValues["reflow." + name] ?? readSettingValue(effective, "reflow", name),
  ) : null
  const bodyFont = useReaderFont(slot("fontFamily"), offlineBook)
  const latinFont = useReaderFont(slot("latinFontFamily"), offlineBook)
  const headingFont = useReaderFont(slot("headingFontFamily"), offlineBook)
  const codeFont = useReaderFont(slot("codeFontFamily"), offlineBook)
  const fontUnavailable = [bodyFont, latinFont, headingFont, codeFont].some(entry => entry.failed)
  const epubSettings = useMemo(
    () => epubSettingsPatch(effective, settingsDraftValues, surfaceColors, bodyFont.font?.url ?? null, {
      latinFontUrl: latinFont.font?.url ?? null,
      headingFontUrl: headingFont.font?.url ?? null,
      codeFontUrl: codeFont.font?.url ?? null,
    }),
    [settingsDraftValues, effective, surfaceColors, bodyFont.font, latinFont.font, headingFont.font, codeFont.font],
  )
  const epubSettingsKey = JSON.stringify(epubSettings)
  const pdfSettings = useMemo(
    () =>
      settingsDraft.reset
        ? { ...resolveResetPdfView(settingsDraft.globalValue) }
        : pdfSettingsPatchForApply(settingsQuery.data, settingsDraftValues),
    [
      settingsDraft.globalValue,
      settingsDraft.reset,
      settingsDraftValues,
      settingsQuery.data,
    ],
  )
  const pdfSettingsKey = pdfSettingsPatchKey(pdfSettings)
  // 离线重开没有设置请求。沿用已保存定位中的显示模式，避免长条漫画退回单页后覆盖页内位置。
  const offlineComicSettings = offline && progressLocation?.locatorType === "comic-page" ? progressLocation.locatorPayload : null
  const comicSettings = useMemo(
    () => comicSettingsPatch(settingsDraft.effectiveValues ?? offlineComicSettings, settingsDraftValues),
    [settingsDraftValues, settingsDraft.effectiveValues, offlineComicSettings],
  )
  const comicSettingsSignature = comicSettingsKey(comicSettings)

  useEffect(() => {
    epubSettingsRef.current = epubSettings
  }, [epubSettings])

  useEffect(() => {
    comicSettingsRef.current = comicSettings
  }, [comicSettings])

  const currentBookmarks =
    bookmarksQuery.data?.pages.flatMap((page) => page.bookmarks) ?? null
  const oldBookmarks = oldBookmarksQuery.data?.bookmarks ?? []
  const bookmarks =
    currentBookmarks === null && oldBookmarks.length === 0
      ? null
      : [...(currentBookmarks ?? []), ...oldBookmarks]
  const title = book?.title || "阅读器"

  // 连续漫画按实际宿主排版。外层舞台还包括手势区、安全区和轨道。
  const mobileComicScroll = isMobile && (format === "cbz" || format === "cbr") &&
    (comicSettings.mode === "continuous" || comicSettings.mode === "webtoon")
  const metrics = useReaderViewport(engineReady && mobileComicScroll ? comicHostRef : stageRef)
  const mini = useMiniStatus()
  // 只在本机开启时预留空间。分页已有的下边距按 8px 分档抵扣，
  // 使用宿主高度而不是会随开关变化的内层排版高度，避免反复重排。
  const lowerMargin = manifest?.format === "epub" && epubSettings.pagination !== "scroll"
    ? Math.max(0, metrics.height - 96) * (epubSettings.verticalMargin ?? 0) / 100 : 0
  const miniSpace = isMobile && mini.enabled ? Math.max(0, 3 - Math.floor(lowerMargin / 8)) : 0
  const epubViewport = useReaderViewport(
    epubHostRef,
    shell.panel === "settings" && manifest?.format === "epub",
  )
  const epubWidthCapped = epubViewport.width > 0 &&
    computeLayout(defaultSettings(epubSettings), epubViewport.width, epubViewport.height, isMobile).inlineWidthCapped

  const progressPdfView = useMemo<PdfViewState | null>(
    () =>
      progressLocation !== null &&
      progressLocation.locatorType === "pdf-page"
        ? progressLocation.locatorPayload.view
        : null,
    [progressLocation],
  )
  const initialPdfView = useMemo(
    () =>
      resolveInitialPdfView({
        record: settingsQuery.data,
        legacyView: progressPdfView,
      }),
    [progressPdfView, settingsQuery.data],
  )
  const settingsBootstrapScope = `${bookId}:${activeFileVersion ?? ""}:${format ?? ""}`
  // 同一本书/文件版本只等待一次设置；profile 切换保持 ready，不重开引擎。
  const initialSettingsReady = readerSettingsEnabled
    ? settingsBootstrapKey === settingsBootstrapScope
    : manifest !== null

  useEffect(() => {
    initialPdfViewRef.current = initialPdfView
  }, [initialPdfView])

  useEffect(() => {
    settingsDraftValuesRef.current = settingsDraftValues
  }, [settingsDraftValues])

  useEffect(() => {
    readerProfileRef.current = readerProfile
  }, [readerProfile])

  useEffect(() => {
    if (
      legacyProgressViewRef.current === undefined &&
      progressPdfView !== null
    ) {
      legacyProgressViewRef.current = progressPdfView
    }
  }, [progressPdfView])

  useEffect(() => {
    if (!readerSettingsEnabled) {
      return
    }
    if (!settingsQuery.isSuccess && !settingsQuery.isError) {
      return
    }
    // 等待设置接口首次返回后才允许挂载引擎；scope 标记避免 profile 切换重复触发。
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 首次设置就绪
    setSettingsBootstrapKey(settingsBootstrapScope)
  }, [
    readerSettingsEnabled,
    settingsBootstrapScope,
    settingsQuery.isError,
    settingsQuery.isSuccess,
  ])

  useEffect(() => {
    if (engine === null || manifest === null) {
      return
    }
    if (!initialSettingsReady || progressLoading) {
      return
    }
    const host =
      manifest.format === "epub"
        ? epubHostRef.current
        : manifest.format === "pdf"
          ? pdfHostRef.current
          : comicHostRef.current
    if (host === null) {
      return
    }
    const controller = new AbortController()
    let active = true
    setEngineReady(false)
    setPdfOpenFailed(false)
    setEngineError(null)
    setChapterFailure(null)
    setInitialRestoreDone(false)
    setSessionLocation(null)
    setPdfView(null)
    setPdfOutline(null)
    setPdfOutlineError(null)
    lastRestoredRef.current = null
    userNavigatedRef.current = false
    lastViewportRef.current = ""
    lastAppliedProfileRef.current = readerProfileRef.current
    pdfMigrationRef.current = ""
    appliedSettingsKeyRef.current = ""
    appliedPdfSettingsKeyRef.current = ""
    pinchActiveRef.current = false
    setReaderZoom(1)
    appliedComicSettingsKeyRef.current = ""
    persistableRef.current = false
    latestLocationRef.current = null
    latestLocationAtRef.current = 0
    if (isEpubReaderEngine(engine)) {
      engine.applySettings(epubSettingsRef.current)
      appliedSettingsKeyRef.current = JSON.stringify(epubSettingsRef.current)
    }
    if (isComicReaderEngine(engine) && comicSettingsRef.current !== null) {
      engine.applySettings(comicSettingsRef.current)
      appliedComicSettingsKeyRef.current = comicSettingsKey(
        comicSettingsRef.current,
      )
    }
    const previousMount = mountBarrierRef.current
    const mountPromise = previousMount
      .then(async () => {
        if (!active || controller.signal.aborted) {
          return
        }
        const pdfInitialView =
          manifest.format === "pdf"
            ? initialPdfViewRef.current
            : undefined
        const saved = openingFromStart.current ? null : progressLocationRef.current
        const localDocument = documentPosition?.initial
        const initialAnchor = localDocument?.kind === "page"
          ? { page: localDocument.page, pageOffset: localDocument.offset }
          : manifest.format === "pdf" && saved?.locatorType === "pdf-page"
            ? { page: saved.locatorPayload.page, pageOffset: saved.locatorPayload.pageOffset }
            : undefined
        await engine.mount(host, manifest, controller.signal, {
          initialAnchor,
          initialLocation: saved ?? undefined,
          initialView: pdfInitialView,
          fromStart: openingFromStart.current,
        })
        if (active && !controller.signal.aborted) {
          const actual = engine.getLocation?.()
          if (!isPdfReaderEngine(engine) || initialAnchor && actual?.locatorType === "pdf-page" && actual.locatorPayload.page === initialAnchor.page) {
            setInitialRestoreDone(true)
          }
        }
      })
      .then(() => {
        if (!active || controller.signal.aborted) {
          return
        }
        if (isPdfReaderEngine(engine)) {
          setPdfView(engine.getView())
          setPdfDocumentInfo({ engine, bookId: manifest.bookId, fileVersion: manifest.fileVersion, pageCount: engine.getPageCount() })
          setNotice(null)
        }
        if (!isPdfReaderEngine(engine)) setEngineReady(true)
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) {
          return
        }
        const message =
          error instanceof EpubReaderError || isComicReaderError(error)
            ? error.message
            : "阅读引擎挂载失败；当前没有可显示的正文。"
        const retryable =
          error instanceof EpubReaderError || isComicReaderError(error)
            ? error.retryable
            : true
        setEngineError({ message, retryable })
        setNotice(message)
      })
    mountBarrierRef.current = mountPromise.then(
      () => undefined,
      () => undefined,
    )
    return () => {
      active = false
      controller.abort()
      engine.unmount()
    }
  }, [
    engine,
    engineMountNonce,
    initialSettingsReady,
    documentPosition,
    manifest,
    progressLoading,
  ])

  useEffect(() => {
    const token = ++engineLifecycleRef.current
    activeEngineRef.current = engine
    const owned = engine
    return () => {
      // StrictMode 会先 cleanup 再 setup 同一引擎；延迟到微任务区分
      // “重新 claim 同一实例”和真正卸载，避免释放仍在使用的引擎。
      queueMicrotask(() => {
        if (
          // eslint-disable-next-line react-hooks/exhaustive-deps -- 需要读取 cleanup 后的最新 owner/token
          engineLifecycleRef.current === token ||
          activeEngineRef.current !== owned
        ) {
          owned?.dispose()
        }
      })
    }
  }, [engine])

  useEffect(() => {
    const token = ++cacheLifecycleRef.current
    activeCacheRef.current = cacheRuntime
    const owned = cacheRuntime
    return () => {
      // 与引擎相同的 StrictMode 防误释放：真正切书/卸载才 dispose。
      queueMicrotask(() => {
        if (
          // eslint-disable-next-line react-hooks/exhaustive-deps -- 需要读取 cleanup 后的最新 owner/token
          cacheLifecycleRef.current === token ||
          activeCacheRef.current !== owned
        ) {
          owned?.dispose()
        }
      })
    }
  }, [cacheRuntime])

  useEffect(() => {
    if (engine === null) {
      return
    }
    const expectedSection =
      progressLocation === null ? null : epubLocationSection(progressLocation)
    let firstSectionIndex: number | null = null
    if (manifest?.format === "epub") {
      const found = manifest.formatData.spine.findIndex((item) => item.linear)
      firstSectionIndex = found >= 0 ? found : 0
    }
    return engine.subscribeLocation((next) => {
      if (
        !initialRestoreDone &&
        expectedSection !== null &&
        firstSectionIndex !== null &&
        expectedSection !== firstSectionIndex &&
        epubLocationSection(next) === firstSectionIndex
      ) {
        // 初次挂载会先显示首章；恢复进度落地前不要用它覆盖目标位置。
        return
      }
      const actual = progress.restartRevision && isEpubReaderEngine(engine)
        ? engine.getRestartPosition() ?? next : next
      setSessionLocation(actual)
      if (documentPosition && initialRestoreDone && actual.locatorType === "pdf-page") {
        documentPosition.save({
          kind: "page", page: actual.locatorPayload.page, offset: actual.locatorPayload.pageOffset,
        })
      }
      if (!restartPending) {
        rememberLatestLocation(actual)
        recordProgressLocation(actual)
      }
      if (isPdfReaderEngine(engine)) {
        const nextView = engine.getView()
        setPdfView((current) =>
          current !== null &&
          current.layoutMode === nextView.layoutMode &&
          current.zoomMode === nextView.zoomMode &&
          current.manualScale === nextView.manualScale &&
          current.gap === nextView.gap &&
          current.background === nextView.background
            ? current
            : nextView,
        )
      }
      setChapterFailure((current) => {
        if (current === null) {
          return current
        }
        const section = epubLocationSection(next)
        return section !== null &&
          current.index !== null &&
          section !== current.index
          ? null
          : current
      })
    })
  }, [
    activeFileVersion,
    bookId,
    engine,
    initialRestoreDone,
    documentPosition,
    manifest,
    recordProgressLocation,
    rememberLatestLocation,
    progressLocation,
    progress.restartRevision,
    restartPending,
  ])

  useEffect(() => {
    if (!engineReady || !isEpubReaderEngine(engine)) {
      return
    }
    const host = epubHostRef.current
    if (host === null) {
      return
    }
    const sync = () => {
      const alert = host.querySelector(":scope > [role='alert']")
      if (alert === null) {
        return
      }
      const paragraphs = Array.from(alert.querySelectorAll("p"))
        .map((node) => node.textContent?.trim() ?? "")
        .filter((text) => text.length > 0)
      const message =
        paragraphs[1] ?? paragraphs[0] ?? "本章节未能加载，请重试。"
      setChapterFailure((current) =>
        current !== null
          ? current
          : {
              message,
              retryable: true,
              index: engine.getFailedChapterIndex(),
            },
      )
      // 引擎的章节错误层属于格式内部 UI；共享 Shell 已有统一的局部重试条，
      // 移除这个重复覆盖层，保留引擎的正文与 CFI，不影响 retrySection。
      alert.remove()
    }
    const frame = window.requestAnimationFrame(sync)
    const observer = new MutationObserver(sync)
    observer.observe(host, { childList: true, subtree: true })
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [engine, engineReady])

  useEffect(() => {
    if (!engineReady || !isEpubReaderEngine(engine)) {
      return
    }
    if (
      progressLoading ||
      (progressLocation !== null && !initialRestoreDone)
    ) {
      // 初次恢复尚未完成时重排会把位置拉回开篇，等恢复落地后再应用设置。
      return
    }
    if (appliedSettingsKeyRef.current === epubSettingsKey) {
      return
    }
    appliedSettingsKeyRef.current = epubSettingsKey
    engine.applySettings(epubSettings)
  }, [
    engine,
    engineReady,
    epubSettings,
    epubSettingsKey,
    initialRestoreDone,
    progressLoading,
    progressLocation,
  ])

  useEffect(() => {
    if (
      !engineReady ||
      !isComicReaderEngine(engine) ||
      (manifest?.format !== "cbz" && manifest?.format !== "cbr")
    ) {
      return
    }
    if (
      progressLoading ||
      (progressLocation !== null && !initialRestoreDone)
    ) {
      // 初次恢复尚未完成时重排会改变当前跨页，等恢复落地后再应用设置。
      return
    }
    if (appliedComicSettingsKeyRef.current === comicSettingsSignature) {
      return
    }
    appliedComicSettingsKeyRef.current = comicSettingsSignature
    engine.applySettings(comicSettings)
  }, [
    comicSettings,
    comicSettingsSignature,
    engine,
    engineReady,
    initialRestoreDone,
    manifest,
    progressLoading,
    progressLocation,
  ])

  useEffect(() => {
    if (!engineReady || !isPdfReaderEngine(engine) || manifest?.format !== "pdf" || pdfOutline !== null) return
    const controller = new AbortController()
    const requested = tocOpen || Boolean(chapterId)
    let timer: number | undefined
    let started = false
    const readOutline = () => {
      if (started) return
      started = true
      void engine.getOutline({ signal: controller.signal }).then(entries => {
        if (!controller.signal.aborted) setPdfOutline(entries)
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return
        setPdfOutline([])
        setPdfOutlineError(error instanceof Error && error.message.length > 0
          ? `无法读取 PDF 内置目录：${error.message}` : "无法读取 PDF 内置目录。")
      })
    }
    const deferOutline = () => {
      if (timer === undefined) timer = window.setTimeout(readOutline, 0)
    }
    const unsubscribe = requested ? undefined : engine.subscribeCanvasReady(deferOutline)
    if (requested) readOutline()
    else if (engine.hasCurrentCanvas()) deferOutline()
    return () => {
      window.clearTimeout(timer)
      unsubscribe?.()
      controller.abort()
    }
  }, [chapterId, engine, engineReady, manifest, pdfOutline, tocOpen])

  useEffect(() => {
    if (!engineReady || !isPdfReaderEngine(engine)) {
      return
    }
    if (
      settingsQuery.isPending ||
      (progressLocation !== null && !initialRestoreDone)
    ) {
      // 初次恢复尚未完成时重排会把位置拉回开篇，等恢复落地后再应用设置。
      return
    }
    if (appliedPdfSettingsKeyRef.current === pdfSettingsKey) {
      return
    }
    appliedPdfSettingsKeyRef.current = pdfSettingsKey
    if (Object.keys(pdfSettings).length === 0) {
      return
    }
    let active = true
    void engine
      .setView(pdfSettings)
      .then(() => {
        if (active) {
          setPdfView(engine.getView())
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setNotice(
            error instanceof Error && error.message.length > 0
              ? `无法应用 PDF 设置：${error.message}`
              : "无法应用 PDF 设置。",
          )
        }
      })
    return () => {
      active = false
    }
  }, [
    engine,
    engineReady,
    initialRestoreDone,
    pdfSettings,
    pdfSettingsKey,
    progressLocation,
    settingsQuery.isPending,
  ])

  useEffect(() => {
    if (restartPending || engine === null || progressLoading || !engineReady) {
      return
    }
    if (isPdfReaderEngine(engine) && userNavigatedRef.current && !initialRestoreDone) {
      setInitialRestoreDone(true)
      return
    }
    if (initialRestoreDone) {
      // 初始恢复只做一次；后续进度查询失效/滚动保存不得再调用 restore，
      // 否则会用刚保存的 page/offset 覆盖用户正在滚动的位置。
      return
    }
    if (progressLocation === null) {
      return
    }
    if (!engine.capabilities.canRender) {
      return
    }
    const key = `${progressLocation.locatorType}:${JSON.stringify(
      progressLocation.locatorPayload,
    )}`
    if (lastRestoredRef.current === key) {
      return
    }
    lastRestoredRef.current = key
    const restoreTarget: ReaderLocation =
      isPdfReaderEngine(engine) &&
      progressLocation.locatorType === "pdf-page"
        ? {
            ...progressLocation,
            locatorPayload: {
              ...progressLocation.locatorPayload,
              // 视图已由 profile 初始视图决定；旧进度中的 fit-width
              // 不能再次覆盖首帧和恢复后的缩放。
              view: null,
            },
          }
        : progressLocation
    void engine
      .restore(restoreTarget)
      .then((result) => {
        if (!result.ok) {
          if ("superseded" in result) return
          setNotice(result.reason)
          return
        }
        if (isEpubReaderEngine(engine)) {
          const restored = engine.getLocation()
          if (restored !== null) {
            setSessionLocation(restored)
          }
        } else if (isPdfReaderEngine(engine)) {
          setPdfView(engine.getView())
          setNotice(null)
          const restored = engine.getLocation()
          if (restored !== null) {
            setSessionLocation(restored)
          }
        } else if (isComicReaderEngine(engine)) {
          const restored = engine.getLocation()
          if (restored !== null) {
            setSessionLocation(restored)
            rememberLatestLocation(restored)
          }
        }
      })
      .finally(() => {
        setInitialRestoreDone(true)
      })
  }, [
    engine,
    engineReady,
    initialRestoreDone,
    progressLoading,
    progressLocation,
    rememberLatestLocation,
    restartPending,
  ])

  useEffect(() => {
    if (!engineReady || !isPdfReaderEngine(engine)) {
      return
    }
    if (!initialSettingsReady || settingsQuery.isPending || settingsQuery.isError) {
      return
    }
    if (progressLocation !== null && !initialRestoreDone) {
      return
    }
    if (lastAppliedProfileRef.current === readerProfile) {
      return
    }
    lastAppliedProfileRef.current = readerProfile
    const nextView = resolveProfilePdfView(settingsQuery.data)
    const anchor = viewportAnchorLocationRef.current
    viewportAnchorLocationRef.current = null
    let active = true
    void engine
      .setView(nextView)
      .then(async () => {
        if (!active) {
          return
        }
        setPdfView(engine.getView())
        const current = engine.getLocation()
        if (
          anchor !== null &&
          anchor.locatorType === "pdf-page" &&
          current !== null &&
          current.locatorType === "pdf-page" &&
          current.locatorPayload.page !== anchor.locatorPayload.page
        ) {
          // resize 的 rAF 与 profile setView 交错时，锚点可能按新布局
          // 误读旧 scrollLeft。这里用 resize 前的位置显式校正一次。
          await engine.navigateTo({
            ...anchor,
            locatorPayload: {
              ...anchor.locatorPayload,
              view: null,
            },
          })
          if (active) {
            setPdfView(engine.getView())
          }
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setNotice(
            error instanceof Error && error.message.length > 0
              ? `无法切换 ${readerProfile} 阅读样式：${error.message}`
              : `无法切换 ${readerProfile} 阅读样式。`,
          )
        }
      })
    return () => {
      active = false
    }
  }, [
    engine,
    engineReady,
    initialRestoreDone,
    initialSettingsReady,
    progressLocation,
    readerProfile,
    settingsQuery.data,
    settingsQuery.isError,
    settingsQuery.isPending,
  ])

  useEffect(() => {
    if (readOnlyTools || !engineReady || !isPdfReaderEngine(engine)) {
      return
    }
    if (!initialRestoreDone || settingsDraft.reset) {
      return
    }
    const legacyView = legacyProgressViewRef.current
    const legacyPatch = legacyPdfViewPatch(legacyView)
    if (
      legacyPatch.zoomMode !== "manual" &&
      legacyPatch.zoomMode !== "fit-page"
    ) {
      return
    }
    const key = `${bookId}:${activeFileVersion ?? ""}:${readerProfile}`
    if (pdfMigrationRef.current === key) {
      return
    }
    const explicit = pdfExplicitPatchFromRecord(settingsQuery.data)
    if (explicit.zoomMode !== undefined) {
      // 当前 profile 已经显式选择缩放：不迁移旧进度。
      pdfMigrationRef.current = key
      return
    }
    pdfMigrationRef.current = key
    const next = { ...settingsDraftValuesRef.current }
    next["pdf.zoomMode"] = legacyPatch.zoomMode
    if (legacyPatch.manualScale !== undefined) {
      next["pdf.manualScale"] = legacyPatch.manualScale
    }
    if (
      legacyPatch.layoutMode !== undefined &&
      explicit.layoutMode === undefined
    ) {
      next["pdf.layoutMode"] = legacyPatch.layoutMode
    }
    // 不阻塞首屏：首帧已用旧进度视图；这里只把一次性迁移交给现有
    // 350ms 自动保存队列，失败时仍保留本机草稿。
    settingsDraft.change(next)
  }, [
    activeFileVersion,
    bookId,
    engine,
    engineReady,
    initialRestoreDone,
    readOnlyTools,
    readerProfile,
    settingsDraft,
    settingsQuery.data,
  ])


  useEffect(() => {
    if (preview || restartPending || engine === null || manifest === null || !engineReady) {
      return
    }
    if (progressLoading) {
      return
    }
    if (progressLocation !== null && !initialRestoreDone) {
      return
    }
    persistableRef.current = true
    markProgressPersistable()
  }, [
    engine,
    engineReady,
    initialRestoreDone,
    manifest,
    markProgressPersistable,
    preview,
    progressLoading,
    progressLocation,
    restartPending,
  ])

  useEffect(() => {
    const currentManifest = manifest
    return () => {
      const latest = latestLocationRef.current
      if (currentManifest === null || latest === null) {
        return
      }
      if (!persistableRef.current) {
        return
      }
      localReaderSnapshotStore.write(
        snapshotFromLocation(
          {
            bookId,
            fileVersion: currentManifest.fileVersion,
            format: currentManifest.format,
          },
          latest,
          latestLocationAtRef.current > 0
            ? latestLocationAtRef.current
            : Date.now(),
        ),
      )
    }
  }, [bookId, manifest])

  useEffect(() => {
    if (!engineReady) {
      return
    }
    if (progressLocation !== null && !initialRestoreDone) {
      return
    }
    if (engine === null) {
      return
    }
    const key = `${metrics.width}x${metrics.height}@${metrics.scale}`
    if (lastViewportRef.current === key) {
      return
    }
    lastViewportRef.current = key
    if (isPdfReaderEngine(engine)) {
      // 记录尺寸变化前的可靠位置；profile 切换可能在 resize 之后才生效，
      // 用它在应用新视图后核对/恢复当前页。
      const anchor = engine.getLocation()
      if (anchor !== null) {
        viewportAnchorLocationRef.current = anchor
      }
    }
    engine.handleViewportChange(metrics)
  }, [
    engine,
    engineReady,
    initialRestoreDone,
    metrics,
    progressLocation,
  ])

  const updatePdfView = useCallback(
    async (patch: Partial<PdfViewSettings>) => {
      if (!isPdfReaderEngine(engine)) {
        return
      }
      try {
        if ((patch.layoutMode === "double" || patch.layoutMode === "book") && !patch.zoomMode) {
          patch = { ...patch, zoomMode: "fit-page" }
        }
        await engine.setView(patch)
        setPdfView(engine.getView())
        // 只有用户显式操作（工具栏/设置项/捏合）才写当前 profile；
        // 滚动、翻页、预取和尺寸变化不经过这里。
        if (!readOnlyTools) {
          settingsDraft.change({
            ...settingsDraftValuesRef.current,
            ...pdfDraftFields(patch),
          })
        }
      } catch (error) {
        setNotice(
          error instanceof Error && error.message.length > 0
            ? error.message
            : "无法更新 PDF 视图。",
        )
      }
    },
    [engine, readOnlyTools, settingsDraft],
  )

  const stepPdfZoom = useCallback(
    (factor: number) => {
      const root = pdfHostRef.current?.querySelector(".iread-pdf")
      const measured = Number(root?.getAttribute("data-pdf-scale") ?? "")
      const current =
        Number.isFinite(measured) && measured > 0
          ? measured
          : (pdfView?.manualScale ?? 1)
      const next = Math.min(
        PDF_MAX_SCALE,
        Math.max(PDF_MIN_SCALE, current * factor),
      )
      void updatePdfView({ zoomMode: "manual", manualScale: next })
    },
    [pdfView, updatePdfView],
  )

  const stepReaderZoom = useCallback(
    (factor: number) => {
      if (engine === null) {
        return
      }
      if (isPdfReaderEngine(engine)) {
        stepPdfZoom(factor)
        return
      }
      if (
        engine.beginPinch === undefined ||
        engine.updatePinch === undefined ||
        engine.endPinch === undefined
      ) {
        return
      }
      const rect = stageRef.current?.getBoundingClientRect()
      const x = rect === undefined ? window.innerWidth / 2 : rect.left + rect.width / 2
      const y = rect === undefined ? window.innerHeight / 2 : rect.top + rect.height / 2
      engine.beginPinch(x, y)
      engine.updatePinch(factor, x, y)
      engine.endPinch(true)
      const next = engine.getZoom?.()
      if (typeof next === "number") {
        setReaderZoom(next)
      }
    },
    [engine, stepPdfZoom],
  )

  const resetReaderZoom = useCallback(() => {
    if (engine === null) {
      return
    }
    if (isPdfReaderEngine(engine)) {
      void updatePdfView({ zoomMode: "manual", manualScale: 1 })
      setReaderZoom(1)
      return
    }
    engine.resetZoom?.()
    const next = engine.getZoom?.()
    if (typeof next === "number") {
      setReaderZoom(next)
    }
  }, [engine, updatePdfView])

  const handlePinchStart = useCallback(
    (center: { x: number; y: number }) => {
      if (engine === null || engine.beginPinch === undefined) {
        return
      }
      pinchActiveRef.current = true
      engine.beginPinch(center.x, center.y)
      const next = engine.getZoom?.()
      if (typeof next === "number") {
        setReaderZoom(next)
      }
    },
    [engine],
  )

  const handlePinchMove = useCallback(
    (scale: number, center: { x: number; y: number }) => {
      if (
        !pinchActiveRef.current ||
        engine === null ||
        engine.updatePinch === undefined
      ) {
        return
      }
      engine.updatePinch(scale, center.x, center.y)
      const next = engine.getZoom?.()
      if (typeof next === "number") {
        setReaderZoom(next)
      }
    },
    [engine],
  )

  const handlePinchEnd = useCallback(
    (commit: boolean) => {
      if (!pinchActiveRef.current || engine === null) {
        return
      }
      pinchActiveRef.current = false
      engine.endPinch?.(commit)
      const next = engine.getZoom?.()
      if (typeof next === "number") {
        setReaderZoom(next)
      }
      if (isPdfReaderEngine(engine)) {
        const view = engine.getView()
        setPdfView(view)
        if (commit && !readOnlyTools) {
          settingsDraft.change({
            ...settingsDraftValuesRef.current,
            ...pdfDraftFields({
              zoomMode: view.zoomMode,
              manualScale: view.manualScale,
            }),
          })
        }
      }
    },
    [engine, readOnlyTools, settingsDraft],
  )

  const cyclePdfLayout = useCallback(() => {
    const current = pdfView?.layoutMode ?? "single"
    const index = PDF_LAYOUT_ORDER.indexOf(current)
    const next = PDF_LAYOUT_ORDER[(index + 1) % PDF_LAYOUT_ORDER.length]
    void updatePdfView({ layoutMode: next })
  }, [pdfView, updatePdfView])

  const rotatePdf = useCallback(() => {
    if (!isPdfReaderEngine(engine)) {
      return
    }
    void engine.rotate(90).then(() => {
      setPdfView(engine.getView())
    })
  }, [engine])

  const navigateTo = useCallback(
    async (
      target: ReaderLocation,
      fromPanel?: PanelNavigation,
      rememberOrigin = false,
      annotation?: ReaderAnnotation,
      chapter?: true | PdfChapterTarget,
    ): Promise<boolean | null> => {
      if (restartPending) return false
      setNotice(null)
      setChapterFailure(null)
      if (engine === null) {
        setNotice("阅读引擎尚未接入。")
        return false
      }
      const origin = rememberOrigin
        ? (isEpubReaderEngine(engine) ? engine.getSeekOrigin() : engine.getLocation?.()) ?? latestLocationRef.current
        : null
      userNavigatedRef.current = true
      let result
      if (annotation && (isPdfReaderEngine(engine) || isEpubReaderEngine(engine))) {
        result = await engine.navigateToAnnotation(annotation)
      } else if (chapter === true && isEpubReaderEngine(engine)) {
        result = await engine.navigateToChapter(target)
      } else if (chapter && chapter !== true && isPdfReaderEngine(engine)) {
        result = await engine.navigateToChapter(chapter)
      } else {
        result = await engine.navigateTo(target)
      }
      const current = fromPanel === undefined || isCurrentNavigation(fromPanel)
      if (!result.ok) {
        if ("superseded" in result || !current) return null
        const index = epubLocationSection(target)
        if (result.retryable && isEpubReaderEngine(engine) && engine.hasChapterError(index)) {
          if (fromPanel) finishNavigation(fromPanel)
          setChapterFailure({
            message: result.reason,
            retryable: true,
            index,
          })
        } else {
          setNotice(result.reason)
        }
        return false
      }
      if (origin && current) setJumpOrigin({ engine, location: origin })
      // EPUB/PDF 引擎会在导航完成时上报真实位置；不能用目录目标覆盖其视图/偏移。
      if (isPdfReaderEngine(engine)) {
        setPdfView(engine.getView())
        const actual = engine.getLocation()
        if (actual !== null) {
          setSessionLocation(actual)
        }
      } else if (isComicReaderEngine(engine)) {
        const actual = engine.getLocation()
        if (actual !== null) {
          setSessionLocation(actual)
          rememberLatestLocation(actual)
          recordProgressLocation(actual)
        } else {
          setSessionLocation(target)
        }
      } else if (!isEpubReaderEngine(engine)) {
        setSessionLocation(target)
      }
      return current
    },
    [engine, finishNavigation, isCurrentNavigation, recordProgressLocation, rememberLatestLocation, restartPending],
  )

  const retryChapter = useCallback(() => {
    if (!isEpubReaderEngine(engine)) {
      setNotice("当前格式没有可重试的章节。")
      return
    }
    if (chapterRetrying) {
      return
    }
    setChapterRetrying(true)
    setNotice(null)
    const index = chapterFailure?.index ?? undefined
    void engine
      .retrySection(index)
      .then((result) => {
        if (result.ok) {
          setChapterFailure(null)
          return
        }
        if ("superseded" in result) return
        setChapterFailure({
          message: result.reason,
          retryable: result.retryable,
          index: chapterFailure?.index ?? null,
        })
      })
      .finally(() => {
        setChapterRetrying(false)
      })
  }, [chapterFailure, chapterRetrying, engine])

  const comicPages = location?.locatorType === "comic-page" && pageCount
    ? comicVisiblePages(location.locatorPayload.page, pageCount, comicSettings.mode, comicSettings.direction) : []
  const markPages = location?.locatorType === "pdf-page" && isPdfReaderEngine(engine)
    ? [...new Set([location.locatorPayload.page, ...engine.getVisiblePages()])] : comicPages
  const annotations = useReaderAnnotations(bookId, activeFileVersion, engine, !preview && engineReady,
    location, markPages, annotationId, offlineBook)
  const selection = useReaderSelection(engine, !preview && !restartPending && engineReady && !modalOpen &&
    !(isEpubReaderEngine(engine) && shell.panel === "settings"))
  const favorites = useChapterFavorites(bookId, activeFileVersion,
    !preview && engineReady && tocOpen && (manifest?.format === "epub" || manifest?.format === "pdf"),
    async (target, version) => {
      if (manifest?.fileVersion !== version) throw new Error("原件版本已变化，请重新打开。")
      if (target.source === "pdf-outline") {
        const actual = tocNodeAt(pdfOutline ?? [], target.path)?.destination
        if (actual !== target.locator) throw new Error("这项 PDF 目录已无法定位。")
        return
      }
      const node = tocNodeAt(manifest.toc, target.path)
      const destination = node && locationForTocEntry(manifest, node, null)
      if (!destination || !isEpubReaderEngine(engine)) throw new Error("该目录项已无法定位。")
      const verified = await engine.verifyChapterTarget(destination)
      if (!verified.ok) throw new Error("superseded" in verified ? "章节验证已取消。" : verified.reason)
    }, offlineBook)
  const chapterQuery = useQuery({
    queryKey: [...chapterFavoritesKey(bookId), "chapter", chapterId],
    queryFn: ({ signal }) => getChapterFavorite(bookId, chapterId ?? 0, signal),
    enabled: Boolean(chapterId),
    networkMode: "always",
    retry: false,
  })
  useLoginOnAuthError(chapterQuery.error)
  const [noteTarget, setNoteTarget] = useState<{ item?: ReaderAnnotation; selection?: ReaderSelection; version: string | null } | null>(null)
  const [settledChapter, setSettledChapter] = useState<number | null>(null)
  const openedChapter = useRef<string | null>(null)
  const requestedChapter = chapterQuery.data
  const chapterQueryError = chapterQuery.error
  useEffect(() => {
    if (!chapterId || !readingPositionReady || !manifest || !activeFileVersion) return
    const key = `${activeFileVersion}:${chapterId}`
    if (openedChapter.current === key || !requestedChapter && !chapterQueryError) return
    if (requestedChapter?.source === "pdf-outline" && pdfOutline === null && !pdfOutlineError) return
    return scheduleDeepLink(() => {
      openedChapter.current = key
      const settle = () => {
        if (openedChapter.current === key) setSettledChapter(chapterId)
      }
      const invalid = (message = "收藏章节已无法定位。") => {
        setNotice(message)
        settle()
      }
      if (!requestedChapter?.available || requestedChapter.fileVersion !== activeFileVersion) {
        return invalid(chapterQueryError
          ? describeApiError(chapterQueryError, { fallback: "未能读取收藏章节，请重新打开。" })
          : undefined)
      }
      if (requestedChapter.source === "pdf-outline" && manifest.format === "pdf") {
        const actual = tocNodeAt(pdfOutline ?? [], requestedChapter.path)?.destination
        const saved = requestedChapter.locator
        const target = pageLocationForManifest(manifest, saved.page, null, currentDocumentInfo)
        if (!actual || actual.page !== saved.page || actual.left !== saved.left || actual.top !== saved.top || !target) return invalid()
        void navigateTo(target, undefined, true, undefined, actual).finally(settle)
        return
      }
      if (requestedChapter.source === "epub-toc" && manifest.format === "epub") {
        const node = tocNodeAt(manifest.toc, requestedChapter.path)
        const target = node && locationForTocEntry(manifest, node, null)
        const saved = requestedChapter.locator
        if (target?.locatorType !== "epub-anchor" || target.locatorPayload.resourceId !== saved.resourceId ||
          target.locatorPayload.href !== saved.href || target.locatorPayload.anchorId !== saved.anchorId ||
          target.locatorPayload.spineIndex !== saved.spineIndex) return invalid()
        void navigateTo(target, undefined, true, undefined, true).finally(settle)
        return
      }
      invalid()
    })
  }, [activeFileVersion, chapterId, chapterQueryError, currentDocumentInfo, manifest, navigateTo, pdfOutline, pdfOutlineError,
    readingPositionReady, requestedChapter])

  const openedSearch = useRef(false)
  useEffect(() => {
    if (!searchTarget || !readingPositionReady || !manifest || !activeFileVersion || openedSearch.current) return
    const number = Number(searchTarget.get("at"))
    const kind = searchTarget.get("source")
    if (manifest.format === "pdf" && !currentDocumentInfo) return
    return scheduleDeepLink(() => {
      openedSearch.current = true
      const destination = kind === "chapter" && manifest.format === "epub"
        ? initialLocationForManifest(manifest, number - 1)
        : kind === "page" && manifest.format === "pdf"
          ? pageLocationForManifest(manifest, number, null, currentDocumentInfo) : null
      if (!destination || !Number.isSafeInteger(number) || number < 1 || Number(searchTarget.get("index")) !== manifest.indexVersion || activeFileVersion !== searchTarget.get("version")) {
        setNotice("该结果已无法定位，请更新正文索引后重试。")
        return
      }
      void navigateTo(destination, undefined, true)
    })
  }, [activeFileVersion, currentDocumentInfo, manifest, navigateTo, readingPositionReady, searchTarget])

  const selectionWithSection = (current: ReaderSelection) => {
    if (!pdfOutline || current.location.locatorType !== "pdf-page") return current
    const page = current.location.locatorPayload.page
    const first = current.rects.find(rect => rect.page === page)
    return first ? { ...current, sectionTitles: pdfSectionTitles(pdfOutline, first) } : current
  }
  const { items, target: linkedAnnotation, targetComplete: complete, targetError: annotationError, supported: annotationsSupported } = annotations
  const openedAnnotation = useRef<number | null>(null)
  const [settledAnnotation, setSettledAnnotation] = useState<number | null>(null)
  useEffect(() => {
    if (!annotationId || !readingPositionReady || openedAnnotation.current === annotationId) return
    const item = linkedAnnotation
    if (!item && annotationsSupported && !complete && !annotationError) return
    return scheduleDeepLink(() => {
      openedAnnotation.current = annotationId
      const settle = () => {
        if (openedAnnotation.current === annotationId) setSettledAnnotation(annotationId)
      }
      if (!item?.available || item.fileVersion !== activeFileVersion) {
        setNotice(annotationError ? "书摘加载失败，请重试。" : "该书摘的原文已不可定位。")
        settle()
      } else void navigateTo(item.location, undefined, true, item).finally(settle)
    })
  }, [activeFileVersion, annotationError, annotationId, annotationsSupported, complete, linkedAnnotation, navigateTo, readingPositionReady])
  useReadingCoverage(bookId, activeFileVersion, engine,
    !offline && readingPositionReady && (!annotationId || settledAnnotation === annotationId) && (!chapterId || settledChapter === chapterId),
    modalOpen || progressConflictOpen || exitPhase !== "idle" || chapterFailure !== null,
    pdfOutline)

  const annotationMessage = (field: AnnotationField, value: boolean) => field === "highlighted"
    ? value ? "已高亮。" : "已取消高亮。"
    : value ? "已收藏到书摘。" : "已取消收藏。"

  const reportAnnotationFailure = (error: unknown) => {
    setNotice(describeApiError(error, { fallback: "未能保存标注，请检查连接后重试。" }))
  }

  const advancePage = useCallback(
    async (direction: "previous" | "next"): Promise<void> => {
      userNavigatedRef.current = true
      setNotice(null)
      if (engine === null) {
        setNotice("阅读引擎尚未接入。")
        return
      }
      if (!canNavigate) {
        setNotice(engineReady ? engine.capabilities.unavailableReason || "尚未取得可靠的文档页数。" : "正文正在排版，请稍后重试。")
        return
      }
      if (direction === "next" && !readOnlyTools && location &&
        (location.progressPercent >= 100 || (pageCount !== null && locatorPage(location) === pageCount))) {
        setShowEnd(true)
        return
      }
      if (isComicReaderEngine(engine) || (isPdfReaderEngine(engine) && ["double", "book"].includes(engine.getView().layoutMode))) {
        // 双页模式一次跨页，不能先用页码 ±1 落到伴随页。
        const result = await engine.advance(direction)
        if (!result.ok) {
          if ("superseded" in result) return
          if (!readOnlyTools && direction === "next" && result.reason === "已经是最后一页。") setShowEnd(true)
          else setNotice(result.reason)
          return
        }
        setChapterFailure(null)
        const actual = engine.getLocation()
        if (actual !== null) {
          setSessionLocation(actual)
          rememberLatestLocation(actual)
          recordProgressLocation(actual)
        }
        return
      }
      if (manifest === null || location === null) {
        setNotice("尚未取得当前位置。")
        return
      }
      const page = locatorPage(location)
      if (page === null || pageCount === null) {
        const result = await engine.advance(direction)
        if (result.ok) {
          setChapterFailure(null)
          return
        }
        if ("superseded" in result) return
        if (result.retryable && isEpubReaderEngine(engine)) {
          setChapterFailure({
            message: result.reason,
            retryable: true,
            index: engine.getFailedChapterIndex() ?? epubLocationSection(location),
          })
        } else {
          setNotice(result.reason)
        }
        return
      }
      const target = Math.min(
        pageCount,
        Math.max(1, page + (direction === "next" ? 1 : -1)),
      )
      if (target === page) {
        setNotice(direction === "next" ? "已经是最后一页。" : "已经是第一页。")
        return
      }
      const targetLocation = pageLocationForManifest(
        manifest,
        target,
        location,
        currentDocumentInfo,
      )
      if (targetLocation === null) {
        setNotice("目标页码不在当前清单范围内。")
        return
      }
      await navigateTo(targetLocation)
    },
    [
      engine,
      engineReady,
      canNavigate,
      currentDocumentInfo,
      location,
      manifest,
      navigateTo,
      pageCount,
      readOnlyTools,
      recordProgressLocation,
      rememberLatestLocation,
    ],
  )

  const requestPage = useCallback(
    (direction: "previous" | "next") => {
      void advancePage(direction)
    },
    [advancePage],
  )

  const advanceSwipePage = useCallback(
    async (direction: "previous" | "next"): Promise<void> => {
      if (engine !== null && isEpubReaderEngine(engine)) {
        userNavigatedRef.current = true
        setNotice(null)
        if (!canNavigate) {
          setNotice(engineReady ? engine.capabilities.unavailableReason || "正文正在排版，请稍后重试。" : "尚未取得可靠的文档页数。")
          return
        }
        if (engine.scrollBy === undefined) {
          await advancePage(direction)
          return
        }
        // 分页 EPUB 的纵向滑动沿用 pageStep 语义：只翻当前章节的一页，不跨章。
        const result = await engine.scrollBy(direction === "next" ? 1 : -1)
        if (!result.ok && !("superseded" in result) && !result.retryable) {
          setNotice(result.reason)
        }
        return
      }
      await advancePage(direction)
    },
    [advancePage, canNavigate, engine, engineReady],
  )

  const jumpToPage = useCallback(
    (page: number, rememberOrigin = false) => {
      if (manifest === null || location === null) {
        setNotice("阅读清单或当前位置尚未就绪。")
        return
      }
      const target = pageLocationForManifest(manifest, page, location, currentDocumentInfo)
      if (target === null) {
        setNotice("目标页码不在当前清单范围内。")
        return
      }
      return navigateTo(target, undefined, rememberOrigin)
    },
    [currentDocumentInfo, location, manifest, navigateTo],
  )

  const seekPercent = useCallback(
    async (percent: number) => {
      if (!canNavigate || !engine || !Number.isFinite(percent) || percent < 0 || percent > 100) return false
      if (isEpubReaderEngine(engine)) {
        const origin = engine.getSeekOrigin()
        setNotice(null)
        userNavigatedRef.current = true
        const result = await engine.seekPercent(percent)
        if (engine !== activeEngineRef.current) return null
        if (!result.ok) {
          if ("superseded" in result) return null
          setNotice(result.reason)
          return false
        }
        if (origin) setJumpOrigin({ engine, location: origin })
        return true
      }
      if (pageCount === null) return false
      return await jumpToPage(pageForProgressPercent(percent, pageCount), isMobile) ?? false
    }, [canNavigate, engine, isMobile, jumpToPage, pageCount],
  )

  const selectTocItem = useCallback(
    (item: ReaderTocItem) => {
      if (manifest === null) {
        setNotice("阅读清单尚未就绪。")
        return
      }
      const target = locationForTocEntry(manifest, item, location)
      if (target === null) {
        setNotice("这个目录项没有可用的定位信息。")
        return
      }
      const request = startNavigation("toc")
      void navigateTo(target, request, true).then((ok) => {
        if (!ok || !isCurrentNavigation(request)) return
        const actual = isEpubReaderEngine(engine) ? engine.getLocation() : null
        if (
          target.locatorType === "epub-anchor" && target.locatorPayload.anchorId !== null &&
          (actual?.locatorType === "epub-cfi" || actual?.locatorType === "epub-anchor") &&
          actual.locatorPayload.resourceId === target.locatorPayload.resourceId
        ) {
          setTocJump({ bookId, fileVersion: manifest.fileVersion, actual, target })
        } else {
          setTocJump(null)
        }
        finishNavigation(request)
      })
    },
    [bookId, engine, finishNavigation, isCurrentNavigation, location, manifest, navigateTo, startNavigation],
  )

  const navigateFromToc = (target: ReaderLocation, annotation?: ReaderAnnotation, chapter?: PdfChapterTarget) => {
    const request = startNavigation("toc")
    void navigateTo(target, request, true, annotation, chapter).then((ok) => {
      if (ok) finishNavigation(request)
    })
  }

  const selectPdfPage = (page: number, destination?: PdfChapterTarget) => {
    const target = manifest && pageLocationForManifest(manifest, page, location, currentDocumentInfo)
    if (!target) {
      setNotice("目标页码不在当前清单范围内。")
      return
    }
    navigateFromToc(target, undefined, destination)
  }

  const tocLocation = tocJump !== null && tocJump.bookId === bookId &&
    tocJump.fileVersion === activeFileVersion && location !== null &&
    sameReaderLocation(tocJump.actual, location) ? tocJump.target : location

  const attemptSave = useCallback(async () => {
    if (preview || restartPending) {
      goBack()
      return
    }
    const currentManifest = manifest
    const target = latestLocationRef.current ?? location
    if (currentManifest === null || target === null) {
      goBack()
      return
    }
    setExitMessage(null)
    setExitPhase("saving")
    setNotice("正在保存阅读位置…")
    // 退出按钮仍在页面内完成保存，导航发生在保存确认之后；
    // 这里走普通 PUT 以获得 CSRF 失效重试，真正卸载由 pagehide 兜底。
    const outcome = await saveProgressNow(target)
    if (outcome.status === "saved" || offline && outcome.status === "pending") {
      setNotice(null)
      setExitPhase("leaving")
      goBack()
      return
    }
    setExitPhase(outcome.status === "conflict" ? "idle" : "local-only")
    setExitMessage(outcome.message)
    setNotice(outcome.message)
    exitStartedRef.current = false
    if (outcome.status === "conflict") {
      openProgressConflict()
    }
  }, [goBack, location, manifest, offline, openProgressConflict, preview, restartPending, saveProgressNow])

  const handleExit = useCallback(() => {
    if (preview || restartPending) {
      goBack()
      return
    }
    if (
      exitPhase === "saving" ||
      exitPhase === "leaving" ||
      exitPhase === "local-only"
    ) {
      return
    }
    const target = latestLocationRef.current ?? location
    if (manifest === null || target === null) {
      goBack()
      return
    }
    if (exitStartedRef.current) {
      return
    }
    exitStartedRef.current = true
    const snapshot = snapshotFromLocation(
      {
        bookId,
        fileVersion: manifest.fileVersion,
        format: manifest.format,
      },
      target,
      latestLocationAtRef.current > 0
        ? latestLocationAtRef.current
        : Date.now(),
    )
    const written = localReaderSnapshotStore.write(snapshot)
    if (!written) {
      setExitMessage(
        "未能写入本机快照；服务器同步也尚未确认。仍可退出，但当前位置可能无法恢复。",
      )
    }
    void attemptSave()
  }, [attemptSave, bookId, exitPhase, goBack, location, manifest, preview, restartPending])

  const handleProgressConflictChoice = useCallback(
    async (choice: ProgressConflictResolutionChoice) => {
      const result = await resolveProgressConflict(choice)
      if (!result.ok) {
        setNotice(result.message)
        return
      }
      exitStartedRef.current = false
      if (choice === "use-server" && result.location === null) {
        window.location.reload()
        return
      }
      if (choice === "use-server" && result.location !== null) {
        setSessionLocation(result.location)
        rememberLatestLocation(result.location)
        // 采用服务器位置是显式导航；初始恢复已完成后不再依赖进度
        // effect 重放，否则会与用户滚动/翻页竞态。
        await navigateTo(result.location)
        setNotice("已采用服务器阅读进度。")
        return
      }
      setNotice(
        result.message.length > 0
          ? result.message
          : "已保留本机阅读进度并重新同步。",
      )
    },
    [navigateTo, rememberLatestLocation, resolveProgressConflict],
  )

  const rtl = manifest?.format === "epub"
    ? manifest.formatData.rendition.direction === "rtl"
    : isComicReaderEngine(engine) && comicSettings.direction === "rtl"
  const readingFailed = !!chapterFailure || !!engineError || pdfOpenFailed || bookQuery.isError || manifestQuery.isError
  const toolsPaused = !engineReady || readingFailed || modalOpen || exitPhase !== "idle" || !!selection ||
    !!noteTarget || progressConflictOpen || restartPending || showEnd || guide !== null
  useEffect(() => {
    if (readingFailed || progressConflictOpen) dispatch({ type: "show-toolbars" })
  }, [dispatch, readingFailed, progressConflictOpen])
  const { hide, wake } = useMobileTools(isMobile, shell.toolbars === "visible", toolsPaused, dispatch)
  const gestures = useReaderGestures({
    enabled: isMobile && !toolsPaused,
    onRead: hide,
    onNavigate: (direction) => {
      hide()
      requestPage(rtl ? (direction === "next" ? "previous" : "next") : direction)
    },
    onToggleToolbars: () => {
      dispatch({ type: "toggle-toolbars" })
      window.requestAnimationFrame(() => {
        stageRef.current?.focus({ preventScroll: true })
      })
    },
    onPinchStart: handlePinchStart,
    onPinchMove: handlePinchMove,
    onPinchEnd: () => handlePinchEnd(true),
    onPinchCancel: () => handlePinchEnd(false),
  })

  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) {
      return
    }
    const suppressMultiTouch = (event: TouchEvent) => {
      if (event.touches.length > 1) {
        event.preventDefault()
      }
    }
    const suppressGesture = (event: Event) => {
      event.preventDefault()
    }
    stage.addEventListener("touchmove", suppressMultiTouch, { passive: false })
    stage.addEventListener("gesturestart", suppressGesture)
    stage.addEventListener("gesturechange", suppressGesture)
    return () => {
      stage.removeEventListener("touchmove", suppressMultiTouch)
      stage.removeEventListener("gesturestart", suppressGesture)
      stage.removeEventListener("gesturechange", suppressGesture)
    }
  }, [])

  const onContentInput = gestures.onContentInput
  const toggleToc = useCallback(() => {
    setBottomTocTrigger(null)
    if (tocOpen) closePanel("toc")
    else openPanel("toc")
  }, [closePanel, openPanel, tocOpen])

  useEffect(() => {
    const handleReaderKey = (event: KeyboardEvent, fromContent: boolean) => {
      // iframe 内转发的事件已由引擎在转发前 preventDefault，这里不能再按
      // defaultPrevented 跳过，否则正文里的方向键/空格永远不生效。
      if (document.querySelector("[data-reader-seek-dialog]")) return
      if (guide || showEnd || (!fromContent && event.defaultPrevented) || event.isComposing) {
        return
      }
      if (document.querySelector('[data-reader-more-menu][data-state="open"]')) {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") event.preventDefault()
        return
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "f" &&
        manifest?.readingCapabilities.canRead &&
        (engine?.capabilities.canSearch ?? false)
      ) {
        event.preventDefault()
        openPanel("search")
        return
      }
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        // Shift+方向键是键盘扩选；Shift+Space 是“上一页”，必须继续处理。
        (event.shiftKey &&
          (event.key === "ArrowLeft" ||
            event.key === "ArrowRight" ||
            event.key === "ArrowUp" ||
            event.key === "ArrowDown"))
      ) {
        return
      }
      const focusedPanel = !fromContent && event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-reader-panel]")?.dataset.readerPanel : undefined
      if (event.key === "Escape") {
        const panel: ReaderPanelId | null = focusedPanel === "toc" && tocOpen
          ? "toc" : shell.panel ?? (tocOpen ? "toc" : null)
        if (!panel && isTextInputTarget(event.target)) return
        event.preventDefault()
        if (panel) closePanel(panel)
        else handleExit()
        return
      }
      if (focusedPanel || modalOpen || isTextInputTarget(event.target)) return
      if (
        event.key === "/" &&
        (engine?.capabilities.canSearch ?? false)
      ) {
        event.preventDefault()
        openPanel("search")
        return
      }
      if (isInteractiveTarget(event.target)) {
        // 焦点常在工具栏按钮上（例如刚关闭设置面板），此时方向键/翻屏键
        // 仍应滚动正文并阻止默认行为；输入框、下拉框、滑块等保留
        // 自己的按键语义。
        const scrollDirection = readerScrollKeyDirection(event)
        if (event.key === " " || !isToolbarButtonTarget(event.target) || scrollDirection === 0) {
          return
        }
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault()
        hide()
        requestPage(rtl ? "next" : "previous")
        return
      }
      if (event.key === "ArrowRight") {
        event.preventDefault()
        hide()
        requestPage(rtl ? "previous" : "next")
        return
      }
      const direction = readerScrollKeyDirection(event)
      if (direction !== 0) {
        // 上下键/翻屏键直接滚动正文，不再落回浏览器默认行为
        //（iframe 内会移动文本插入点，这正是原先“只移动光标”的原因）。
        if (engine?.scrollBy === undefined) {
          return
        }
        event.preventDefault()
        hide()
        setNotice(null)
        const height = isEpubReaderEngine(engine) ? engine.getScrollExtent() : stageRef.current?.clientHeight ?? 0
        // 滚动模式：翻屏键按视口 86%，方向键固定 48–64px 小步长；
        // 分页模式忽略具体像素值，引擎统一折算成一页。
        const step = readerScrollKeyIsScreen(event)
          ? readerScreenScrollStep(height)
          : readerArrowScrollStep(height)
        void engine.scrollBy(direction * step).then((result) => {
          if (!result.ok && !("superseded" in result) && !result.retryable) {
            setNotice(result.reason)
          }
        })
        return
      }
      if (event.key === "f" || event.key === "F") {
        if (canFullscreen) {
          event.preventDefault()
          void toggleFullscreen()
        }
        return
      }
      if (event.key === "s" || event.key === "S") {
        event.preventDefault()
        toggleToc()
      }
    }
    const unsubscribe = isEpubReaderEngine(engine) && engineReady
      ? engine.subscribeContentInput((input) => {
          // 会话计时：iframe 内的交互不会冒泡到 window，需显式标记。
          markReadingInteraction()
          if (input.kind === "keydown") {
            const selection = input.document.getSelection()
            // 正文里存在非折叠选区（键盘扩选/拖选）时保留浏览器默认行为，
            // 不把方向键/空格解释成翻页。
            if (selection !== null && !selection.isCollapsed) {
              return
            }
            wake(input.event)
            handleReaderKey(input.event, true)
          } else if (stageRef.current !== null) {
            onContentInput(input, stageRef.current.getBoundingClientRect())
          }
        })
      : undefined
    const onWindowKeyDown = (event: KeyboardEvent) =>
      handleReaderKey(event, false)
    window.addEventListener("keydown", onWindowKeyDown)
    return () => {
      unsubscribe?.()
      window.removeEventListener("keydown", onWindowKeyDown)
    }
  }, [
    canFullscreen,
    wake,
    hide,
    guide,
    closePanel,
    engine,
    engineReady,
    onContentInput,
    handleExit,
    showEnd,
    manifest,
    markReadingInteraction,
    modalOpen,
    openPanel,
    requestPage,
    rtl,
    shell.panel,
    tocOpen,
    toggleFullscreen,
    toggleToc,
  ])

  const tocCount = manifest === null ? 0 : flattenToc(manifest.toc).length
  const engineAvailable = engine?.capabilities.canRender ?? false
  const engineReason = engine?.capabilities.unavailableReason ?? ""
  const epubActive =
    manifest !== null &&
    manifest.format === "epub" &&
    manifest.readingCapabilities.canRead &&
    engineAvailable &&
    engineError === null
  const pdfActive =
    manifest !== null &&
    manifest.format === "pdf" &&
    manifest.readingCapabilities.canRead &&
    engineAvailable &&
    engineError === null
  const comicActive =
    manifest !== null &&
    (manifest.format === "cbz" || manifest.format === "cbr") &&
    manifest.readingCapabilities.canRead &&
    engineAvailable &&
    engineError === null
  const searchFormat = !restartPending && engineReady && manifest?.readingCapabilities.canRead && engine?.capabilities.canSearch
    ? manifest.format === "pdf" ? "PDF" : (bookQuery.data?.format ?? "epub").toUpperCase()
    : null
  const chapterNavigation = useMemo(() => {
    if (!isMobile || !manifest || !tocLocation || !engineReady) return null
    const visibleId = isEpubReaderEngine(engine) ? engine.getVisibleTocId() : null
    return getChapterNavigation(manifest, tocLocation, pageCount, pdfOutline ?? undefined, visibleId)
  }, [isMobile, manifest, tocLocation, pageCount, pdfOutline, engine, engineReady])
  const ratedBook = hasActivity(book) ? book : null
  const estimate = useReaderEstimate(bookId, ratedBook?.readingActivity?.totalSeconds, ratedBook?.progress?.progressPercent ?? null,
    isMobile && !preview && !offline && !ratedBook?.finished)
  useEffect(() => {
    if (!engineReady || !isEpubReaderEngine(engine)) return
    return engine.subscribeFootnote(origin => setJumpOrigin({ engine, location: origin }))
  }, [engineReady, engine])
  const returnTo = jumpOrigin && jumpOrigin.engine === engine ? async () => {
    const ok = await navigateTo(jumpOrigin.location)
    if (ok) setJumpOrigin(current => current === jumpOrigin ? null : current)
    return ok
  } : undefined
  const panelSections = [
    "目录",
    manifest?.format === "pdf" && isPdfReaderEngine(engine) && engine.getPageCount() > 0 && "页面预览",
    !preview && "书签",
    !preview && annotations.supported && "标注",
  ].filter(Boolean).join("、")
  const mobileContinuous = isMobile && engineReady &&
    (isEpubReaderEngine(engine) ? epubSettings.pagination === "scroll"
      : isPdfReaderEngine(engine) ? effectivePdfView?.layoutMode === "continuous"
      : isComicReaderEngine(engine) && mobileComicScroll)
  const browserDocumentScrollMode: ReaderDocumentScrollMode | null =
    !isMobile || !engineReady || installed || fullscreen || readingFailed
      ? null
      : mobileContinuous
        ? "continuous"
        : isEpubReaderEngine(engine)
          ? epubSettings.pagination === "pagination" ? "page" : null
          : isPdfReaderEngine(engine)
            ? effectivePdfView !== null && ["single", "double", "book"].includes(effectivePdfView.layoutMode)
              ? "page"
              : null
            : isComicReaderEngine(engine)
              ? comicSettings.mode === "single" || comicSettings.mode === "double"
                ? "page"
                : null
              : null
  const resolveDocumentScrollTarget = useCallback(() => {
    if (engine === null) {
      return null
    }
    if (isEpubReaderEngine(engine)) {
      return engine.verticalScrollTarget()
    }
    return stageRef.current?.querySelector<HTMLElement>(".iread-pdf__viewport, .iread-comic-reader") ?? null
  }, [engine])
  useReaderDocumentScroll({
    active: browserDocumentScrollMode !== null,
    mode: browserDocumentScrollMode,
    engine,
    resolveTarget: resolveDocumentScrollTarget,
    spacerRef: documentScrollSpacerRef,
    pageSwipeEnabled: !toolsPaused,
    onPageSwipe: advanceSwipePage,
  })
  useEffect(() => {
    if (!isEpubReaderEngine(engine)) {
      return
    }
    engine.setBrowserDocumentScroll(browserDocumentScrollMode !== null)
  }, [browserDocumentScrollMode, engine])
  const activeNotice = (offline ? notice ?? progressSyncMessage : progressSyncMessage ?? notice) ??
    (fontUnavailable && shell.toolbars === "visible" ? "部分自定义字体暂不可用，已使用备用字体。" : null)
  const restartBodyError = bookQuery.isError || manifestQuery.isError || manifest?.readingCapabilities.canRead === false ||
    engineError !== null || chapterFailure !== null || pdfOpenFailed

  return (
    <TooltipProvider delayDuration={0}>
      <>
        <main
        className="iread-reader-shell"
        data-toolbars={shell.toolbars}
        data-reader-mini-space={miniSpace || undefined}
        data-reader-mobile={isMobile || undefined}
        data-reader-comic-scroll={mobileComicScroll || undefined}
        data-reader-continuous={mobileContinuous || undefined}
        data-browser-continuous={mobileContinuous && !installed && !fullscreen || undefined}
        data-browser-document-scroll={browserDocumentScrollMode ?? undefined}
        data-installed-reader={installed && isMobile || undefined}
        data-panel={shell.panel ?? (tocOpen ? "toc" : "none")}
        data-reader-toc-docked={dockedToc || undefined}
        data-reader-settings-pending={settingsPending ? "" : undefined}
        data-reader-engine-ready={engineReady ? "" : undefined}
        data-reader-restart-pending={restartPending ? "" : undefined}
        data-reader-preview={preview ? "" : undefined}
        data-reader-offline={offline ? "" : undefined}
        aria-labelledby="reader-title"
      >
        {cacheRuntime && new URLSearchParams(window.location.search).get("diagnostics") === "1" &&
          <ReaderDiagnostics cache={cacheRuntime} engine={engine} />}
        <ReaderFullscreenGuide message={guide} close={() => setGuide(null)} />
        <ReaderTopToolbar
          comicNotes={!preview && comicActive && annotations.supported ? {
            pages: comicPages, pending: annotations.busy || annotations.pending || !!annotations.error || !canNavigate,
            open: page => {
              const target = manifest && pageLocationForManifest(manifest, page, location, currentDocumentInfo)
              if (!target || target.locatorType !== "comic-page") return
              const item = items.find(row => row.location.locatorType === "comic-page" && row.location.locatorPayload.page === page)
              setNoteTarget({ item, version: activeFileVersion,
                selection: { location: target, rects: [], quote: `第 ${page} 页`, left: 0, top: 0 } })
            },
          } : undefined}
          visible={shell.toolbars === "visible"}
          title={documentPreview ? title : preview ? `试读 · ${title}` : offline ? `离线 · ${title}` : title}
          book={bookQuery.data ?? null}
          format={book?.format ?? format}
          manifest={manifest}
          manifestPending={manifestPending}
          exitLabel={exitLabel}
          exitPending={exitPhase === "saving" || exitPhase === "leaving"}
          onExit={handleExit}
          onOpenToc={toggleToc}
          tocOpen={tocOpen}
          onOpenSettings={readOnlyTools ? undefined : () => {
            if (shell.panel === "settings") closePanel("settings")
            else openPanel("settings")
          }}
          settingsOpen={shell.panel === "settings"}
          tocOnly={preview}
          searchFormat={searchFormat}
          onOpenSearch={() => openPanel("search")}
          onReturnToLocation={isMobile ? undefined : returnTo}
          tocTriggerRef={tocTriggerRef}
          settingsTriggerRef={settingsTriggerRef}
          searchTriggerRef={searchTriggerRef}
          fullscreenHelp={fullscreenHelp}
          canFullscreen={canFullscreen}
          fullscreen={fullscreen}
          onToggleFullscreen={() => {
            void toggleFullscreen()
          }}
        />

        <div className="iread-reader-shell__content">
          {mobileContinuous && isEpubReaderEngine(engine) && epubSettings.background &&
            <svg className="iread-reader-paper" aria-hidden="true" width="100%" height="100%">
              <rect width="100%" height="100%" fill={epubSettings.background} />
            </svg>}
          <ReaderPanelFrame
            kind="toc"
            open={tocOpen}
            mobile={!sidebars}
            sidebar={sidebars ? "left" : undefined}
            pin={sidebars ? { pinned, onToggle: togglePin } : undefined}
            title="阅读导航"
            description={"查看本书" + panelSections + "。"}
            restoreFocusRef={bottomTocTrigger && !sidebars ? { current: bottomTocTrigger } : tocTriggerRef}
            closeFocusRef={tocCloseFocusRef}
            onOpenChange={(open) => open ? openPanel("toc") : closePanel("toc")}
          >
            <ReaderTocPanel
              key={`${bookId}:${manifest?.fileVersion ?? ""}`}
              bookId={bookId}
              tocOnly={preview}
              manifest={manifest}
              open={tocOpen}
              manifestPending={manifestPending}
              manifestError={manifestQuery.error}
              location={location}
              tocLocation={tocLocation}
              epubHostRef={epubHostRef}
              engineReady={engineReady && chapterFailure === null}
              onRetryManifest={() => {
                if (documentPreview) documentPreview.refresh()
                else void manifestQuery.refetch()
              }}
              onSelectTocItem={selectTocItem}
              pdfOutline={pdfOutline}
              pdfOutlinePending={
                manifest?.format === "pdf" &&
                manifest.readingCapabilities.canRead &&
                pdfOutline === null &&
                pdfOutlineError === null &&
                engineError === null
              }
              pdfOutlineError={pdfOutlineError}
              chapterFavorites={preview ? undefined : favorites}
              onSelectPdfOutlineTarget={(destination) => selectPdfPage(destination.page, destination)}
              pdfEngine={isPdfReaderEngine(engine) ? engine : null}
              onSelectPdfPage={selectPdfPage}
              fallbackRange={manifest && engineReady && engineAvailable && manifest.readingCapabilities.canRead
                ? <ReaderFormatRange manifest={manifest} engine={engine} location={location}
                    fetchBookResource={fetchBookResource} onNavigate={navigateFromToc} />
                : null}
              offlineBook={offlineBook}
              bookmarks={bookmarks}
              bookmarksPending={
                (bookmarksQuery.isPending && activeFileVersion !== null) ||
                (previousFileVersion !== null && oldBookmarksQuery.isPending)
              }
              bookmarksError={bookmarksQuery.error ?? oldBookmarksQuery.error}
              bookmarksNextPage={bookmarksQuery.hasNextPage ?? false}
              bookmarksFetchingNext={bookmarksQuery.isFetchingNextPage}
              onRetryBookmarks={() => {
                void bookmarksQuery.refetch()
              }}
              onLoadMoreBookmarks={() => {
                void bookmarksQuery.fetchNextPage()
              }}
              onJumpToBookmark={navigateFromToc}
              annotations={!preview && annotations.supported ? <ReaderAnnotationsPanel bookId={bookId} pack={offlineBook} comic={comicActive}
                writeError={annotations.writeError} notice={notice}
                busy={annotations.busy}
                onEditNote={item => setNoteTarget({ item, version: activeFileVersion })}
                onRemove={(item, field) => {
                  void annotations.change({ item, field, value: false })
                    .then(() => setNotice(annotationMessage(field, false)), reportAnnotationFailure)
                }}
                onGoTo={item => navigateFromToc(item.location, item)}
              /> : undefined}
            />
          </ReaderPanelFrame>

          <div
            className="iread-reader-shell__stage"
            ref={stageRef}
            tabIndex={-1}
            inert={restartPending && !restartBodyError}
            onPointerDown={gestures.onPointerDown}
            onPointerMove={gestures.onPointerMove}
            onPointerUp={gestures.onPointerUp}
            onPointerCancel={gestures.onPointerCancel}
            onClickCapture={gestures.onClickCapture}
            onWheel={hide}
          >
            <div
              className="iread-reader-shell__surface"
              ref={surfaceRef}
              data-reader-surface
              data-reader-surface-format={manifest?.format ?? format ?? undefined}
            >
              <ReaderSurface
                format={format}
                bookError={bookQuery.isError ? bookQuery.error : null}
                onRetryBook={() => {
                  void bookQuery.refetch()
                }}
                onRetryManifest={() => {
                  if (documentPreview) documentPreview.refresh()
                  else void manifestQuery.refetch()
                }}
                onBack={goBack}
                exitLabel={exitLabel}
                staleProgress={staleProgress}
                progressError={manifest !== null ? progressError : null}
                manifestPending={manifestPending}
                manifestError={manifestQuery.error}
                manifest={manifest}
                tocCount={tocCount}
                location={location}
                engineAvailable={engineAvailable}
                engineReason={engineReason}
                epubHostRef={epubHostRef}
                epubActive={epubActive}
                pdfHostRef={pdfHostRef}
                pdfActive={pdfActive}
                comicHostRef={comicHostRef}
                comicActive={comicActive}
                engineError={engineError?.message ?? null}
                engineRetryable={engineError?.retryable ?? false}
                onRetryEngine={() => {
                  documentPreview?.refresh()
                  setEngineError(null)
                  setNotice(null)
                  setEngineMountNonce((current) => current + 1)
                }}
                chapterFailure={chapterFailure}
                chapterRetrying={chapterRetrying}
                onRetryChapter={retryChapter}
              />
            </div>
          </div>

          {mobileContinuous && <ReaderScrollbar
            label={isEpubReaderEngine(engine) ? "本章滚动进度" : "文档滚动进度"}
            ink={isEpubReaderEngine(engine) ? epubSettings.textColor : null}
            paper={isEpubReaderEngine(engine) ? epubSettings.background : null}
            paused={toolsPaused}
            resolve={() => isEpubReaderEngine(engine) ? engine.verticalScrollTarget()
              : stageRef.current?.querySelector<HTMLElement>(".iread-pdf__viewport, .iread-comic-reader") ?? null}
            seek={isEpubReaderEngine(engine) ? (_, top) => engine.seekVerticalOffset(top) : undefined}
            onRead={hide}
          />}
          <ReaderPanelFrame
            kind="settings"
            open={shell.panel === "settings"}
            mobile={!sidebars}
            sidebar={sidebars ? "right" : undefined}
            title="阅读设置"
            description="调整当前图书的显示方式。"
            restoreFocusRef={settingsTriggerRef}
            onOpenChange={(open) => open ? openPanel("settings") : closePanel("settings")}
          >
            <ReaderSettingsPanel
              bookId={bookId}
              fileVersion={activeFileVersion}
              format={manifest?.format ?? format}
              profile={readerProfile}
              enabled={manifest !== null}
              customFontsAvailable={customFontsAvailable}
              epubWidthCapped={epubWidthCapped}
              pending={settingsDraftValues}
              onPendingChange={settingsDraft.change}
              autoSave={settingsDraft}
            />
          </ReaderPanelFrame>
        </div>

        {!preview && annotations.supported && !modalOpen ? (
          <ReaderSelectionTools offline={offline} bookId={bookId} key={activeFileVersion} selection={selection} annotations={items}
            busy={annotations.busy} onNotice={setNotice}
            onEditNote={(current, item) => setNoteTarget({ item, selection: selectionWithSection(current), version: activeFileVersion })}
            onToggle={(current, field, item, color) => {
              const value = !!color || !item?.[field]
              void annotations.change(item ? { item, field, value, color } : { selection: selectionWithSection(current), field, value, color })
                .then(() => setNotice(annotationMessage(field, value)), reportAnnotationFailure)
            }}
          />
        ) : null}
        {showEnd && <EndOfBook id={bookId}
          series={bookQuery.data && "series" in bookQuery.data && typeof bookQuery.data.series === "string" ? bookQuery.data.series : undefined}
          close={() => setShowEnd(false)} leave={handleExit} save={async () => {
            const target = latestLocationRef.current ?? location
            if (!target) return false
            const outcome = await saveProgressNow(target)
            if (outcome.status === "saved") return true
            if (outcome.status === "conflict") openProgressConflict()
            setNotice(outcome.message || "保存进度失败，仍留在当前书籍。")
            return false
          }} />}
        {noteTarget && noteTarget.version === activeFileVersion ? <ReadingNoteDialog
          note={noteTarget.item?.note ?? ""} excerpt={noteTarget.selection?.quote ?? noteTarget.item?.quote ?? ""}
          clearOnly={noteTarget.item?.available === false} onClose={() => setNoteTarget(null)} onSave={async note => {
            if (noteTarget.selection && (note.trim() || !noteTarget.item)) {
              await annotations.change({ selection: noteTarget.selection, note })
            } else if (noteTarget.item) {
              await annotations.change({ item: noteTarget.item, note })
            }
            setNotice(offline ? "已保存在本机，联网后可在已下载中同步。" : note.trim() ? "笔记已保存。" : "笔记已清空。")
          }} /> : null}

        {restartPending ? (
          <div className="iread-reader-shell__notice iread-reader-restart">
            <span role={restart.error ? "alert" : "status"}>
              {restart.error ?? (restartBodyError ? "未能打开重读起点，仍保留原进度。" :
                restart.sending ? "正在确认重读起点…" : "正在从头打开…")}
            </span>
            {restart.error ? <>
              {restart.canRetry ? <Button type="button" size="sm" variant="outline" onClick={restart.retry}>重试重读</Button> : null}
              <Button type="button" size="sm" variant="ghost" onClick={goBack}>{exitLabel}</Button>
            </> : null}
          </div>
        ) : annotations.error || annotationError ? (
          <div role="alert" className="iread-reader-shell__notice">
            暂时无法读取标注。
            <Button size="sm" variant="outline" onClick={() => {
              if (annotationError) openedAnnotation.current = null
              setNotice(null)
              annotations.retry()
            }}>重试标注</Button>
          </div>
        ) : activeNotice === null ? null : (
          <div
            className="iread-reader-shell__notice"
            role="status"
            aria-live="polite"
          >
            {activeNotice}
          </div>
        )}

        <ReaderBottomToolbar
          key={bookId}
          mini={mini}
          navigation={{
            manifest, outline: pdfOutline ?? undefined, chapters: chapterNavigation, estimate,
            seek: seekPercent, returnTo,
            openToc: trigger => { setBottomTocTrigger(trigger); openPanel("toc") },
            chapter: direction => {
              const target = chapterNavigation?.[direction]
              const destination = direction === "next" ? chapterNavigation?.nextDestination : chapterNavigation?.previousDestination
              return target ? navigateTo(target, undefined, true, undefined,
                target.locatorType === "epub-anchor" ? true : destination) : Promise.resolve(false)
            },
          }}
          visible={shell.toolbars === "visible"}
          mobile={isMobile}
          format={format}
          location={location}
          pageCount={pageCount}
          canNavigate={canNavigate}
          engineReady={engineReady}
          failed={(format === "pdf" && pdfOpenFailed) || (bookQuery.isError && manifest === null) || manifestQuery.isError || engineError !== null || manifest?.readingCapabilities.canRead === false}
          navigationUnavailableReason={navigationUnavailableReason}
          onPreviousPage={() => { hide(); requestPage("previous") }}
          onNextPage={() => { hide(); requestPage("next") }}
          onSeekPercent={seekPercent}
          onJumpToPage={page => jumpToPage(page, isMobile)}
          stageRef={stageRef}
          pdfView={effectivePdfView}
          onPdfZoomIn={() => stepPdfZoom(1.15)}
          onPdfZoomOut={() => stepPdfZoom(1 / 1.15)}
          zoomLabel={
            effectivePdfView === null
              ? `${Math.round(readerZoom * 100)}%`
              : effectivePdfView.zoomMode === "manual"
                ? `${Math.round(effectivePdfView.manualScale * 100)}%`
                : "自动"
          }
          zoomAvailable={
            format === "pdf" ||
            format === "cbz" ||
            format === "cbr" ||
            (format === "epub" &&
              (epubSettings.pagination ?? "pagination") === "pagination")
          }
          onZoomIn={() =>
            format === "pdf" ? stepPdfZoom(1.15) : stepReaderZoom(1.25)
          }
          onZoomOut={() =>
            format === "pdf" ? stepPdfZoom(1 / 1.15) : stepReaderZoom(0.8)
          }
          onResetZoom={resetReaderZoom}
          onPdfFitWidth={() => {
            void updatePdfView({ zoomMode: "fit-width" })
          }}
          onPdfFitPage={() => {
            void updatePdfView({ zoomMode: "fit-page" })
          }}
          onPdfRotate={rotatePdf}
          onPdfCycleLayout={cyclePdfLayout}
          onPdfSetLayout={(layout) => {
            void updatePdfView({ layoutMode: layout })
          }}
        />

        <ReaderPanelFrame
          kind="search"
          open={searchOpen}
          mobile={!sidebars}
          title={searchFormat ? `搜索 ${searchFormat} 内容` : "搜索正文"}
          description="搜索全书正文，选择结果查看原文。"
          restoreFocusRef={searchTriggerRef}
          closeFocusRef={searchCloseFocusRef}
          onOpenChange={(open) => open ? openPanel("search") : closePanel("search")}
        >
          {isPdfReaderEngine(engine) ? (
            <ReaderPdfSearchPanel
              engine={engine}
              onJump={origin => setJumpOrigin({ engine, location: origin })}
            />
          ) : isEpubReaderEngine(engine) ? (
            <ReaderEpubSearchPanel format={searchFormat ?? "EPUB"} engine={engine} onJump={match => {
              const request = startNavigation("search")
              void navigateTo(match.location, request, true).then(ok => {
                if (ok) finishNavigation(request)
              })
            }} />
          ) : (
            <p className="iread-reader-panel__status" role="status">
              当前格式不支持正文搜索。
            </p>
          )}
        </ReaderPanelFrame>

        <AlertDialog
          open={progressConflictOpen && !restartPending}
          onOpenChange={(open) => {
            if (!open) {
              dismissProgressConflict()
            }
          }}
        >
          <AlertDialogContent data-reader-alert>
            <AlertDialogHeader>
              <AlertDialogTitle>阅读进度冲突</AlertDialogTitle>
              <AlertDialogDescription>
                {progressConflict?.message ??
                  "服务器上的阅读进度已在别处更新，未自动覆盖。"}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="iread-reader-shell__conflict">
              <p>
                本机位置：{progressPositionLabel(location)}
              </p>
              <p>
                服务器位置：
                {progressConflict?.currentRevision === null ? "无位置，将在采用前核对清空状态。" : progressPositionLabel(progressConflict?.current ?? null)}
              </p>
              {progressConflict?.currentRevision === null ||
              progressConflict?.currentRevision === undefined ? null : (
                <p>服务器 revision：{progressConflict.currentRevision}</p>
              )}
              {progressConflictMessage === null ? null : (
                <p role="alert" className="iread-reader-shell__jump-error">
                  {progressConflictMessage}
                </p>
              )}
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel
                disabled={progressConflictBusy}
                onClick={() => {
                  dismissProgressConflict()
                }}
              >
                稍后处理
              </AlertDialogCancel>
              <Button
                type="button"
                variant="outline"
                disabled={progressConflictBusy}
                onClick={() => {
                  void handleProgressConflictChoice("use-server")
                }}
              >
                {progressConflictBusy ? "正在处理…" : "采用服务器位置"}
              </Button>
              <AlertDialogAction
                disabled={progressConflictBusy}
                onClick={(event) => {
                  event.preventDefault()
                  void handleProgressConflictChoice("keep-local")
                }}
              >
                保留本机位置
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog
          open={exitPhase === "local-only"}
          onOpenChange={(open) => {
            if (!open) {
              exitStartedRef.current = false
              setExitPhase("idle")
              setExitMessage(null)
            }
          }}
        >
          <AlertDialogContent data-reader-alert>
            <AlertDialogHeader>
              <AlertDialogTitle>阅读位置尚未同步</AlertDialogTitle>
              <AlertDialogDescription>
                {exitMessage ??
                  "未能确认服务器同步；本机快照已尽力保留当前位置。"}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                onClick={() => {
                  exitStartedRef.current = false
                  setExitPhase("idle")
                  setExitMessage(null)
                }}
              >
                留在阅读器
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setExitPhase("leaving")
                  goBack()
                }}
              >
                仍然退出
              </AlertDialogAction>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void attemptSave()
                }}
              >
                重试保存
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        </main>
        {browserDocumentScrollMode !== null && (
          <div
            ref={documentScrollSpacerRef}
            className="iread-reader-document-scroll"
            data-reader-document-scroll={browserDocumentScrollMode}
            aria-hidden="true"
          />
        )}
      </>
    </TooltipProvider>
  )
}
