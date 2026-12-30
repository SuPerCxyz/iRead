import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from "react"

import { proportion, scrollPosition, scrollThumb } from "./scrollbar-model"

type WindowedText = {
  measure: () => { value: number; visible: number }
  jump: (value: number) => void
}

type Props = {
  label: string
  resolve: () => HTMLElement | null
  paused: boolean
  ink?: string | null
  paper?: string | null
  onRead: () => void
  seek?: (target: HTMLElement, top: number) => void
  windowed?: WindowedText
}

type Grip = { pointerId: number; offset: number; value: number; start: number; moved: boolean }

export function ReaderScrollbar({ label, resolve, onRead, paused, seek, windowed, ink, paper }: Props) {
  const rail = useRef<HTMLDivElement>(null)
  const grip = useRef<Grip | null>(null)
  const timeout = useRef(0)
  const [active, setActive] = useState(false)
  const [preview, setPreview] = useState<number | null>(null)
  const [state, setState] = useState({ height: 0, visible: 1, value: 0 })
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const measure = windowed?.measure

  const reveal = useCallback(() => {
    window.clearTimeout(timeout.current)
    setActive(true)
    timeout.current = window.setTimeout(() => setActive(false), 1200)
  }, [])

  // 章节切换及引擎重挂载可能替换真实滚动节点。
  useLayoutEffect(() => {
    const frame = window.requestAnimationFrame(() => setTarget(resolve()))
    return () => window.cancelAnimationFrame(frame)
  }, [resolve])

  useLayoutEffect(() => {
    const track = rail.current
    if (!track || !target) return
    const root = target === document.scrollingElement
    const listener = root ? window : target
    let frame = 0
    const read = () => {
      frame = 0
      const { scrollHeight, clientHeight, scrollTop } = target
      const { value, visible } = measure?.() ?? {
        value: scrollTop / Math.max(1, scrollHeight - clientHeight),
        visible: clientHeight / Math.max(1, scrollHeight),
      }
      setState({ height: track.clientHeight, visible: proportion(visible), value: proportion(value) })
    }
    const schedule = () => { frame ||= window.requestAnimationFrame(read) }
    const update = () => { reveal(); schedule() }
    const resize = new ResizeObserver(schedule)
    resize.observe(track)
    resize.observe(target)
    for (const child of target.children) resize.observe(child)
    listener.addEventListener("scroll", update, { passive: true })
    read()
    return () => {
      resize.disconnect()
      window.cancelAnimationFrame(frame)
      listener.removeEventListener("scroll", update)
    }
  }, [target, reveal, measure])

  useLayoutEffect(() => {
    grip.current = null
    const frame = window.requestAnimationFrame(() => {
      setPreview(null)
      setActive(false)
    })
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timeout.current)
    }
  }, [paused, target])

  const value = preview ?? state.value
  const percent = Math.round(value * 100)
  const thumb = scrollThumb(state.height, state.visible, value)
  const apply = (next: number, commit: boolean) => {
    if (!target || paused) return
    reveal()
    if (windowed) {
      // 长文仅在松手时切换窗口，避免拖动沿途触发大量分段请求。
      if (commit) windowed.jump(next)
    } else {
      const top = next * (target.scrollHeight - target.clientHeight)
      if (seek) seek(target, top)
      else target.scrollTo({ top, behavior: "instant" })
    }
  }
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const held = grip.current
    if (held?.pointerId !== event.pointerId || !thumb.travel) return
    if (!held.moved && Math.abs(event.clientY - held.start) < 3) return
    if (!held.moved) onRead()
    held.moved = true
    const y = event.clientY - event.currentTarget.getBoundingClientRect().top
    held.value = proportion((y - held.offset) / thumb.travel)
    setPreview(held.value)
    apply(held.value, false)
  }
  const release = (event: PointerEvent<HTMLDivElement>) => {
    if (grip.current?.pointerId !== event.pointerId) return
    if (event.type === "pointerup") {
      drag(event)
      if (windowed && grip.current.moved) apply(grip.current.value, true)
    }
    grip.current = null
    setPreview(null)
    reveal()
  }
  const dragging = preview !== null
  return <div ref={rail} role="slider" aria-label={label} aria-orientation="vertical"
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} tabIndex={0}
    data-reader-scrollbar="" data-active={active || dragging} data-dragging={dragging}
    aria-hidden={paused || !target || state.visible >= 1}
    onKeyDown={event => {
      const next = scrollPosition(event.key, value, state.visible)
      if (next === null) return
      event.stopPropagation()
      event.preventDefault()
      onRead()
      apply(next, true)
    }}
    onPointerDown={event => {
      if (paused || !event.isPrimary || event.button !== 0 || grip.current) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      const y = event.clientY - event.currentTarget.getBoundingClientRect().top
      const offset = y >= thumb.top && y <= thumb.top + thumb.length ? y - thumb.top : thumb.length / 2
      grip.current = { pointerId: event.pointerId, offset, value, start: event.clientY, moved: false }
      reveal()
      setPreview(value)
    }}
    onPointerMove={drag} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
    <svg aria-hidden="true" width="100%" height="100%">
      <rect data-reader-scroll-thumb="" fill={ink ?? "var(--iread-scroll-ink, var(--foreground))"} y={thumb.top} height={thumb.length} rx="4" />
      {dragging && <text data-reader-scroll-feedback="" fill={paper ?? "var(--iread-scroll-paper, var(--background))"} textAnchor="middle" dominantBaseline="central"
        transform={`translate(10 ${thumb.top + thumb.length / 2}) rotate(-90)`}>{percent}%</text>}
    </svg>
  </div>
}
