const formatDirectory = {
  epub: { label: "EPUB", reading: "reader" },
  mobi: { label: "MOBI", reading: "reader" },
  azw3: { label: "AZW3", reading: "reader" },
  fb2: { label: "FB2", reading: "reader" },
  "fb2.zip": { label: "FB2.ZIP", reading: "reader" },
  pdf: { label: "PDF", reading: "reader" },
  cbz: { label: "CBZ", reading: "reader" },
  cbr: { label: "CBR", reading: "reader" },
  md: { label: "Markdown", reading: "preview", aliases: ["markdown"] },
  txt: { label: "TXT", reading: "preview" },
  docx: { label: "DOCX", reading: "preview" },
  doc: { label: "DOC", reading: "preview" },
  rtf: { label: "RTF", reading: "preview" },
  odt: { label: "ODT", reading: "preview" },
} as const

export type BookFormat = keyof typeof formatDirectory
export type DocumentFormat = {
  [Format in BookFormat]: (typeof formatDirectory)[Format]["reading"] extends "preview" ? Format : never
}[BookFormat]

export const BOOK_FORMATS = Object.keys(formatDirectory) as BookFormat[]
export const FORMAT_LABELS = Object.fromEntries(
  BOOK_FORMATS.map((format) => [format, formatDirectory[format].label]),
) as Record<BookFormat, string>
export const BOOK_FORMAT_NAMES = BOOK_FORMATS.map((format) => FORMAT_LABELS[format]).join("、")

const formatsByExtension = new Map<string, BookFormat>(BOOK_FORMATS.flatMap((format) => {
  const entry = formatDirectory[format]
  const extensions = "aliases" in entry ? [format, ...entry.aliases] : [format]
  return extensions.map((extension) => [extension, format] as const)
}))

export const BOOK_UPLOAD_EXTENSIONS = [...formatsByExtension.keys()].map((extension) => `.${extension}`)

export function isBookFormat(value: unknown): value is BookFormat {
  return typeof value === "string" && Object.hasOwn(formatDirectory, value)
}

export function isDocumentFormat(value: unknown): value is DocumentFormat {
  return isBookFormat(value) && formatDirectory[value].reading === "preview"
}

export const DOCUMENT_FORMATS = BOOK_FORMATS.filter(isDocumentFormat)

export function bookFormatForExtension(value: string | null): BookFormat | null {
  if (value === null) return null
  return formatsByExtension.get(value.trim().toLowerCase().replace(/^\./, "")) ?? null
}


// 保留书库和原件格式，正文使用相同的可重排清单与定位协议。
export function reflowableFormat(value: string) {
  return ["epub", "mobi", "azw3", "fb2", "fb2.zip"].includes(value)
}
