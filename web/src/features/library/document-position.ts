export type DocumentPosition =
  | { kind: "page"; page: number; offset: number }
  | { kind: "line"; line: number; chunk: number; offset: number }

function positionKey(bookId: string) {
  return `iread:document-position:v1:${bookId}`
}

export function readDocumentPosition(bookId: string, fileVersion: string): DocumentPosition | null {
  try {
    const raw = localStorage.getItem(positionKey(bookId))
    if (!raw) return null
    const { version, position } = JSON.parse(raw) as { version?: unknown; position?: DocumentPosition }
    if (version !== fileVersion || !position || !Number.isFinite(position.offset) || position.offset < 0 || position.offset > 1) return null
    if (position.kind === "page" && Number.isSafeInteger(position.page) && position.page >= 1) return position
    if (position.kind === "line" && Number.isSafeInteger(position.line) && position.line >= 1 &&
        Number.isSafeInteger(position.chunk) && position.chunk >= 0) return position
  } catch {
    // 预览不依赖本机存储可用。
  }
  return null
}

export function writeDocumentPosition(bookId: string, fileVersion: string, position: DocumentPosition): void {
  try {
    localStorage.setItem(positionKey(bookId), JSON.stringify({ version: fileVersion, position }))
  } catch {
    // 隐私模式及用量限制不会中断阅读。
  }
}
