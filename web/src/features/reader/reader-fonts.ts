import { useQuery } from "@tanstack/react-query"
import { useEffect, useMemo, useState } from "react"

import { syncBookFonts } from "@/features/offline/book-fonts"
import { removeOfflineFont, type OfflineBook } from "@/features/offline/pack-store"
import { apiGet, apiPost, apiRequest, isRecord } from "@/lib/api"

import { EPUB_CUSTOM_FONT_NAME } from "./epub/types"
import type { ReaderSettingField } from "./shell/settings-model"
import type { BookReaderOverrides, ReaderProfile } from "./types"
import { customReaderFontId, fetchReaderFont, fontKeys, FONT_API_PATH, FONT_ID, FONT_TYPES, MAX_READER_FONT_SIZE } from "./font-file"

export { customReaderFontId, MAX_READER_FONT_SIZE }
export const readerFontsKey = ["reader-fonts"] as const

export interface ReaderFont {
  id: string
  name: string
  format: (typeof FONT_TYPES)[number]
}

function parseReaderFont(data: unknown): ReaderFont {
  if (
    !isRecord(data) || typeof data.id !== "string" || !FONT_ID.test(data.id) ||
    typeof data.name !== "string" || data.name.trim() === "" ||
    (data.format !== "woff2" && data.format !== "ttf" && data.format !== "otf")
  ) {
    throw new Error("字体数据无效")
  }
  return { id: data.id, name: data.name, format: data.format }
}

export function fieldWithReaderFonts(field: ReaderSettingField, value: unknown, fonts: ReaderFont[]): ReaderSettingField {
  if (!fontKeys.includes(field.key)) return field
  const options = fonts.map(font => ({ value: `custom:${font.id}`, label: font.name }))
  const selected = customReaderFontId(value)
  if (selected !== null && !fonts.some(font => font.id === selected)) {
    options.push({ value: `custom:${selected}`, label: "自定义字体（暂不可用）" })
  }
  return { ...field, options: [...(field.options ?? []), ...options] }
}

export function useReaderFonts(enabled = true) {
  return useQuery({
    queryKey: readerFontsKey,
    enabled,
    queryFn: async ({ signal }) => {
      const data = await apiGet<unknown>(FONT_API_PATH, signal)
      if (!Array.isArray(data)) throw new Error("字体列表无效")
      return data.map(parseReaderFont)
    },
  })
}

export async function uploadReaderFont(file: File): Promise<ReaderFont> {
  if (file.size > MAX_READER_FONT_SIZE) throw new Error("字体文件不能超过 32 MiB")
  try {
    await new FontFace(EPUB_CUSTOM_FONT_NAME, await file.arrayBuffer()).load()
  } catch {
    throw new Error("请选择有效的 WOFF2、TTF 或 OTF 字体文件。")
  }
  const data = new FormData()
  data.append("font", file)
  return parseReaderFont(await apiPost<unknown>(FONT_API_PATH, data))
}

export async function deleteReaderFont(id: string) {
  await apiRequest<void>(`${FONT_API_PATH}/${id}`, { method: "DELETE" })
  return removeOfflineFont(id).then(() => true, () => false)
}

export function useReflowFontValues(bookId: string, profile: ReaderProfile, settings: BookReaderOverrides | undefined, pack?: OfflineBook | null) {
  useEffect(() => {
    if (pack || !settings) return
    const controller = new AbortController()
    void syncBookFonts(bookId, profile, settings, controller.signal).catch(() => undefined)
    return () => controller.abort()
  }, [bookId, profile, settings, pack])

  const reflow = pack?.fonts?.profiles[profile]
  return useMemo(() => reflow ? { reflow } : undefined, [reflow])
}

interface LoadedReaderFont {
  url: string
  face: FontFace
}

export function useReaderFont(id: string | null, pack?: OfflineBook | null) {
  const query = useQuery({
    queryKey: [...readerFontsKey, id, pack?.id],
    networkMode: "always",
    gcTime: 0,
    enabled: id !== null,
    retry: false,
    queryFn: ({ signal }) => fetchReaderFont(id ?? "", signal, pack),
  })
  const data = query.isError ? undefined : query.data
  const [rendered, setRendered] = useState<{ data: Blob; loaded: LoadedReaderFont | null } | null>(null)

  useEffect(() => {
    if (data === undefined) return
    const url = URL.createObjectURL(data)
    let active = true
    void Promise.resolve()
      .then(async () => {
        const face = new FontFace(EPUB_CUSTOM_FONT_NAME, `url("${url}")`)
        await face.load()
        if (active) setRendered({ data, loaded: { url, face } })
      })
      .catch(() => {
        if (active) setRendered({ data, loaded: null })
      })
    return () => {
      active = false
      URL.revokeObjectURL(url)
    }
  }, [data])

  const result = rendered?.data === data ? rendered : null
  return {
    font: result?.loaded ?? null,
    failed: id !== null && (query.isError || result?.loaded === null),
  }
}
