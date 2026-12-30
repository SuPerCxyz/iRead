import { customReaderFontId, fetchReaderFont, fontKeys } from "@/features/reader/font-file"
import { fetchBookReaderOverrides } from "@/features/reader/shell/reader-api"
import type { BookReaderOverrides, ReaderProfile } from "@/features/reader/types"
import { isRecord } from "@/lib/api"

import { offlineGeneration } from "./generation"
import {
  type FontFiles, type OfflineBook, type OfflineFonts,
  fontBytes, openOfflineBook, replaceOfflineFonts,
} from "./pack-store"

function fontSettings(values: BookReaderOverrides) {
  const reflow = values.effectiveValues.reflow
  const result: Record<string, string | boolean> = {}
  if (isRecord(reflow)) {
    for (const key of [...fontKeys, "styleMode", "publisherFont"]) {
      const value = reflow[key]
      if (typeof value === "string" || typeof value === "boolean") result[key] = value
    }
  }
  return result
}

function requestedFonts(profiles: OfflineFonts["profiles"]) {
  const ids = Object.values(profiles).flatMap(profile => fontKeys.map(key => customReaderFontId(profile[key])))
  return new Set(ids.filter(id => id !== null))
}

async function collectFonts(profiles: OfflineFonts["profiles"], signal: AbortSignal, pack?: OfflineBook) {
  const files: FontFiles = new Map()
  const sizes: Record<string, number> = {}
  let repaired = false
  for (const id of requestedFonts(profiles)) {
    signal.throwIfAborted()
    let blob = pack && pack.fonts?.sizes[id] ? await fetchReaderFont(id, signal, pack).catch(() => null) : null
    if (!blob) {
      blob = await fetchReaderFont(id, signal).catch(() => null)
      if (blob) repaired = true
    }
    if (!blob) continue // 字体为可选项，保留书籍和其余字体。
    files.set(id, { bytes: await blob.arrayBuffer(), type: blob.type })
    sizes[id] = blob.size
  }
  return { files, repaired, fonts: { profiles, sizes } }
}

export async function downloadBookFonts(pack: OfflineBook, signal: AbortSignal) {
  if (pack.manifest.format !== "epub" || pack.manifest.formatData.rendition.layout === "pre-paginated") return
  const profiles: OfflineFonts["profiles"] = {}
  for (const profile of ["web", "mobile"] as const) {
    signal.throwIfAborted()
    const values = await fetchBookReaderOverrides(pack.book.bookId, profile, signal).catch(() => undefined)
    if (values?.fileVersion === pack.book.fileVersion) profiles[profile] = fontSettings(values)
  }
  const { files, fonts } = await collectFonts(profiles, signal)
  pack.fonts = fonts
  pack.bytes += fontBytes(fonts)
  return files
}

export async function syncBookFonts(bookId: string, profile: ReaderProfile, settings: BookReaderOverrides, signal: AbortSignal) {
  const generation = offlineGeneration()
  if (!generation || settings.bookId !== bookId || settings.profile !== profile) return
  const pack = await openOfflineBook(bookId, generation)
  if (!pack || pack.manifest.format !== "epub" || pack.manifest.formatData.rendition.layout === "pre-paginated" ||
    pack.book.fileVersion !== settings.fileVersion) return
  const current = fontSettings(settings)
  const unchanged = JSON.stringify(current) === JSON.stringify(pack.fonts?.profiles[profile])
  const profiles = { ...pack.fonts?.profiles, [profile]: current }
  const { files, fonts, repaired } = await collectFonts(profiles, signal, pack)
  if (unchanged && !repaired) return
  await replaceOfflineFonts(pack, fonts, files, signal)
}
