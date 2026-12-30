import { seekSections, seekTarget } from "../epub/seek"
import type { PdfChapterTarget, PdfOutlineEntry } from "../pdf/outline"
import { locatorPage, pageForProgressPercent, progressPercentForPage } from "../types"
import type { EpubReaderManifest, ReaderLocation, ReaderManifest } from "../types"
import { flattenPdfOutline, flattenToc, locationForTocEntry } from "./toc"

interface Chapter {
  id: string
  title: string
  position: number
  start: number
  fragment?: string
  destination?: PdfChapterTarget
  target: ReaderLocation
}

function epubChapters(manifest: EpubReaderManifest) {
  const sections = seekSections(manifest)
  const normalize = (href: string) => href.replace(/^\.\//, "").split("#")[0]
  const ids = new Map(sections.map(row => [row.item.resourceId, row]))
  const paths = new Map(sections.map(row => [normalize(row.item.href), row]))
  const seen = new Set<string>()
  const chapters: Chapter[] = []
  function add(section: typeof sections[number], id: string, title: string, fragment: string) {
    const { item: { index, resourceId, href }, start } = section
    const key = index + "#" + fragment
    if (seen.has(key)) return
    seen.add(key)
    chapters.push({ id, title: title.trim() || sectionTitle(index), position: index, start, fragment,
      target: { locatorType: "epub-anchor", progressPercent: start, locatorPayload: {
        locatorVersion: 1, spineIndex: index, resourceId, href, anchorId: fragment || null,
        chapterProgress: 0, textQuote: null,
      } },
    })
  }
  for (const { item, id } of flattenToc(manifest.toc)) {
    const section = item.resourceId ? ids.get(item.resourceId) : paths.get(normalize(item.href))
    if (section) add(section, id, item.title, item.fragment)
  }
  if (!chapters.length) for (const section of sections) add(section, "section-" + section.item.index, "", "")
  return chapters.sort((a, b) => a.position - b.position)
}

function sectionTitle(index: number) {
  return "第 " + (index + 1) + " 节"
}

function pdfChapters(manifest: ReaderManifest, count: number, outline?: PdfOutlineEntry[]) {
  const chapters: Chapter[] = []
  const seen = new Set<number>()
  function add(id: string, title: string, page: number | null, destination?: PdfChapterTarget) {
    if (page === null || !Number.isInteger(page) || page < 1 || page > count || seen.has(page)) return
    seen.add(page)
    const start = progressPercentForPage(page, count)
    chapters.push({ id, title: title.trim() || "第 " + page + " 页", position: page, start, destination,
      target: { locatorType: "pdf-page", progressPercent: start, locatorPayload: {
        locatorVersion: 1, page, pageOffset: 0, relativeViewport: null, view: null,
      } },
    })
  }
  if (outline) for (const { entry, id } of flattenPdfOutline(outline)) {
    if (!entry.url) add(id, entry.title, entry.page, entry.destination)
  }
  if (!chapters.length) for (const { item, id } of flattenToc(manifest.toc)) {
    const location = locationForTocEntry(manifest, item, null)
    if (location) add(id, item.title, locatorPage(location))
  }
  return chapters.sort((a, b) => a.position - b.position)
}

const cache = new WeakMap<ReaderManifest, {
  count: number
  outline?: PdfOutlineEntry[]
  chapters: Chapter[]
  ticks: number[]
}>()

function chapterList(manifest: ReaderManifest | null, total: number | null, outline?: PdfOutlineEntry[]) {
  if (!manifest) return { chapters: [], ticks: [], count: 0 }
  const count = total || (manifest.format !== "epub" ? manifest.formatData.pageCount : 0)
  const cached = cache.get(manifest)
  if (cached?.count === count && cached.outline === outline) return cached
  const chapters = manifest.format === "epub" ? epubChapters(manifest) :
    manifest.format === "pdf" ? pdfChapters(manifest, count, outline) : []
  // 只画已知的真实边界。相距不足半个百分点时合并，限制长书拖动时的 SVG 节点数。
  const ticks: number[] = []
  for (const { start, fragment } of chapters) {
    if (!fragment && start > 0 && start < 100 && start - (ticks.at(-1) ?? -1) >= 0.5) ticks.push(start)
  }
  const result = { count, outline, chapters, ticks }
  cache.set(manifest, result)
  return result
}

function chapterAt(chapters: Chapter[], position: number, tocId?: string | null) {
  let low = 0, high = chapters.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (chapters[mid].position < position) low = mid + 1
    else high = mid
  }
  if (chapters[low]?.position !== position) return low - 1
  if (tocId) {
    for (let i = low; chapters[i]?.position === position; i++) if (chapters[i].id === tocId) return i
  }
  // 未加载的多个页内锚点没有可用的文字偏移，不能从字节权重猜中哪一个。
  return chapters[low].fragment ? low - 1 : low
}

function describe(chapters: Chapter[], index: number, spineIndex: number | null) {
  const current = chapters[index]
  const next = chapters[index + 1]
  const unknown = spineIndex !== null && next?.position === spineIndex && !!next.fragment && current?.position !== spineIndex
  const title = unknown || (!current && spineIndex !== null) ? sectionTitle(spineIndex) : current?.title ?? null
  const chapterEnd = !current || unknown || next?.fragment ? null : next?.start ?? 100
  return { title, chapterEnd }
}

export function getProgressPreview(manifest: ReaderManifest, percent: number, pageCount: number | null, outline?: PdfOutlineEntry[]) {
  const { chapters, count } = chapterList(manifest, pageCount, outline)
  const page = manifest.format !== "epub" && count > 0 ? pageForProgressPercent(percent, count) : null
  const spineIndex = manifest.format === "epub" ? seekTarget(manifest, percent)?.index ?? null : null
  const { title, chapterEnd } = describe(chapters, chapterAt(chapters, page ?? spineIndex ?? -1), spineIndex)
  return { percent, page, spineIndex, chapter: title, chapterEnd }
}

export function getChapterNavigation(manifest: ReaderManifest | null, location: ReaderLocation | null, pageCount: number | null,
  outline?: PdfOutlineEntry[], epubTocId?: string | null) {
  const { chapters, ticks } = chapterList(manifest, pageCount, outline)
  const spineIndex = location?.locatorType === "epub-cfi" || location?.locatorType === "epub-anchor" ? location.locatorPayload.spineIndex : null
  const index = chapterAt(chapters, spineIndex ?? (location && locatorPage(location)) ?? -1, epubTocId)
  const previous = chapters[index - 1], next = chapters[index + 1]
  return { ...describe(chapters, index, spineIndex), hasChapters: chapters.length > 0, ticks,
    previous: previous?.target ?? null, next: next?.target ?? null,
    previousDestination: previous?.destination, nextDestination: next?.destination,
  }
}
