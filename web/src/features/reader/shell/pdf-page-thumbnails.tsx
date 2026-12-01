import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"

import type { PdfReaderEngine } from "../pdf"

function PdfPageThumb({
  engine,
  page,
  current,
  visible,
  onSelect,
  registerFrame,
  activeRef,
}: {
  engine: PdfReaderEngine
  page: number
  current: boolean
  visible: boolean
  onSelect: (page: number) => void
  registerFrame: (page: number, node: HTMLElement | null) => void
  activeRef: RefObject<HTMLButtonElement | null>
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [rendered, setRendered] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!visible) {
      if (!rendered) return
      const timer = window.setTimeout(() => {
        setRendered(false)
        const canvas = canvasRef.current
        if (canvas !== null) {
          canvas.width = 1
          canvas.height = 1
        }
      }, 5000)
      return () => window.clearTimeout(timer)
    }
    if (rendered || failed) return
    const canvas = canvasRef.current
    if (canvas === null) return
    const controller = new AbortController()
    let active = true
    engine
      .renderThumbnail(page, canvas, 160, controller.signal)
      .then(() => {
        if (active) setRendered(true)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [engine, failed, page, rendered, visible])

  return (
    <button
      ref={current ? activeRef : undefined}
      type="button"
      className="iread-pdf-thumb"
      data-thumb-page={page}
      aria-current={current ? "page" : undefined}
      aria-label={`第 ${page} 页`}
      onClick={() => onSelect(page)}
    >
      <span
        className="iread-pdf-thumb__frame"
        data-thumb-page={page}
        ref={(node) => registerFrame(page, node)}
      >
        <canvas
          ref={canvasRef}
          width={1}
          height={1}
          data-rendered={rendered ? "true" : undefined}
          className="iread-pdf-thumb__canvas"
        />
        {!rendered && !failed ? (
          <span className="iread-pdf-thumb__placeholder">{page}</span>
        ) : null}
        {failed ? (
          <span className="iread-pdf-thumb__placeholder">无法预览</span>
        ) : null}
      </span>
      <span className="iread-pdf-thumb__label">第 {page} 页</span>
    </button>
  )
}

export function PdfPageThumbnails({
  engine,
  pageCount,
  currentPage,
  open,
  onSelectPage,
}: {
  engine: PdfReaderEngine
  pageCount: number
  currentPage: number | null
  open: boolean
  onSelectPage: (page: number) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLButtonElement>(null)
  const framesRef = useRef(new Map<number, HTMLElement>())
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set())

  useEffect(() => {
    const root = viewportRef.current
    if (!open || root === null) return
    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((previous) => {
          const next = new Set(previous)
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.thumbPage)
            if (!Number.isSafeInteger(page) || page < 1) continue
            if (entry.isIntersecting) next.add(page)
            else next.delete(page)
          }
          return next
        })
      },
      { root, rootMargin: "320px 0px", threshold: 0.01 },
    )
    for (const frame of framesRef.current.values()) observer.observe(frame)
    return () => observer.disconnect()
  }, [open, pageCount])

  useLayoutEffect(() => {
    if (!open) return
    activeRef.current?.scrollIntoView({ block: "nearest" })
  }, [currentPage, open])

  const registerFrame = (page: number, node: HTMLElement | null) => {
    if (node === null) framesRef.current.delete(page)
    else framesRef.current.set(page, node)
  }

  return (
    <div className="iread-pdf-thumbs">
      <div className="iread-pdf-thumbs__summary">
        <span>共 {pageCount} 页</span>
        <span>点击缩略图跳转</span>
      </div>
      <div className="iread-pdf-thumbs__viewport" ref={viewportRef}>
        <div className="iread-pdf-thumbs__grid">
          {Array.from({ length: pageCount }, (_, index) => index + 1).map(
            (page) => (
              <PdfPageThumb
                key={page}
                engine={engine}
                page={page}
                current={page === currentPage}
                visible={visiblePages.has(page)}
                onSelect={onSelectPage}
                registerFrame={registerFrame}
                activeRef={activeRef}
              />
            ),
          )}
        </div>
      </div>
    </div>
  )
}
