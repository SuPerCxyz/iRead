import { useQuery } from "@tanstack/react-query"
import { ListTree, Maximize, Minimize } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ScrollArea } from "@/components/ui/scroll-area"
import { QueryError } from "@/features/library/components/query-error"
import type { DocumentSession, DocumentPosition } from "@/features/library/document-position"
import {
  fetchDocumentTextExcerpt, fetchDocumentTextWindow,
  type DocumentTextTarget, type DocumentTextWindow, type TextPreview,
} from "@/features/library/document-preview"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { useReaderSidebars } from "./use-reader-panels"
import { ApiError } from "@/lib/api"
import { createReaderCacheRuntime } from "../session/reader-cache-runtime"
import { INITIAL_READER_SHELL_STATE, readerShellReducer } from "../session/reader-session"
import { ReaderScrollbar } from "./reader-scrollbar"
import { useMobileReader, useMobileTools } from "./use-mobile-tools"
import { useReaderGestures } from "./use-reader-gestures"
import { useReaderFullscreen } from "./use-reader-fullscreen"
import { ReaderFullscreenGuide } from "./reader-fullscreen-guide"
import { ReaderPanelFrame } from "./reader-panel"
import { ReadingRangePanel } from "./reading-range-panel"
import { sourceLineAtViewport, sourceLineOffsets, textOffsetRect } from "./text-source-lines"

const retainedWindows = 3
const readingInset = 16

type LinePosition = Extract<DocumentPosition, { kind: "line" }>
type WindowMove = "prepend" | "append" | "jump"
type ScrollPlan = { chunk: number; top: number } | { chunk: number; line: number; offset?: number; focus?: boolean; fractional?: boolean }

function readingViewportTop(toolbar: HTMLElement | null): number {
  if (!toolbar) return readingInset
  const inset = Number.parseFloat(getComputedStyle(toolbar).top)
  return (Number.isFinite(inset) ? inset : 0) + toolbar.getBoundingClientRect().height + readingInset
}

function sourceBlocks(element: HTMLElement) {
  return element.querySelectorAll<HTMLElement>("[data-source-first-line]")
}

function windowElement(content: HTMLElement, chunk: number) {
  return content.querySelector<HTMLElement>(`[data-document-window="${chunk}"]`)
}

function codeSource(element: HTMLElement) {
  const start = Number(element.dataset.sourceTextLine)
  const text = element.querySelector("code")?.firstChild
  return Number.isFinite(start) && start > 0 && text instanceof Text
    ? { start, text, offsets: sourceLineOffsets(text.data) } : null
}

function sourceLineAt(element: HTMLElement, chunk: DocumentTextWindow, top: number, plain: boolean, exact: boolean) {
  if (plain) {
    const text = element.firstChild
    if (text instanceof Text) {
      const local = sourceLineAtViewport(text, sourceLineOffsets(chunk.content), top)
      if (local !== null) return Math.min(chunk.lastLine, chunk.firstLine + local - 1)
    }
  }
  let closest: HTMLElement | null = null
  for (const block of sourceBlocks(element)) {
    if (block.getBoundingClientRect().top > top) {
      closest ??= block
      break
    }
    closest = block
  }
  if (closest) {
    const first = Number(closest.dataset.sourceFirstLine)
    if (!exact && first >= chunk.firstLine) return first
    const code = codeSource(closest)
    const local = code && sourceLineAtViewport(code.text, code.offsets, top)
    if (code && local !== null) return Math.min(chunk.lastLine, Math.max(chunk.firstLine, code.start + local - 1))
    return Math.max(chunk.firstLine, first)
  }
  return chunk.firstLine
}

function sourceLineTop(element: HTMLElement, chunk: DocumentTextWindow, line: number, plain: boolean) {
  if (plain) {
    const text = element.firstChild
    const offset = sourceLineOffsets(chunk.content)[line - chunk.firstLine]
    if (text instanceof Text && offset !== undefined) return textOffsetRect(text, offset).top
  }
  let closest: HTMLElement | null = null
  let span = Infinity
  for (const block of sourceBlocks(element)) {
    const first = Number(block.dataset.sourceFirstLine)
    const last = Number(block.dataset.sourceLastLine)
    if (first > line) {
      if (span === Infinity) closest = block
      break
    }
    if (line <= last && last - first <= span) {
      closest = block
      span = last - first
    } else if (span === Infinity) closest = block
  }
  const code = closest && codeSource(closest)
  const offset = code?.offsets[line - (code?.start ?? 0)]
  if (code && offset !== undefined) return textOffsetRect(code.text, offset).top
  return (closest ?? element).getBoundingClientRect().top
}

export function DocumentTextReader({ preview, refresh, session }: { session: DocumentSession; preview: TextPreview; refresh: () => void }) {
  const plain = preview.kind === "text"
  const [saved] = useState(() => {
    const position = session.initial
    return position?.kind === "line" ? position : null
  })
  const [cache] = useState(() => createReaderCacheRuntime({ bookId: preview.bookId, fileVersion: preview.fileVersion }))
  const initial = useQuery({
    queryKey: ["document-window", preview.bookId, preview.fileVersion, saved?.chunk, saved?.line],
    queryFn: async ({ signal }) => {
      if (saved && saved.chunk < 0) return fetchDocumentTextWindow(preview, cache, { mode: "line", number: saved.line }, signal)
      try {
        const window = await fetchDocumentTextWindow(preview, cache, { mode: "chunk", number: saved?.chunk ?? 0 }, signal)
        if (!saved || saved.line >= window.firstLine && saved.line <= window.lastLine) return window
      } catch (error) {
        if (!saved || !(error instanceof ApiError) || error.code !== "document_position_invalid") throw error
      }
      return fetchDocumentTextWindow(preview, cache, { mode: "line", number: saved.line }, signal)
    },
    networkMode: "always",
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  })
  const [opened, setOpened] = useState<DocumentTextWindow[] | null>(null)
  const windows = useMemo(() => opened ?? (initial.data ? [initial.data] : []), [initial.data, opened])
  const [failure, setFailure] = useState<{ error: unknown; target: DocumentTextTarget; move: WindowMove; plan?: ScrollPlan } | null>(null)
  const [pending, setPending] = useState(false)
  const sidebars = useReaderSidebars()
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [jumped, setJumped] = useState<number | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeFocusRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const mobile = useMobileReader()
  const [guide, setGuide] = useState<string | null>(null)
  const { fullscreen, fullscreenHelp, canFullscreen, toggleFullscreen } = useReaderFullscreen(mobile, setGuide)
  const [tools, dispatch] = useReducer(readerShellReducer, INITIAL_READER_SHELL_STATE)
  const paused = !windows.length || open || !!failure || guide !== null
  const visible = !mobile || tools.toolbars === "visible" || paused
  const { hide } = useMobileTools(mobile, visible, paused, dispatch)
  const gestures = useReaderGestures({
    enabled: mobile && !paused, tapAnywhere: true,
    onRead: hide,
    onNavigate: hide,
    onToggleToolbars: () => dispatch({ type: "toggle-toolbars" }),
  })
  const openPosition = useRef<number | null>(null)
  const deferredJump = useRef<number | null>(null)
  const navigation = useRef<AbortController | null>(null)
  const prefetch = useRef<{ chunk: number; timer: number; controller: AbortController } | null>(null)
  const mounted = useRef({ generation: 0 })
  const frame = useRef(0)
  const scrollPlan = useRef<ScrollPlan | null>(null)
  const restored = useRef(false)
  const lastScroll = useRef(0)
  useLoginOnAuthError(initial.error ?? failure?.error)

  const cancelPrefetch = useCallback(() => {
    if (!prefetch.current) return
    window.clearTimeout(prefetch.current.timer)
    prefetch.current.controller.abort()
    prefetch.current = null
  }, [])

  useEffect(() => {
    const lifecycle = mounted.current
    const owner = ++lifecycle.generation
    return () => {
      navigation.current?.abort()
      cancelPrefetch()
      window.cancelAnimationFrame(frame.current)
      queueMicrotask(() => {
        if (lifecycle.generation === owner) cache.dispose()
      })
    }
  }, [cache, cancelPrefetch])

  const schedulePrefetch = useCallback((chunk: DocumentTextWindow, direction: 1 | -1) => {
    const next = chunk.chunk + direction
    if (prefetch.current?.chunk === next) return
    cancelPrefetch()
    if (next < 0 || next >= chunk.chunks) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetchDocumentTextWindow(preview, cache, { mode: "chunk", number: next }, controller.signal, "prefetch").catch(() => undefined)
    }, 120)
    prefetch.current = { chunk: next, timer, controller }
  }, [cache, cancelPrefetch, preview])

  const visiblePosition = useCallback((exact = true): LinePosition | null => {
    const content = contentRef.current
    if (!content) return null
    const top = readingViewportTop(toolbarRef.current)
    for (const chunk of windows) {
      const element = windowElement(content, chunk.chunk)
      if (!element || chunk.lines === 0) continue
      const box = element.getBoundingClientRect()
      if (box.bottom <= top && chunk !== windows.at(-1)) continue
      if (box.top > window.innerHeight) break
      const line = sourceLineAt(element, chunk, top, plain, exact)
      const offset = Math.max(0, Math.min(1, (top - box.top) / Math.max(1, box.height)))
      return { kind: "line", line, chunk: chunk.chunk, offset }
    }
    return null
  }, [plain, windows])

  const saveVisible = useCallback(() => {
    if (!restored.current) return null
    const position = visiblePosition()
    if (position) session.save(position)
    return position
  }, [session, visiblePosition])

  const request = useCallback(async (target: DocumentTextTarget, move: WindowMove, restorePlan?: ScrollPlan) => {
    if (navigation.current && move !== "jump") return
    navigation.current?.abort()
    if (target.mode === "line" || prefetch.current?.chunk !== target.number) cancelPrefetch()
    const controller = new AbortController()
    navigation.current = controller
    setPending(true)
    setFailure(null)
    try {
      const result = await fetchDocumentTextWindow(preview, cache, target, controller.signal)
      if (controller.signal.aborted) return
      if (move === "jump") {
        const line = target.mode === "line" ? target.number : result.firstLine
        scrollPlan.current = restorePlan ?? { chunk: result.chunk, line, focus: true }
        setJumped(restorePlan ? null : line)
        setOpened([result])
      } else {
        const visible = visiblePosition()
        const content = contentRef.current
        const anchor = visible && content ? windowElement(content, visible.chunk) : null
        const existing = windows.filter(chunk => chunk.chunk !== result.chunk)
        const next = move === "append" ? [...existing, result].slice(-retainedWindows) : [result, ...existing].slice(0, retainedWindows)
        if (visible && !next.some(chunk => chunk.chunk === visible.chunk)) return
        if (restorePlan) scrollPlan.current = restorePlan
        else if (anchor && visible) scrollPlan.current = { chunk: visible.chunk, top: anchor.getBoundingClientRect().top }
        setOpened(next)
      }
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error, target, move, plan: restorePlan })
    } finally {
      if (navigation.current === controller) {
        navigation.current = null
        setPending(false)
      }
    }
  }, [cache, cancelPrefetch, preview, visiblePosition, windows])

  useLayoutEffect(() => {
    const content = contentRef.current
    const first = windows[0]
    if (!content || !first) return
    const beginning = !restored.current
    const plan = scrollPlan.current ?? (beginning && saved
      ? { chunk: first.chunk, line: saved.line, offset: first.chunk === saved.chunk ? saved.offset : undefined }
      : null)
    const element = plan && windowElement(content, plan.chunk)
    const chunk = plan && windows.find(item => item.chunk === plan.chunk)
    if (plan && (!element || !chunk)) return
    if (element && chunk && plan) {
      if ("top" in plan) window.scrollBy({ top: element.getBoundingClientRect().top - plan.top, behavior: "instant" })
      else {
        if (plan.focus) content.focus({ preventScroll: true })
        const box = element.getBoundingClientRect()
        const destination = plan.offset !== undefined && (plan.fractional || !plain || chunk.firstLine === chunk.lastLine)
          ? box.top + plan.offset * box.height : sourceLineTop(element, chunk, plan.line, plain) ?? box.top
        const delta = destination - readingViewportTop(toolbarRef.current)
        const start = window.scrollY
        window.scrollBy({ top: delta, behavior: "instant" })
        // 目标在窗口末端时，先补齐下一段，再把目标行放到工具栏下方。
        if (window.scrollY < start + delta - 1 && chunk === windows.at(-1) && chunk.chunk + 1 < chunk.chunks) {
          void request({ mode: "chunk", number: chunk.chunk + 1 }, "append", plan)
        }
      }
    }
    restored.current = true
    scrollPlan.current = null
    lastScroll.current = window.scrollY
    const current = saveVisible()
    schedulePrefetch(windows.find(item => item.chunk === current?.chunk) ?? first, 1)
  }, [plain, request, saved, saveVisible, schedulePrefetch, windows])

  useEffect(() => {
    if (!windows.length) return
    const onScroll = () => {
      window.cancelAnimationFrame(frame.current)
      frame.current = window.requestAnimationFrame(() => {
        const y = window.scrollY
        if (y === lastScroll.current) return
        const direction = y > lastScroll.current ? 1 : -1
        lastScroll.current = y
        const position = saveVisible()
        const active = windows.find(chunk => chunk.chunk === position?.chunk)
        if (active) schedulePrefetch(active, direction)
        if (navigation.current || failure) return
        const edge = direction > 0 ? windows.at(-1) : windows[0]
        const content = contentRef.current
        if (!edge || !content) return
        const part = windowElement(content, edge.chunk)?.getBoundingClientRect()
        if (!part) return
        const next = edge.chunk + direction
        const near = direction > 0 ? part.bottom <= window.innerHeight + 72 : part.top >= -72
        if (near && next >= 0 && next < edge.chunks) void request({ mode: "chunk", number: next }, direction > 0 ? "append" : "prepend")
      })
    }
    window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("pagehide", saveVisible)
    return () => {
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("pagehide", saveVisible)
      window.cancelAnimationFrame(frame.current)
    }
  }, [failure, request, saveVisible, schedulePrefetch, windows])

  const load = useCallback(async (line: number, signal: AbortSignal) => ({
    kind: "text" as const, ...await fetchDocumentTextExcerpt(preview, line, signal),
  }), [preview])
  const changeOpen = (next: boolean) => {
    if (next) openPosition.current = visiblePosition(false)?.line ?? null
    else {
      setPinned(false)
      if (sidebars) triggerRef.current?.focus({ preventScroll: true })
    }
    setOpen(next)
  }
  const jump = (line: number) => {
    if (!sidebars) {
      deferredJump.current = line
      closeFocusRef.current = contentRef.current
      setOpen(false)
      return
    }
    if (!pinned) setOpen(false)
    void request({ mode: "line", number: line }, "jump")
  }

  const measureText = useCallback(() => {
    const first = windows[0]
    const last = windows.at(-1)
    if (!first || !last) return { visible: 1, value: 0 }
    const root = document.documentElement
    const position = visiblePosition(false)
    const atEnd = last.chunk + 1 === last.chunks && root.scrollHeight - window.innerHeight - window.scrollY < 2
    // 同一原文行可能跨越多个分段，不能用行号单独推算进度。
    const visible = windows.length / first.chunks * Math.min(1, window.innerHeight / root.scrollHeight)
    const at = position ? position.chunk + position.offset : first.chunk
    return { visible, value: atEnd ? 1 : at / first.chunks }
  }, [visiblePosition, windows])

  if (initial.isError) return <QueryError title="无法打开文档内容" error={initial.error} onRetry={() => {
    refresh()
    void initial.refetch()
  }} />
  if (windows.length === 0) return <p role="status">正在打开文档…</p>
  const first = windows[0]
  const last = windows.at(-1) ?? first
  const range = (
    <ScrollArea className="iread-reader-panel__scroll">
      {open ? <ReadingRangePanel bookId={preview.bookId} version={preview.fileVersion} unit="line" total={first.lines}
        load={load} onJump={jump} getCurrentPosition={sidebars ? () => visiblePosition(false)?.line ?? null : () => openPosition.current} /> : null}
    </ScrollArea>
  )

  return (
    <div className="iread-document-preview__text" data-reader-mobile={mobile || undefined} onKeyDown={event => {
      if (sidebars && open && !event.defaultPrevented && event.key === "Escape") {
        event.preventDefault()
        changeOpen(false)
      }
    }}>
      {mobile && <ReaderScrollbar label="文档滚动进度" paused={paused} onRead={hide}
        resolve={() => document.documentElement}
        windowed={first.chunks > windows.length ? {
          measure: measureText,
          jump: value => {
            const at = value * first.chunks
            const chunk = Math.min(first.chunks - 1, Math.floor(at))
            void request({ mode: "chunk", number: chunk }, "jump", { chunk, offset: at - chunk, line: 1, fractional: true })
          },
        } : undefined} />}
      <ReaderFullscreenGuide message={guide} close={() => setGuide(null)} />
      <div className="iread-document-preview__text-toolbar" ref={toolbarRef} data-reader-toolbar
        data-toolbars={visible ? "visible" : "hidden"} inert={!visible} aria-hidden={!visible}>
        {(fullscreen || (mobile && canFullscreen)) && <Button variant="ghost" size="icon-sm" onClick={() => void toggleFullscreen()}
          aria-label={fullscreenHelp ? "全屏说明" : fullscreen ? "退出全屏" : "进入全屏"}>
          {fullscreen ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
        </Button>}
        <Button ref={triggerRef} type="button" variant="ghost" size="sm" aria-expanded={open} onClick={() => changeOpen(!open)}>
          <ListTree aria-hidden="true" />目录
        </Button>
        {first.lines > 0 && <form className="iread-line-jump" onSubmit={event => {
          event.preventDefault()
          const line = Number(new FormData(event.currentTarget).get("line"))
          if (Number.isInteger(line) && line >= 1 && line <= first.lines) void request({ mode: "line", number: line }, "jump")
        }}>
          <input aria-label="跳转到原文行" name="line" type="number" inputMode="numeric" min={1} max={first.lines}
            required placeholder="行号" />
          <Button size="sm" variant="outline" disabled={pending} type="submit">转到</Button>
          <small role="status">{jumped ? `已定位第 ${jumped} 行 · ` : ""}共 {first.lines} 行</small>
        </form>}
      </div>
      <div className="iread-document-preview__text-columns">
        <ReaderPanelFrame kind="toc" title={mobile ? "阅读导航" : "目录"} description="查看选定范围的原文。" open={open} mobile={!sidebars}
          sidebar={sidebars ? "left" : undefined} pin={sidebars ? { pinned, onToggle: () => setPinned(value => !value) } : undefined}
          restoreFocusRef={triggerRef} closeFocusRef={closeFocusRef} onOpenChange={changeOpen}>
          {mobile ? <Tabs defaultValue="source" className="iread-reader-panel__tabs">
            <TabsList className="iread-reader-panel__tabs-list">
              <TabsTrigger value="source" data-reader-panel-focus>目录</TabsTrigger>
            </TabsList>
            <TabsContent value="source" className="iread-reader-panel__tab-content">{range}</TabsContent>
          </Tabs> : range}
        </ReaderPanelFrame>
        <div ref={contentRef} className="iread-document-preview__source" aria-label="文档正文" tabIndex={-1}
          onPointerDown={gestures.onPointerDown} onPointerMove={gestures.onPointerMove}
          onPointerUp={gestures.onPointerUp} onPointerCancel={gestures.onPointerCancel} onWheel={hide}
          data-document-source-line={jumped ?? undefined} onFocus={event => {
            if (event.target !== event.currentTarget || deferredJump.current === null) return
            const line = deferredJump.current
            deferredJump.current = null
            void request({ mode: "line", number: line }, "jump")
          }}>
          {first.chunk > 0 ? <Button type="button" size="sm" variant="ghost" disabled={pending}
            onClick={() => void request({ mode: "chunk", number: first.chunk - 1 }, "jump")}>上一段</Button> : null}
          {windows.map(chunk => plain ? (
            <pre key={chunk.chunk} data-document-window={chunk.chunk} className="iread-document-preview__plain">{chunk.content}</pre>
          ) : (
            // The versioned preview contains only server-filtered Markdown structure and escaped text.
            <article key={chunk.chunk} data-document-window={chunk.chunk} className="iread-document-preview__markdown"
              dangerouslySetInnerHTML={{ __html: chunk.content }} />
          ))}
          {pending ? <p role="status">正在读取文档…</p> : null}
          {failure ? <QueryError title="无法读取这段内容" error={failure.error}
            onRetry={() => void request(failure.target, failure.move, failure.plan)} /> : null}
          {last.chunk + 1 < last.chunks ? <Button type="button" size="sm" variant="ghost" disabled={pending}
            onClick={() => void request({ mode: "chunk", number: last.chunk + 1 }, "jump")}>下一段</Button> : null}
        </div>
      </div>
    </div>
  )
}
