import type { EpubReaderManifest, ReaderTocItem } from "../types"
import type { ReadingSection } from "../reading-tools"
import { chapterFragment } from "./sanitize"
import { buildEpubSearchIndex, type EpubSearchTextPart } from "./search-text"

const BLOCK_ELEMENTS = "address,article,aside,blockquote,caption,dd,div,dl,dt,figcaption,figure,footer," +
  "h1,h2,h3,h4,h5,h6,header,hgroup,hr,li,main,nav,ol,p,pre,section,table,td,th,tr,ul"

interface TextPart {
  node: Text
  start: number
  end: number
}

/** 同一原件始终以正文字符顺序计量，排版及字体不参与位置身份。 */
class EpubTextMap {
  readonly text: string
  private readonly parts: TextPart[] = []
  private readonly starts = new WeakMap<Node, number>()
  private readonly doc: Document

  constructor(doc: Document, omitSvgMetadata = false) {
    this.doc = doc
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION, {
      acceptNode(node) {
        if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT
        const element = node as Element
        const tag = element.localName.toLowerCase()
        if (tag === "script" || tag === "style" || omitSvgMetadata &&
            element.namespaceURI === "http://www.w3.org/2000/svg" && (tag === "title" || tag === "desc")) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_SKIP
      },
    })
    const chunks: string[] = []
    let start = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.nodeValue ?? ""
      if (!value) continue
      this.starts.set(node, start)
      this.parts.push({ node: node as Text, start, end: start + value.length })
      chunks.push(value)
      start += value.length
    }
    this.text = chunks.join("")
  }

  offset(node: Node, offset: number): number {
    const start = this.starts.get(node)
    if (start !== undefined) return start + offset
    const point = this.doc.createRange()
    point.setStart(node, offset)
    point.collapse(true)
    let low = 0, high = this.parts.length
    while (low < high) {
      const middle = (low + high) >>> 1
      const candidate = this.parts[middle].node
      if (point.comparePoint(candidate, candidate.length) < 0) low = middle + 1
      else high = middle
    }
    return this.parts[low]?.start ?? this.text.length
  }

  range(start: number, end: number): Range | null {
    const startPart = this.partFor(start)
    const endPart = this.partFor(end - 1)
    if (!startPart || !endPart) return null
    const range = this.doc.createRange()
    range.setStart(startPart.node, start - startPart.start)
    range.setEnd(endPart.node, end - endPart.start)
    return range
  }

  searchIndex() {
    return buildEpubSearchIndex(this.searchParts())
  }

  private * searchParts(): Iterable<EpubSearchTextPart> {
    const walker = this.doc.createTreeWalker(this.doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION, {
      acceptNode(node) {
        if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT
        const tag = (node as Element).localName.toLowerCase()
        if (tag === "script" || tag === "style") return NodeFilter.FILTER_REJECT
        return tag === "br" || tag === "hr" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      },
    })
    let previousBlock: Element | null = null
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
      const block = element?.closest(BLOCK_ELEMENTS) ?? this.doc.body
      yield {
        text: node.nodeType === Node.ELEMENT_NODE ? " " : node.nodeValue ?? "",
        rawOffset: this.offset(node, 0),
        startsBlock: block !== previousBlock,
      }
      previousBlock = block
    }
  }

  private partFor(offset: number): TextPart | undefined {
    let low = 0, high = this.parts.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.parts[middle].end <= offset) low = middle + 1
      else high = middle
    }
    return this.parts[low]
  }
}

const maps = new WeakMap<Document, EpubTextMap>()

export function epubTextMap(doc: Document): EpubTextMap {
  let map = maps.get(doc)
  if (!map) {
    map = new EpubTextMap(doc)
    maps.set(doc, map)
  }
  return map
}

export function epubPreviewTextMap(doc: Document): EpubTextMap {
  return new EpubTextMap(doc, true)
}

interface EpubVirtualLayout {
  starts: number[]
  sizes: number[]
  total: number
}

const layouts = new WeakMap<EpubReaderManifest, EpubVirtualLayout>()

export function epubVirtualLayout(manifest: EpubReaderManifest): EpubVirtualLayout {
  const cached = layouts.get(manifest)
  if (cached) return cached
  const spine = manifest.formatData.spine
  const bytesPerPage = Math.max(1000, Math.ceil(spine.reduce((sum, item) => sum + item.size, 0) / 800_000))
  const starts: number[] = [], sizes: number[] = []
  let total = 0
  for (const item of spine) {
    starts.push(total + 1)
    const count = Math.max(1, Math.ceil(item.size / bytesPerPage))
    sizes.push(count)
    total += count
  }
  const result = { starts, sizes, total }
  layouts.set(manifest, result)
  return result
}

export function epubVirtualPage(layout: EpubVirtualLayout, index: number, offset: number, length: number): number {
  const count = layout.sizes[index] ?? 1
  return (layout.starts[index] ?? 1) + Math.max(0, Math.min(count - 1, Math.floor(offset * count / Math.max(1, length))))
}

export function epubVirtualPageSection(layout: EpubVirtualLayout, page: number): { index: number; offset: number; count: number } | null {
  if (!Number.isSafeInteger(page) || page < 1 || page > layout.total) return null
  const index = layout.sizes.findIndex((size, i) => page < layout.starts[i] + size)
  return index < 0 ? null : { index, offset: page - layout.starts[index], count: layout.sizes[index] }
}

export function epubVirtualPageSpan(length: number, offset: number, count: number): [number, number] {
  const start = Math.min(length - 1, Math.ceil(offset * length / count))
  return [start, Math.max(start + 1, Math.ceil((offset + 1) * length / count))]
}

export function epubSectionLabels(
  manifest: EpubReaderManifest,
  index: number,
  doc?: Document,
): ReadingSection[] {
  const resource = manifest.formatData.spine[index]
  if (!resource) return []
  const layout = epubVirtualLayout(manifest)
  const map = doc ? epubTextMap(doc) : null
  const sections = new Map<number, string[]>()
  const visit = (items: ReaderTocItem[], parents: string[]) => {
    for (const item of items) {
      const titles = item.title ? [...parents, item.title] : parents
      if (item.resourceId === resource.resourceId && titles.length) {
        const element = doc && item.fragment ? chapterFragment(doc, item.fragment) : null
        if (!item.fragment || element) {
          const offset = element && map ? map.offset(element, 0) : 0
          const page = epubVirtualPage(layout, index, offset, map?.text.length ?? 0)
          sections.set(page, titles)
        }
      }
      visit(item.children, titles)
    }
  }
  visit(manifest.toc, [])
  return [...sections].map(([page, titles]) => ({ page, titles })).sort((a, b) => a.page - b.page)
}
