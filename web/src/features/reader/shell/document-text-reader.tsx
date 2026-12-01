import { createElement, useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes } from "react"
import { ListTree } from "lucide-react"
import Markdown, { type Components, type ExtraProps } from "react-markdown"
import remarkGfm from "remark-gfm"

import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import type { TextPreview } from "@/features/library/document-preview"

import { ReaderPanelFrame } from "./reader-panel"
import { ReadingRangePanel, type LoadReadingRangeContent } from "./reading-range-panel"
import { sourceLineAtViewport, sourceLineExcerpt, sourceLineOffsets, textOffsetRect } from "./text-source-lines"
import { useReaderSidebars } from "./use-reader-panels"

function sourceAttributes(node: ExtraProps["node"]) {
  return { "data-source-first-line": node?.position?.start.line, "data-source-last-line": node?.position?.end.line }
}

function sourceBlock(tag: string) {
  return ({ node, ...props }: HTMLAttributes<HTMLElement> & ExtraProps) => createElement(tag, { ...props, ...sourceAttributes(node) })
}

const markdownComponents: Components = {
  a: ({ href, children }) => href && /^(https?:\/\/|mailto:)/i.test(href)
    ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
    : <span>{children}</span>,
  h1: sourceBlock("h1"), h2: sourceBlock("h2"), h3: sourceBlock("h3"),
  h4: sourceBlock("h4"), h5: sourceBlock("h5"), h6: sourceBlock("h6"),
  p: sourceBlock("p"), pre: sourceBlock("pre"), li: sourceBlock("li"),
  blockquote: sourceBlock("blockquote"), hr: sourceBlock("hr"), tr: sourceBlock("tr"),
  table: ({ node, children }) => <div className="iread-document-preview__table"><table {...sourceAttributes(node)}>{children}</table></div>,
}

function sourceBlocks(content: HTMLElement): NodeListOf<HTMLElement> {
  return content.querySelectorAll<HTMLElement>("[data-source-first-line]")
}

function markdownBlockAtLine(content: HTMLElement, line: number): HTMLElement | null {
  let nearest: HTMLElement | null = null
  let bestSpan = Infinity
  for (const block of sourceBlocks(content)) {
    const start = Number(block.dataset.sourceFirstLine)
    const end = Number(block.dataset.sourceLastLine)
    if (start > line) return bestSpan < Infinity ? nearest : block
    if (line <= end && end - start <= bestSpan) {
      nearest = block
      bestSpan = end - start
    } else if (bestSpan === Infinity) nearest = block
  }
  return nearest
}

export function DocumentTextReader({ preview, text }: { preview: TextPreview; text: string }) {
  const offsets = useMemo(() => sourceLineOffsets(text), [text])
  const sidebars = useReaderSidebars()
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [jumped, setJumped] = useState<number | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeFocusRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const plainRef = useRef<HTMLPreElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const openPosition = useRef<number | null>(null)
  const requestedLine = useRef<number | null>(null)
  const frame = useRef(0)
  useEffect(() => () => window.cancelAnimationFrame(frame.current), [])
  const body = useMemo(() => preview.kind === "text" ? <pre ref={plainRef} className="iread-document-preview__plain">{text}</pre> : (
    <article className="iread-document-preview__markdown">
      <Markdown skipHtml disallowedElements={["img", "input"]} remarkPlugins={[remarkGfm]} components={markdownComponents}>{text}</Markdown>
    </article>
  ), [preview.kind, text])

  const currentLine = () => {
    const content = contentRef.current
    if (!content || !offsets.length) return null
    const top = (toolbarRef.current?.getBoundingClientRect().bottom ?? 0) + 16
    const textNode = plainRef.current?.firstChild
    if (textNode instanceof Text) return sourceLineAtViewport(textNode, offsets, top)
    let line: number | null = null
    for (const block of sourceBlocks(content)) {
      const start = Number(block.dataset.sourceFirstLine)
      if (block.getBoundingClientRect().top > top) return line ?? start
      line = start
    }
    return line ?? 1
  }

  const load = useCallback<LoadReadingRangeContent>(line => ({ kind: "text", ...sourceLineExcerpt(text, offsets, line) }), [offsets, text])
  const goToLine = (line: number) => {
    const content = contentRef.current
    if (!content) return
    const textNode = plainRef.current?.firstChild
    const target = textNode instanceof Text ? textOffsetRect(textNode, offsets[line - 1]) : markdownBlockAtLine(content, line)?.getBoundingClientRect()
    setJumped(line)
    content.focus({ preventScroll: true })
    if (target) {
      const toolbarHeight = toolbarRef.current?.getBoundingClientRect().height ?? 0
      window.scrollBy({ top: target.top - toolbarHeight - 16, behavior: "instant" })
    }
  }
  const jump = (line: number) => {
    if (!sidebars) {
      requestedLine.current = line
      closeFocusRef.current = contentRef.current
      setOpen(false)
      return
    }
    if (!pinned) setOpen(false)
    window.cancelAnimationFrame(frame.current)
    frame.current = window.requestAnimationFrame(() => goToLine(line))
  }
  const changeOpen = (next: boolean) => {
    if (next) openPosition.current = currentLine()
    else {
      setPinned(false)
      if (sidebars) triggerRef.current?.focus({ preventScroll: true })
    }
    setOpen(next)
  }

  return (
    <div className="iread-document-preview__text" onKeyDown={event => {
      if (sidebars && open && !event.defaultPrevented && event.key === "Escape") {
        event.preventDefault()
        changeOpen(false)
      }
    }}>
      <div className="iread-document-preview__text-toolbar" ref={toolbarRef}>
        <Button ref={triggerRef} type="button" variant="ghost" size="sm" aria-expanded={open} onClick={() => changeOpen(!open)}>
          <ListTree aria-hidden="true" />目录
        </Button>
      </div>
      <div className="iread-document-preview__text-columns">
        <ReaderPanelFrame kind="toc" title="目录" description="查看选定范围的原文。" open={open} mobile={!sidebars}
          sidebar={sidebars ? "left" : undefined} pin={sidebars ? { pinned, onToggle: () => setPinned(value => !value) } : undefined}
          restoreFocusRef={triggerRef} closeFocusRef={closeFocusRef} onOpenChange={changeOpen}>
          <ScrollArea className="iread-reader-panel__scroll">
            {open ? <ReadingRangePanel bookId={preview.bookId} version={preview.fileVersion} unit="line" total={offsets.length}
              load={load} onJump={jump} getCurrentPosition={sidebars ? currentLine : () => openPosition.current} /> : null}
          </ScrollArea>
        </ReaderPanelFrame>
        <div ref={contentRef} className="iread-document-preview__source" aria-label="文档正文" tabIndex={-1}
          data-document-source-line={jumped ?? undefined} onFocus={event => {
            if (event.target !== event.currentTarget || requestedLine.current === null) return
            const line = requestedLine.current
            requestedLine.current = null
            window.cancelAnimationFrame(frame.current)
            frame.current = window.requestAnimationFrame(() => goToLine(line))
          }}>
          {body}
        </div>
      </div>
    </div>
  )
}
