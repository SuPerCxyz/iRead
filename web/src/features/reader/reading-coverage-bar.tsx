import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"

import { readChapterText } from "./epub/chapter"
import { EpubResourceClient } from "./epub/resources"
import { epubSectionLabels, epubVirtualLayout } from "./epub/text-map"
import { coverageKey, getReadingCoverage, type ReadingSection } from "./reading-tools"
import { fetchReaderManifest } from "./shell/reader-api"
import { readerQueryKeys } from "./shell/query-keys"

function titleForPage(sections: ReadingSection[], page: number): string | null {
  for (let index = sections.length - 1; index >= 0; index--) {
    const item = sections[index]
    if (item.page <= page) return item.titles.join(" › ")
  }
  return null
}

export function ReadingCoverageBar({ bookId, epub }: { bookId: string; epub: boolean }) {
  const [page, setPage] = useState<number | null>(null)
  const coverage = useQuery({
    queryKey: coverageKey(bookId),
    queryFn: ({ signal }) => getReadingCoverage(bookId, signal),
    retry: false,
  })
  const data = coverage.data
  const total = data?.total ?? 0
  const inspect = page === null ? null : Math.max(1, Math.min(total, page))
  const manifestQuery = useQuery({
    queryKey: readerQueryKeys.manifest(bookId),
    queryFn: ({ signal }) => fetchReaderManifest(bookId, signal),
    enabled: epub && total > 0 && inspect !== null,
    retry: false,
  })
  const manifest = manifestQuery.data?.format === "epub" && manifestQuery.data.fileVersion === data?.fileVersion
    ? manifestQuery.data : null
  const chapter = useMemo(() => {
    if (!manifest || inspect === null) return -1
    return epubVirtualLayout(manifest).starts.findLastIndex(start => start <= inspect)
  }, [inspect, manifest])
  const chapterLabels = useQuery({
    queryKey: ["reader-coverage-labels", bookId, manifest?.fileVersion, chapter],
    queryFn: async ({ signal }) => {
      if (!manifest || chapter < 0 || !manifest.toc.length) return []
      const doc = await readChapterText({
        manifest, index: chapter, signal,
        publisherCssMode: "off",
        resources: new EpubResourceClient(manifest),
      })
      return epubSectionLabels(manifest, chapter, doc)
    },
    enabled: inspect !== null && manifest !== null && chapter >= 0,
    retry: false,
    staleTime: Infinity,
  })

  if (!data || total < 1) {
    return (
      <section className="iread-reading-coverage" aria-label="阅读分布">
        <h2>阅读分布</h2>
        <p role="status">{coverage.isPending ? "正在加载…" : coverage.isError ? "无法加载阅读分布。" : "暂无阅读分布。"}</p>
        {coverage.isError ? <Button size="sm" variant="outline" onClick={() => { void coverage.refetch() }}>重试</Button> : null}
      </section>
    )
  }

  const read = data.ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0)
  const currentRead = inspect !== null && data.ranges.some(([start, end]) => start <= inspect && inspect <= end)
  const label = inspect === null ? null
    : titleForPage(chapterLabels.data ?? [], inspect) ?? titleForPage(data.sections, inspect)
  const pageLabel = inspect === null ? null : `${label ? `${label} · ` : ""}第 ${inspect} ${epub ? "虚拟页" : "页"} · ${currentRead ? "已读" : "未记录"}`

  return (
    <section className="iread-reading-coverage" aria-label="阅读分布">
      <div className="iread-reading-coverage__header">
        <h2>阅读分布</h2>
        <span>已读 {read} / {total} {epub ? "虚拟页" : "页"}</span>
      </div>
      <div className="iread-reading-coverage__track" data-reading-coverage
        role="group" tabIndex={0} aria-label={pageLabel ?? "阅读分布，使用左右方向键查看区段"}
        onFocus={() => setPage(current => current ?? 1)}
        onBlur={() => setPage(null)}
        onPointerLeave={event => {
          if (event.pointerType === "mouse" && document.activeElement !== event.currentTarget) setPage(null)
        }}
        onPointerMove={event => {
          if (event.pointerType !== "mouse") return
          const bounds = event.currentTarget.getBoundingClientRect()
          setPage(Math.floor(total * (event.clientX - bounds.left) / bounds.width) + 1)
        }}
        onPointerDown={event => {
          const bounds = event.currentTarget.getBoundingClientRect()
          setPage(Math.floor(total * (event.clientX - bounds.left) / bounds.width) + 1)
        }}
        onKeyDown={event => {
          const current = inspect ?? 1
          const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 1, End: total }[event.key]
          if (next === undefined) return
          event.preventDefault()
          setPage(Math.min(total, Math.max(1, next)))
        }}>
        <svg width="100%" viewBox={`0 0 ${total} 16`} preserveAspectRatio="none" aria-hidden="true">
          {data.ranges.map(([start, end]) =>
            <rect key={start} x={start - 1} y={0} width={end - start + 1} height={16} data-reading-range={`${start}-${end}`} />,
          )}
          {inspect === null ? null : <line x1={inspect - 0.5} x2={inspect - 0.5} y1={0} y2={16} vectorEffect="non-scaling-stroke" />}
        </svg>
      </div>
      <p className="iread-reading-coverage__label" aria-live="polite">{pageLabel ?? "悬停、点按或使用方向键查看区段。"}</p>
    </section>
  )
}
