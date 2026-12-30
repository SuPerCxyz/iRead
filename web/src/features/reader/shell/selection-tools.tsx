import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { Bookmark, Copy, Highlighter, Languages, StickyNote, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { describeApiError } from "@/features/library/errors"
import { ApiError } from "@/lib/api"

import { copyReaderText } from "../clipboard"
import { markColors, colorOptions, type MarkColor, sameSelection, translateSelection, type AnnotationField, type ReaderAnnotation, type ReaderSelection } from "../reading-tools"

type TranslationLanguage = "en" | "zh-Hans"
type TranslationState = {
  quote: string
  to: TranslationLanguage
  pending: boolean
  output?: string
  error?: string
}

export function ReaderSelectionTools({
  offline,
  bookId,
  selection,
  annotations,
  busy,
  onToggle,
  onEditNote,
  onNotice,
}: {
  offline?: boolean
  bookId: string
  selection: ReaderSelection | null
  annotations: ReaderAnnotation[]
  busy: boolean
  onToggle: (selection: ReaderSelection, field: AnnotationField, item?: ReaderAnnotation, color?: MarkColor) => void
  onEditNote: (selection: ReaderSelection, item?: ReaderAnnotation) => void
  onNotice: (message: string) => void
}) {
  const [translation, setTranslation] = useState<TranslationState | null>(null)
  const translationHintId = useId()
  const translated = useRef<HTMLElement | null>(null)
  const position = useRef<HTMLDivElement | null>(null)
  const request = useRef<AbortController | null>(null)
  const marked = selection ? annotations.find(item => item.available && sameSelection(selection, item)) : undefined

  useEffect(() => () => request.current?.abort(), [])
  const translating = translation !== null
  useLayoutEffect(() => {
    const node = translating ? translated.current : position.current
    const area = node?.parentElement
    if (!node || !area) return
    const bars = area.closest(".iread-reader-shell")?.querySelectorAll<HTMLElement>("[data-reader-toolbar]")
    const reposition = () => {
      const box = area.getBoundingClientRect()
      let top = box.top, bottom = box.bottom
      bars?.forEach(bar => {
        const bounds = bar.getBoundingClientRect()
        if (!bounds.height) return
        if (bounds.top < window.innerHeight / 2) top = Math.max(top, bounds.bottom + 6)
        else bottom = Math.min(bottom, bounds.top - 6)
      })
      const available = Math.max(1, bottom - top)
      node.style.maxHeight = Math.min(available, translating ? window.innerHeight * 0.48 : available) + "px"
      if (translating || !selection) {
        node.style.top = bottom - node.offsetHeight - box.top + "px"
        return
      }
      const above = selection.top - node.offsetHeight - 12
      const y = above >= top ? above : selection.top + 30
      const x = Math.min(selection.left, box.right - node.offsetWidth)
      node.style.left = Math.max(0, x - box.left) + "px"
      node.style.top = Math.max(top, Math.min(bottom - node.offsetHeight, y)) - box.top + "px"
    }
    const observer = new ResizeObserver(reposition)
    observer.observe(area)
    observer.observe(node)
    bars?.forEach(bar => observer.observe(bar))
    reposition()
    return () => observer.disconnect()
  }, [selection, translating])

  const translate = async (quote: string, to: TranslationLanguage) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setTranslation({ quote, to, pending: true })
    try {
      const output = await translateSelection(bookId, quote, to, controller.signal)
      if (!controller.signal.aborted) setTranslation({ quote, to, output, pending: false })
    } catch (error) {
      if (controller.signal.aborted) return
      setTranslation({
        quote, to, pending: false,
        error: error instanceof ApiError && (error.code === "content_offline" || error.code === "translation_busy" || error.code === "translation_unavailable")
          ? error.message
          : describeApiError(error, { fallback: "暂时无法翻译，请重试。" }),
      })
    }
  }

  if (!selection && !translation) return null
  return (
    <div className="iread-reader-floating-area">
      {selection && !translation ? (
        <div ref={position} className="iread-reader-selection-tools" role="group" aria-label="选区操作"
          data-reader-selection-tools
          onPointerDown={event => {
            if (event.pointerType === "mouse") event.preventDefault()
          }}>
          <Button size="sm" variant="ghost" onClick={() => {
            void copyReaderText(selection.quote).then(ok => onNotice(ok ? "已复制所选文字。" : "未能访问剪贴板，请使用浏览器的复制命令。"))
          }}><Copy aria-hidden="true" />复制</Button>
          <Button size="sm" variant="ghost" disabled={busy} aria-pressed={marked?.highlighted ?? false}
            onClick={() => onToggle(selection, "highlighted", marked)}>
            <Highlighter aria-hidden="true" />{marked?.highlighted ? "取消高亮" : "高亮"}
          </Button>
          <Button size="sm" variant="ghost" disabled={offline} aria-describedby={translationHintId}
            onClick={() => {
              const quote = selection.quote.trim()
              void translate(quote, /\p{Script=Han}/u.test(quote) ? "en" : "zh-Hans")
            }}><Languages aria-hidden="true" />在线翻译</Button>
          <Button size="sm" variant="ghost" disabled={busy} aria-pressed={marked?.saved ?? false}
            onClick={() => onToggle(selection, "saved", marked)}>
            <Bookmark aria-hidden="true" />{marked?.saved ? "取消收藏" : "收藏"}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onEditNote(selection, marked)}>
            <StickyNote aria-hidden="true" />{marked?.note ? "编辑笔记" : "笔记"}
          </Button>
          <div className="iread-mark-palette" role="group" aria-label="高亮颜色">
            {colorOptions.map(color => (
              <Button key={color} variant="ghost" size="icon-sm" data-color={color}
                aria-label={markColors[color] + "高亮"} title={markColors[color]}
                aria-pressed={!!marked?.highlighted && (marked.color ?? "yellow") === color}
                disabled={busy} onClick={() => onToggle(selection, "highlighted", marked, color)}>
                <span aria-hidden="true" />
              </Button>
            ))}
          </div>
          <span id={translationHintId} className="iread-reader-selection-tools__hint"> {offline ? "离线阅读时不能使用翻译。" : "在线翻译会将所选文字发送给当前翻译服务。"}</span>
        </div>
      ) : null}
      {translation ? (
        <section ref={translated} className="iread-reader-translation" aria-label="在线翻译" data-reader-selection-tools data-reader-translation>
          <header className="iread-reader-translation__header">
            <strong>在线翻译</strong>
            <Button size="icon-sm" variant="ghost" aria-label="关闭翻译" onClick={() => {
              request.current?.abort()
              setTranslation(null)
            }}><X aria-hidden="true" /></Button>
          </header>
          <p role="status" lang={translation.output ? translation.to : undefined}>
            {translation.pending ? "正在翻译…" : translation.output ?? translation.error}
          </p>
          {translation.error ? (
            <Button size="sm" variant="outline" onClick={() => {
              void translate(translation.quote, translation.to)
            }}>重试翻译</Button>
          ) : null}
          {translation.output ? (
            <Button size="sm" variant="ghost" onClick={() => {
              void copyReaderText(translation.output ?? "").then(ok => onNotice(ok ? "已复制翻译结果。" : "未能访问剪贴板。"))
            }}><Copy aria-hidden="true" />复制译文</Button>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
