import type { EpubReaderManifest } from "../types"

// 与 Foliate SectionProgress 采用同一权重。不能用按页向上取整的阅读范围映射。
const cache = new WeakMap<EpubReaderManifest, ReturnType<typeof buildSections>>()

function buildSections(manifest: EpubReaderManifest) {
  const linear = manifest.formatData.spine.filter(item => item.linear && item.size > 0)
  const total = linear.reduce((sum, item) => sum + item.size, 0)
  let offset = 0
  return linear.map(item => {
    const start = offset / total * 100
    offset += item.size
    return { item, start, end: offset / total * 100 }
  })
}

export function seekSections(manifest: EpubReaderManifest) {
  let sections = cache.get(manifest)
  if (!sections) {
    sections = buildSections(manifest)
    cache.set(manifest, sections)
  }
  return sections
}

export function seekTarget(manifest: EpubReaderManifest, percent: number) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  const sections = seekSections(manifest)
  let low = 0, high = sections.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (sections[mid].end <= percent) low = mid + 1
    else high = mid
  }
  const section = sections[low]
  return section ? { index: section.item.index, fraction: (percent - section.start) / (section.end - section.start) } : null
}

// 分页器用末页序号插值，进度上报则以总页数为分母。选择包含目标的页。
export function seekPageAnchor(fraction: number, pages: number) {
  const count = pages - 2
  return count <= 1 ? 0 : Math.min(1, Math.floor(fraction * count + 1e-9) / (count - 1))
}
