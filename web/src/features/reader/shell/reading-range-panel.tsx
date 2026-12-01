import { useEffect, useId, useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

import type { ReaderLocation } from "../types"
import { readReadingRange, validReadingRange, writeReadingRange, type ReadingRange, type ReadingRangeUnit } from "./reading-range"

export type ReadingRangeContent = (
  | { kind: "canvas" }
  | { kind: "image"; blob: Blob }
  | { kind: "text"; text: string; clipped?: boolean }
) & { location?: ReaderLocation }

export type LoadReadingRangeContent = (
  number: number, signal: AbortSignal, canvas: HTMLCanvasElement,
) => ReadingRangeContent | Promise<ReadingRangeContent>

const unitLabel = { page: "页", "epub-page": "逻辑页", line: "原文行" } as const

function RangeContent({ number, label, load, onJump }: {
  number: number
  label: string
  load: LoadReadingRangeContent
  onJump: (number: number, location?: ReaderLocation) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<{
    attempt: number
    load: LoadReadingRangeContent
    content: ReadingRangeContent | null
    imageUrl: string | null
  } | null>(null)
  const result = settled?.attempt === attempt && settled.load === load ? settled : null

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const controller = new AbortController()
    let imageUrl: string | null = null
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return load(number, controller.signal, canvas)
    }).then(content => {
      if (controller.signal.aborted) return
      if (content.kind === "image") imageUrl = URL.createObjectURL(content.blob)
      setSettled({ attempt, load, content, imageUrl })
    }).catch(() => {
      if (!controller.signal.aborted) setSettled({ attempt, load, content: null, imageUrl: null })
    })
    return () => {
      controller.abort()
      if (imageUrl) URL.revokeObjectURL(imageUrl)
    }
  }, [attempt, load, number])

  const content = result?.content
  return (
    <div className="iread-reading-range__content" data-reading-range-number={number}>
      <canvas ref={canvasRef} width={1} height={1} hidden={content?.kind !== "canvas"} role="img" aria-label={label} />
      {result === null ? <p role="status">正在加载内容…</p> : content == null ? (
        <div className="iread-reading-range__actions">
          <span role="alert">无法预览这处内容。</span>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>重试预览</Button>
        </div>
      ) : (
        <>
          {content.kind === "image" && result.imageUrl ? <img src={result.imageUrl} alt={label} onError={() => {
            setSettled(previous => previous === result ? { ...result, content: null } : previous)
          }} /> : null}
          {content.kind === "text" ? <pre>{content.text || "（空行）"}{content.clipped ? "…" : ""}</pre> : null}
          <Button type="button" variant="outline" size="sm" onClick={() => onJump(number, content.location)}>在正文打开</Button>
        </>
      )}
    </div>
  )
}

interface ReadingRangePanelProps {
  bookId: string
  version: string
  unit: ReadingRangeUnit
  total: number
  load: LoadReadingRangeContent
  onJump: (number: number, location?: ReaderLocation) => void
  getCurrentPosition?: () => number | null
}

export function ReadingRangePanel({ bookId, version, unit, total, load, onJump, getCurrentPosition }: ReadingRangePanelProps) {
  const id = useId()
  const [saved, setSaved] = useState(() => readReadingRange(bookId, version, unit))
  const [start, setStart] = useState(saved ? String(saved.start) : "")
  const [end, setEnd] = useState(saved ? String(saved.end) : "")
  const [position, setPosition] = useState(saved?.start ?? 1)
  const [toPreview, setToPreview] = useState(String(position))
  const [message, setMessage] = useState("")
  const active = saved && validReadingRange(saved, total) ? saved : null
  const label = unitLabel[unit]

  const move = (next: number) => {
    setPosition(next)
    setToPreview(String(next))
    setMessage("")
  }
  const persist = (range: ReadingRange | null) => {
    if (!writeReadingRange(bookId, version, unit, range)) {
      setMessage("无法写入本机存储，请重试。")
      return
    }
    setSaved(range)
    setStart(range ? String(range.start) : "")
    setEnd(range ? String(range.end) : "")
    move(range?.start ?? 1)
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    const range = { start: Number(start), end: Number(end) }
    if (!/^\d+$/.test(start) || !/^\d+$/.test(end) || !validReadingRange(range, total)) {
      setMessage(`请输入 1–${total} 内的整数，结束${label}须在起始${label}或之后。`)
      return
    }
    persist(range)
  }
  const fillCurrent = (setValue: (value: string) => void) => {
    const current = getCurrentPosition?.()
    if (current != null) {
      setValue(String(current))
      setMessage("")
    } else setMessage("暂时无法取得正文位置。")
  }
  const choosePreview = (event: FormEvent) => {
    event.preventDefault()
    const next = Number(toPreview)
    if (!active || !/^\d+$/.test(toPreview) || !Number.isSafeInteger(next) || next < active.start || next > active.end) {
      setMessage("请输入已保存范围内的位置。")
      return
    }
    move(next)
  }

  return (
    <section className="iread-reading-range" aria-labelledby={`${id}-title`} data-reading-range>
      <h3 id={`${id}-title`} tabIndex={-1} data-reader-panel-focus className="iread-reading-range__title">目录范围</h3>
      <p className="iread-reading-range__hint">{total ? `${label} 1–${total}` : "原文没有可预览内容。"}</p>
      {total > 0 ? (
        <form className="iread-reading-range__form" onSubmit={save}>
          <div className="iread-reading-range__bounds">
            <div>
              <Label htmlFor={`${id}-start`}>起始{label}</Label>
              <Input id={`${id}-start`} value={start} inputMode="numeric" onChange={event => setStart(event.target.value)} />
              {getCurrentPosition ? <Button type="button" variant="ghost" size="sm" aria-label="将当前位置设为起点" onClick={() => fillCurrent(setStart)}>用当前位置</Button> : null}
            </div>
            <div>
              <Label htmlFor={`${id}-end`}>结束{label}</Label>
              <Input id={`${id}-end`} value={end} inputMode="numeric" onChange={event => setEnd(event.target.value)} />
              {getCurrentPosition ? <Button type="button" variant="ghost" size="sm" aria-label="将当前位置设为终点" onClick={() => fillCurrent(setEnd)}>用当前位置</Button> : null}
            </div>
          </div>
          <div className="iread-reading-range__actions">
            <Button type="submit" size="sm">保存范围</Button>
            {saved ? <Button type="button" variant="ghost" size="sm" onClick={() => persist(null)}>清除范围</Button> : null}
          </div>
        </form>
      ) : null}
      {message || saved && !active ? <p role="alert" className="iread-reading-range__error">{message || "已保存的范围超出正文，请重新选择。"}</p> : null}
      {active ? (
        <>
          <div className="iread-reading-range__actions" aria-label="浏览范围内的内容">
            <Button type="button" variant="outline" size="sm" disabled={position <= active.start} onClick={() => move(position - 1)}>上一项</Button>
            <Button type="button" variant="outline" size="sm" disabled={position >= active.end} onClick={() => move(position + 1)}>下一项</Button>
            <span role="status">{label} {position} / {active.start}–{active.end}</span>
          </div>
          {active.start !== active.end ? (
            <form className="iread-reading-range__actions iread-reading-range__choose" onSubmit={choosePreview}>
              <Label htmlFor={`${id}-preview`}>预览{label}</Label>
              <Input id={`${id}-preview`} value={toPreview} inputMode="numeric" onChange={event => setToPreview(event.target.value)} />
              <Button type="submit" size="sm" variant="outline">查看</Button>
            </form>
          ) : null}
          <RangeContent key={`${active.start}:${active.end}:${position}`} number={position} label={`第 ${position} ${label}`} load={load} onJump={onJump} />
        </>
      ) : null}
    </section>
  )
}
