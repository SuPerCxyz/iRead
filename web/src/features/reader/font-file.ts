import { authorizedBookFetch } from "@/features/offline/access"
import { readOfflineFont, removeOfflineFont, type OfflineBook } from "@/features/offline/pack-store"

export const MAX_READER_FONT_SIZE = 32 << 20
export const FONT_ID = /^[0-9a-f]{64}$/
export const FONT_TYPES = ["woff2", "ttf", "otf"] as const
export const FONT_API_PATH = "/api/v1/reader-fonts"
export const fontKeys = ["fontFamily", "latinFontFamily", "headingFontFamily", "codeFontFamily"]

export function customReaderFontId(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("custom:")) return null
  const id = value.slice("custom:".length)
  return FONT_ID.test(id) ? id : null
}

export async function fontDigest(blob: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}

export async function fetchReaderFont(id: string, signal: AbortSignal, pack?: OfflineBook | null) {
  if (!FONT_ID.test(id)) throw new Error("字体编号无效")
  let data: Blob | null
  if (pack) {
    data = await readOfflineFont(pack, id)
  } else {
    const response = await authorizedBookFetch(`${FONT_API_PATH}/${id}`, {
      signal, cache: "no-store", credentials: "same-origin", redirect: "error",
    })
    if (response.status === 404) await removeOfflineFont(id).catch(() => undefined)
    if (!response.ok) throw new Error("无法读取字体文件")
    data = await response.blob()
  }
  if (!data || !FONT_TYPES.some(format => data?.type === `font/${format}`) ||
    !data.size || data.size > MAX_READER_FONT_SIZE ||
    ((pack || crypto.subtle) && await fontDigest(data) !== id)) throw new Error("字体缺失或已损坏")
  return data
}
