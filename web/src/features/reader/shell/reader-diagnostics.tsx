import { useEffect, useReducer, useState } from "react"

import { Button } from "@/components/ui/button"
import { formatByteSize } from "@/features/library/types"
import type { ReaderCacheRuntime } from "../session/reader-cache-runtime"
import { isPdfReaderEngine, type ReaderEngine } from "./engine"

export function ReaderDiagnostics({ cache, engine }: { cache: ReaderCacheRuntime; engine: ReaderEngine | null }) {
  const [closed, setClosed] = useState(false)
  const [, tick] = useReducer((value: number) => value + 1, 0)
  useEffect(() => {
    if (closed) return
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [closed])
  if (closed) return null
  const scheduler = cache.scheduler.stats()
  const served = scheduler.hits + scheduler.completed
  const pdf = isPdfReaderEngine(engine) ? engine.getDiagnostics() : null
  return <aside className="iread-reader-diagnostics" aria-label="阅读性能诊断">
    <strong>本次阅读</strong>
    <p>内存缓存 {formatByteSize(cache.memory.stats.bytes)} · 渲染缓存 {formatByteSize(cache.render.stats.bytes)}</p>
    <p>资源调度命中 {scheduler.hits}{served ? `（${Math.round(scheduler.hits * 100 / served)}%）` : ""} · 取消加载 {scheduler.cancelled} · 失败 {scheduler.failed}</p>
    <p>正在加载 {scheduler.active} · 等待 {scheduler.queued} · 复用 {scheduler.deduped}</p>
    {pdf && <>
      <p>PDF 分段 {pdf.requestCount} 次 · {formatByteSize(pdf.downloadedBytes)} / 原件 {formatByteSize(pdf.totalBytes)}</p>
      <p>显示第 {pdf.visible.join("、") || "…"} 页 · 渲染中 {pdf.active} · 等待 {pdf.pending} · 取消渲染 {pdf.cancelledRenders}</p>
      <p>渲染窗口 {pdf.windowPages.join("、") || "…"}</p>
      {pdf.lastJump && <p>跳至第 {pdf.lastJump.page} 页画布就绪 {pdf.lastJump.durationMs} ms</p>}
      <p>画布 {pdf.canvasCount} 个 · {pdf.canvasPixels} / {pdf.pixelLimit} 像素</p>
    </>}
    <Button size="sm" variant="outline" onClick={() => setClosed(true)}>关闭诊断</Button>
  </aside>
}
