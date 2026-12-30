import { ChevronLeft, ChevronRight, ListTree, RotateCcw } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { formatProgressPercent } from "@/features/library/types"
import type { PdfOutlineEntry } from "../pdf"
import type { ReaderManifest } from "../types"
import { useReaderViewport } from "../use-reader-viewport"
import { ReaderSlider } from "./reader-slider"
import { getProgressPreview, type getChapterNavigation } from "./reader-progress-model"

// null 表示已被新操作替代。保留输入，既不关闭弹窗也不报错。
type NavigationOutcome = boolean | null

export interface MobileNavigation {
  manifest: ReaderManifest | null
  outline?: PdfOutlineEntry[]
  chapters: ReturnType<typeof getChapterNavigation> | null
  estimate: (percent: number, chapterEnd: number | null) => string | null
  openToc: (trigger: HTMLButtonElement) => void
  chapter: (direction: "previous" | "next") => Promise<NavigationOutcome>
  returnTo?: () => Promise<NavigationOutcome>
  seek: (percent: number) => Promise<NavigationOutcome>
}

interface ProgressProps {
  navigation: MobileNavigation
  percent: number | null
  page: number | null
  pageCount: number | null
  status: string | null
  ready: boolean
  onPreviousPage: () => void
  onNextPage: () => void
}

function percentage(input: string) {
  if (!/^\d{1,3}(?:[.,]\d{1,2})?$/.test(input.trim())) return null
  const value = Number(input.replace(",", "."))
  return value <= 100 ? value : null
}

function pageText(page: number | null, count: number | null) {
  return page && count ? page + " / " + count + " 页" : null
}

export function MobileProgress({ navigation, page, pageCount, percent, status, ready, onNextPage, onPreviousPage }: ProgressProps) {
  const { manifest, outline, chapters, openToc, estimate, seek, returnTo } = navigation
  const [preview, setPreview] = useState<number | null>(null)
  const [input, setInput] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dragging = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  useReaderViewport(dialog, input !== null, true)
  const target = input === null ? preview : percentage(input)
  const info = target !== null && manifest ? getProgressPreview(manifest, target, pageCount, outline) : null
  const targetChapter = info?.chapter ?? pageText(info?.page ?? null, pageCount)
  const isChapter = !!(chapters?.previous || chapters?.next)
  const enabled = ready && percent !== null && !!manifest && !busy
  const current = chapters?.title || pageText(page, pageCount) || "阅读目录"
  const title = status || (preview === null ? current : targetChapter ?? "预览位置")
  const remaining = preview !== null
    ? estimate(preview, info?.chapterEnd ?? null)
    : percent === null ? null : estimate(percent, chapters?.chapterEnd ?? null)
  const details = chapters?.title && page ? pageText(info?.page ?? page, pageCount) : remaining?.split(" · ")[0]
  const ticks = chapters?.ticks.filter((value, i, all) => !i || Math.floor(value / 2) !== Math.floor(all[i - 1] / 2))

  async function go(action: () => Promise<NavigationOutcome>) {
    if (busy) return
    setError(null)
    setBusy(true)
    try {
      const result = await action()
      if (result) setInput(null)
      else if (result === false) setError("未能跳到该位置，请重试。")
    } catch {
      setError("定位失败，请重试。")
    } finally {
      setBusy(false)
      setPreview(null)
    }
  }

  function step(direction: "previous" | "next") {
    const previous = direction === "previous"
    const label = isChapter ? previous ? "上一章" : "下一章" : previous ? "上一页" : "下一页"
    const Icon = previous ? ChevronLeft : ChevronRight
    return <Button variant="ghost" size="icon-sm" aria-label={label} title={label}
      data-reader-page-previous={previous || undefined} data-reader-page-next={!previous || undefined}
      disabled={!enabled || (isChapter && !chapters?.[direction])}
      onClick={isChapter ? () => void go(() => navigation.chapter(direction)) : previous ? onPreviousPage : onNextPage}>
      <Icon aria-hidden />
    </Button>
  }

  return <>
    <div className="iread-mobile-progress" data-reader-seeking={busy || undefined}>
      {returnTo && <Button variant="ghost" size="icon-sm" aria-label="返回原处" disabled={!enabled}
        onClick={() => void go(returnTo)}><RotateCcw aria-hidden /></Button>}
      <Button variant="ghost" size="sm" className="iread-mobile-progress__chapter"
        disabled={!ready || busy} title={[title, details].filter(Boolean).join(" · ")}
        onClick={event => openToc(event.currentTarget)} aria-label={"打开目录，" + title}>
        <ListTree aria-hidden />
        <span className="iread-mobile-progress__copy">
          <span data-reader-compact-position>{title}</span>
          {details && <span className="iread-mobile-progress__estimate">{details}</span>}
        </span>
      </Button>
      <Button type="button" variant="ghost" size="sm" ref={trigger}
        aria-label="按百分比跳转" aria-describedby="reader-mobile-position" aria-haspopup="dialog" disabled={!enabled}
        onClick={() => { setInput(String(Number((percent ?? 0).toFixed(2)))); setError(null) }}>
        {percent !== null ? formatProgressPercent(preview ?? percent) : "—"}
      </Button>
    </div>
    <div className="iread-mobile-track">
      {step("previous")}
      <div className="iread-mobile-track__rail">
        <ReaderSlider aria-label="阅读位置" min={0} max={100} step={1}
          value={[preview ?? Math.round(percent ?? 0)]} disabled={!enabled}
          onPointerDown={() => { dragging.current = true }}
          onPointerCancel={() => { dragging.current = false; setPreview(null) }}
          onPointerUp={() => { dragging.current = false; setPreview(null) }}
          onValueChange={([value]) => { if (dragging.current) setPreview(value) }}
          onValueCommit={([value]) => void go(() => seek(value))} />
        {ticks && ticks.length > 0 && <svg aria-hidden className="iread-mobile-track__ticks" viewBox="0 0 100 10" preserveAspectRatio="none">
          {ticks.map(position => <line key={position} x1={position} x2={position} y1={2} y2={8} vectorEffect="non-scaling-stroke" />)}
        </svg>}
      </div>
      {step("next")}
    </div>
    {error && input === null && <span className="iread-mobile-progress__error" role="alert">{error}</span>}
    <Dialog open={input !== null} onOpenChange={open => { if (!open && !busy) { setInput(null); setError(null) } }}>
      <DialogContent ref={dialog} data-reader-seek-dialog onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
        <DialogHeader>
          <DialogTitle>按百分比跳转</DialogTitle>
          <DialogDescription>输入全书进度，范围 0–100%。</DialogDescription>
        </DialogHeader>
        <form className="iread-percent-form" onSubmit={event => {
          event.preventDefault()
          if (target !== null && enabled) void go(() => seek(target))
        }}>
          <Input aria-label="全书百分比" autoComplete="off" inputMode="decimal" value={input ?? ""}
            onFocus={event => event.target.select()} disabled={busy}
            onChange={event => { setInput(event.target.value); setError(null) }}
            aria-invalid={target === null} aria-describedby="reader-percent-hint" />
          <span role="status" id="reader-percent-hint">{error ?? (target === null ? "请输入 0 到 100 之间的数字，最多两位小数。" :
            <>
              {info?.chapter && <span className="iread-percent-form__chapter" title={info.chapter}>{info.chapter}</span>}
              <span>{[pageText(info?.page ?? null, pageCount), estimate(target, info?.chapterEnd ?? null)].filter(Boolean).join(" · ")}</span>
            </>)}</span>
          <DialogFooter>
            <Button type="button" disabled={busy} variant="outline" onClick={() => { setInput(null); setError(null) }}>取消</Button>
            <Button type="submit" disabled={target === null || !enabled}>{busy ? "定位中…" : "跳转"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>
}
