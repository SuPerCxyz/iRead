import { ApiError, apiRequest, isRecord } from "@/lib/api"

import { fetchDocumentPreview, type DocumentPreview } from "./document-preview"

export type DocumentPosition =
  | { kind: "page"; page: number; offset: number }
  | { kind: "line"; line: number; chunk: number; offset: number }

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

export function isDocumentPosition(value: unknown): value is DocumentPosition {
  if (!isRecord(value) || typeof value.offset !== "number" || !Number.isFinite(value.offset) || value.offset < 0 || value.offset > 1) return false
  return value.kind === "page" ? positive(value.page) :
    value.kind === "line" && positive(value.line) && (value.chunk === 0 || positive(value.chunk))
}

interface StoredPosition {
  version: string
  position: DocumentPosition
  pending?: number
}

function readStored(key: string, version: string): StoredPosition | null {
  try {
    const record: unknown = JSON.parse(localStorage.getItem(key) ?? "null")
    if (!isRecord(record) || record.version !== version || !isDocumentPosition(record.position)) return null
    const pending = record.pending === 0 || positive(record.pending) ? record.pending : undefined
    return { version, position: record.position, pending }
  } catch {
    return null
  }
}

function versionOf(preview: DocumentPreview) {
  return preview.kind === "pdf" ? preview.previewVersion : preview.fileVersion
}

export function samePosition(a: DocumentPosition | null, b: DocumentPosition | null) {
  if (!a || !b || a.offset !== b.offset) return a === b
  if (a.kind === "page") return b.kind === "page" && a.page === b.page
  return b.kind === "line" && a.line === b.line && a.chunk === b.chunk
}

export type PositionIssue = { type: "error" } | { type: "changed" } | { type: "conflict"; remote: DocumentPreview }

// 每次打开只保留一个在途写入。失败时保留原始修订号，跨设备有新进度必须先选择。
export function documentSession(preview: DocumentPreview, onIssue: (issue: PositionIssue | null) => void, target?: number) {
  const key = "iread:document-position:v1:" + preview.bookId
  const version = versionOf(preview)
  const stored = readStored(key, version)
  let pending = stored?.pending !== undefined && !samePosition(stored.position, preview.position)
  let revision = pending ? stored?.pending ?? preview.revision : preview.revision
  const cleared = preview.revision > 0 && !preview.position
  const initial = (pending ? stored?.position : preview.position ?? (cleared ? null : stored?.position)) ?? null
  let current = initial
  let migrate = Boolean(stored && !cleared && !preview.position && !pending)
  let timer: number | undefined
  let sending = false
  let paused = false
  const persist = () => {
    if (!current) return
    try {
      localStorage.setItem(key, JSON.stringify({ version, position: current, pending: pending ? revision : undefined }))
    } catch { /* 存储受限时仍可在线保存。 */ }
  }
  async function flush() {
    window.clearTimeout(timer)
    if (paused || sending || !pending || !current) return
    const position = current
    sending = true
    try {
      const response = await apiRequest<unknown>(`/api/v1/books/${encodeURIComponent(preview.bookId)}/document-position`, {
        method: "PUT", keepalive: true,
        body: { position, baseRevision: revision, fileVersion: preview.fileVersion,
          previewVersion: preview.kind === "pdf" ? preview.previewVersion : undefined },
      })
      if (!isRecord(response) || !positive(response.revision) || !isDocumentPosition(response.position)) throw new Error("无法确认阅读位置")
      revision = response.revision
      pending = !samePosition(position, current)
      persist()
    } catch (error) {
      paused = true
      if (error instanceof ApiError && error.status === 409) {
        const remote = await fetchDocumentPreview(preview.bookId, new AbortController().signal).catch(() => null)
        if (remote && versionOf(remote) !== version) onIssue({ type: "changed" })
        else if (remote && samePosition(remote.position, position)) {
          revision = remote.revision
          pending = !samePosition(position, current)
          persist()
          paused = false
        } else onIssue(remote ? { type: "conflict", remote } : { type: "error" })
      } else onIssue({ type: "error" })
    } finally {
      sending = false
      if (!paused && pending) void flush()
    }
  }
  return {
    pendingBeforeJump: !!target && pending,
    initial: !target || pending ? initial : preview.kind === "pdf"
      ? { kind: "page" as const, page: target, offset: 0 }
      : { kind: "line" as const, line: target, chunk: -1, offset: 0 },
    begin() {
      if (stored?.pending !== undefined && !pending) persist()
      void flush()
    },
    flush,
    save(position: DocumentPosition) {
      if (samePosition(position, current) && !migrate) return
      migrate = false
      current = position
      pending = true
      persist()
      window.clearTimeout(timer)
      timer = window.setTimeout(flush, 450)
    },
    retry(remote?: DocumentPreview) {
      if (remote) revision = remote.revision
      paused = false
      onIssue(null)
      void flush()
    },
    useRemote(remote: DocumentPreview) {
      paused = true
      const previous = current
      const before = readStored(key, version)
      current = remote.position
      pending = false
      if (!before || before.pending !== revision || !samePosition(before.position, previous)) return
      if (current) persist()
      else {
        // 仅删除本次明确放弃的旧位置，其他标签页后写入的待同步记录不能一并清除。
        try { localStorage.removeItem(key) } catch { /* 存储受限 */ }
      }
    },
    current: () => current,
  }
}

export type DocumentSession = ReturnType<typeof documentSession>
