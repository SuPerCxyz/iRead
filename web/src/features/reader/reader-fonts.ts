import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"

import { authorizedBookFetch } from "@/features/offline/access"
import { apiGet, apiPost, apiRequest, isRecord } from "@/lib/api"

import { EPUB_CUSTOM_FONT_NAME } from "./epub/types"
import type { ReaderSettingField } from "./shell/settings-model"

export const readerFontsKey = ["reader-fonts"] as const
export const MAX_READER_FONT_SIZE = 32 << 20
const FONT_ID = /^[0-9a-f]{64}$/
const FONT_TYPES = ["woff2", "ttf", "otf"] as const
const FONT_API_PATH = "/api/v1/reader-fonts"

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

export function customReaderFontId(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("custom:")) return null
  const id = value.slice("custom:".length)
  return FONT_ID.test(id) ? id : null
}

export function fieldWithReaderFonts(field: ReaderSettingField, value: unknown, fonts: ReaderFont[]): ReaderSettingField {
  if (field.key !== "fontFamily") return field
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
  const data = new FormData()
  data.append("font", file)
  return parseReaderFont(await apiPost<unknown>(FONT_API_PATH, data))
}

export function deleteReaderFont(id: string) {
  return apiRequest<void>(`${FONT_API_PATH}/${id}`, { method: "DELETE" })
}

async function fetchReaderFont(id: string, signal: AbortSignal): Promise<Blob> {
  const response = await authorizedBookFetch(`${FONT_API_PATH}/${id}`, {
    signal,
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
  })
  if (!response.ok || !FONT_TYPES.some(format => response.headers.get("Content-Type") === `font/${format}`)) {
    throw new Error("无法读取字体文件")
  }
  const data = await response.blob()
  if (data.size === 0 || data.size > MAX_READER_FONT_SIZE) throw new Error("字体文件大小无效")
  return data
}

interface LoadedReaderFont {
  url: string
  face: FontFace
}

export function useReaderFont(id: string | null) {
  const query = useQuery({
    queryKey: [...readerFontsKey, id],
    enabled: id !== null,
    retry: false,
    queryFn: ({ signal }) => fetchReaderFont(id ?? "", signal),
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
    failed: query.isError || result?.loaded === null,
  }
}
