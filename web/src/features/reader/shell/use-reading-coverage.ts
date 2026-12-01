import { useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"

import { ApiError } from "@/lib/api"
import type { PdfOutlineEntry } from "../pdf"
import { coverageKey, saveReadingCoverage, type ReadingCoverageSample, type ReadingSection } from "../reading-tools"
import type { ReaderEngine } from "./engine"

const DWELL_MS = 2_000
const SAMPLE_MS = 250
const RETRY_MS = 5_000

function outlineSections(items: PdfOutlineEntry[], total: number, parents: string[] = []): ReadingSection[] {
  return items.flatMap(item => {
    const titles = item.title.trim() ? [...parents, item.title.slice(0, 500)] : parents
    const children = outlineSections(item.children, total, titles.slice(-15))
    if (item.page === null || item.page < 1 || item.page > total || !titles.length) return children
    return [{ page: item.page, titles }, ...children]
  })
}

function groupPages(pages: Iterable<number>): ReadingCoverageSample["ranges"] {
  const runs: ReadingCoverageSample["ranges"] = []
  for (const page of [...pages].sort((a, b) => a - b)) {
    const last = runs.at(-1)
    if (last && last[1] + 1 === page) last[1] = page
    else runs.push([page, page])
  }
  return runs
}

/** 只在阅读表面活动且明确取得已渲染区段时推进停留计时。 */
export function useReadingCoverage(
  bookId: string,
  fileVersion: string | null,
  engine: ReaderEngine | null,
  enabled: boolean,
  paused: boolean,
  outline: PdfOutlineEntry[] | null,
) {
  const client = useQueryClient()
  const settings = useRef({ paused, outline })
  const clearExposure = useRef<(() => void) | null>(null)
  useEffect(() => {
    settings.current = { paused, outline }
    if (paused) clearExposure.current?.()
  }, [outline, paused])

  useEffect(() => {
    if (!fileVersion || !engine?.getReadingCoverageSample || !enabled) return
    const version = fileVersion
    const pendingPages = new Set<number>()
    const pendingSections = new Map<number, ReadingSection>()
    const seen = new Set<number>()
    const seenLabels = new Set<number>()
    let exposure = new Map<number, number>()
    let lastSampleAt = 0
    let retryAfter = 0
    let total = 0
    let savedOutline: PdfOutlineEntry[] | null = null
    let writing = false
    let stopped = false

    const reset = () => {
      lastSampleAt = 0
      exposure.clear()
    }
    const flush = async (force = false) => {
      const now = performance.now()
      if (writing || (!force && now < retryAfter) || !total || (!pendingPages.size && !pendingSections.size)) return
      const pages = [...pendingPages].slice(0, 2048)
      const sections = [...pendingSections.values()].slice(0, 256)
      writing = true
      try {
        const result = await saveReadingCoverage(bookId, version, { total, ranges: groupPages(pages), sections })
        for (const page of pages) pendingPages.delete(page)
        for (const section of sections) pendingSections.delete(section.page)
        client.setQueryData(coverageKey(bookId), result)
      } catch (error) {
        if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
          pendingPages.clear()
          pendingSections.clear()
          stopped = true
        } else {
          retryAfter = now + RETRY_MS
        }
      } finally {
        writing = false
      }
    }
    const capture = () => {
      if (stopped) return
      if (settings.current.paused || document.visibilityState !== "visible" || !document.hasFocus()) {
        reset()
        return
      }
      const sample = engine.getReadingCoverageSample?.()
      if (!sample) {
        reset()
        void flush()
        return
      }

      const now = performance.now()
      if (now - lastSampleAt > SAMPLE_MS * 3) exposure.clear()
      lastSampleAt = now
      total = sample.total
      const next = new Map<number, number>()
      let stableExposure = false
      for (const [start, end] of sample.ranges) {
        for (let page = start; page <= end; page++) {
          const since = exposure.get(page) ?? now
          next.set(page, since)
          if (now - since < DWELL_MS) continue
          stableExposure = true
          if (!seen.has(page)) {
            seen.add(page)
            pendingPages.add(page)
          }
        }
      }
      exposure = next
      if (stableExposure) {
        for (const section of sample.sections ?? []) {
          if (!seenLabels.has(section.page)) {
            const titles = section.titles.map(title => title.trim().slice(0, 500)).filter(Boolean).slice(-16)
            if (titles.length) pendingSections.set(section.page, { page: section.page, titles })
            seenLabels.add(section.page)
          }
        }
      }
      const currentOutline = settings.current.outline
      if (seen.size > 0 && currentOutline !== null && currentOutline !== savedOutline) {
        for (const section of outlineSections(currentOutline, total)) pendingSections.set(section.page, section)
        savedOutline = currentOutline
      }
      void flush()
    }

    const timer = window.setInterval(capture, SAMPLE_MS)
    const unsubscribe = engine.subscribeLocation(capture)
    const flushAfterReconnect = () => { void flush(true) }
    document.addEventListener("visibilitychange", reset)
    window.addEventListener("blur", reset)
    window.addEventListener("online", flushAfterReconnect)
    clearExposure.current = reset
    return () => {
      window.clearInterval(timer)
      unsubscribe()
      document.removeEventListener("visibilitychange", reset)
      window.removeEventListener("blur", reset)
      window.removeEventListener("online", flushAfterReconnect)
      clearExposure.current = null
      if (navigator.onLine) void flush(true)
    }
  }, [bookId, client, enabled, engine, fileVersion])
}
