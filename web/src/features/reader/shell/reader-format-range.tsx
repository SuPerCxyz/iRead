import { useMemo } from "react"

import { comicManifestIndex } from "../comic/manifest"
import { ComicPageLoader } from "../comic/resources"
import { epubVirtualLayout } from "../epub/text-map"
import { pdfLocation } from "../pdf/model"
import type { ReaderLocation, ReaderManifest } from "../types"
import { isEpubReaderEngine, isPdfReaderEngine, type ReaderEngine } from "./engine"
import { pageLocationForManifest } from "./reader-shell-model"
import { ReadingRangePanel, type LoadReadingRangeContent } from "./reading-range-panel"
import type { ReadingRangeUnit } from "./reading-range"

export function ReaderFormatRange({ manifest, engine, location, fetchBookResource, onNavigate }: {
  manifest: ReaderManifest
  engine: ReaderEngine | null
  location: ReaderLocation | null
  fetchBookResource: typeof fetch
  onNavigate: (location: ReaderLocation) => void
}) {
  const source = useMemo((): { unit: ReadingRangeUnit; total: number; load: LoadReadingRangeContent } | null => {
    if (manifest.format === "pdf" && isPdfReaderEngine(engine)) {
      return { unit: "page", total: engine.getPageCount(), load: async (page, signal, canvas) => {
        await engine.renderThumbnail(page, canvas, 360, signal)
        return { kind: "canvas", location: pdfLocation(page, 0, engine.getPageCount(), null) }
      } }
    }
    if (manifest.format === "epub" && isEpubReaderEngine(engine)) {
      return { unit: "epub-page", total: epubVirtualLayout(manifest).total,
        load: (page, signal) => engine.previewRangePage(page, signal) }
    }
    if (manifest.format === "cbz" || manifest.format === "cbr") {
      const loader = new ComicPageLoader(comicManifestIndex(manifest), { fetchImpl: fetchBookResource })
      return { unit: "page", total: manifest.formatData.pageCount, load: async (page, signal) => {
        const { blob } = await loader.fetchPageBlob(page, "screen", signal)
        return { kind: "image", blob }
      } }
    }
    return null
  }, [engine, fetchBookResource, manifest])

  if (!source || source.total <= 0) return null
  return <ReadingRangePanel bookId={manifest.bookId} version={manifest.fileVersion} {...source}
    onJump={(page, target) => {
      const next = target ?? pageLocationForManifest(manifest, page, location, {
        bookId: manifest.bookId, fileVersion: manifest.fileVersion, pageCount: source.total,
      })
      if (next) onNavigate(next)
    }} />
}
