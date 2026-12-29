import { ApiError, apiPut } from "@/lib/api"
import {
  getAnnotations, parseAnnotation, sameSelection, type ReaderAnnotation, type ReaderSelection,
} from "@/features/reader/reading-tools"
import {
  createReaderBookmark, deleteReaderBookmark, fetchReaderBookmarkPage, type CreateReaderBookmarkInput,
} from "@/features/reader/shell/reader-api"
import { chapterNodeKey, getChapterFavorites, saveChapterRecord, type ChapterRecord } from "@/features/reader/reading-entries"
import type { AnnotationChange } from "@/features/reader/shell/use-reader-annotations"
import type { ReaderBookmark, ReaderLocation } from "@/features/reader/types"
import { offlineGeneration } from "./access"
import { readTools, writeTools, type OfflineBook } from "./pack-store"

interface PendingAnnotation { original: ReaderAnnotation | null; local: ReaderAnnotation }
export interface ToolSnapshot {
  revision: number
  chapters?: ChapterRecord[]
  chapterChanges?: { local: ChapterRecord; original: ChapterRecord | null }[]
  annotations: ReaderAnnotation[]
  bookmarks: ReaderBookmark[]
  changed: PendingAnnotation[]
  added: CreateReaderBookmarkInput[]
  deleted: ReaderBookmark[]
}

async function annotationsFor(bookId: string, version: string, signal?: AbortSignal, location?: ReaderLocation) {
  const scope = location && ("page" in location.locatorPayload
    ? { page: location.locatorPayload.page } : { spineIndex: location.locatorPayload.spineIndex })
  const annotations: ReaderAnnotation[] = []
  let before: number | undefined
  do {
    const page = await getAnnotations(bookId, before, signal, scope)
    annotations.push(...page.items.filter(item => item.fileVersion === version && item.available))
    before = page.next ?? undefined
  } while (before)
  return annotations
}

export async function bookmarksFor(bookId: string, fileVersion: string, signal?: AbortSignal) {
  const bookmarks: ReaderBookmark[] = []
  let cursor: string | null = null
  do {
    const page = await fetchReaderBookmarkPage(bookId, { fileVersion, cursor, limit: 200 }, signal)
    bookmarks.push(...page.bookmarks)
    cursor = page.nextCursor
  } while (cursor)
  return bookmarks
}

export async function downloadTools(pack: OfflineBook, signal: AbortSignal): Promise<ToolSnapshot> {
  const { bookId, fileVersion } = pack.book
  const text = pack.manifest.format === "pdf" || pack.manifest.format === "epub"
  const [annotations, bookmarks, chapters] = await Promise.all([
    annotationsFor(bookId, fileVersion, signal),
    bookmarksFor(bookId, fileVersion, signal),
    text ? getChapterFavorites(bookId, signal) : null,
  ])
  if (chapters && chapters.fileVersion !== fileVersion) throw new Error("章节版本发生变化，请重新下载。")
  return { revision: 0, annotations, bookmarks, chapters: chapters?.items ?? [], changed: [], added: [], deleted: [] }
}

function chapterMatches(a: ChapterRecord, b: ChapterRecord) {
  return chapterNodeKey(a.target) === chapterNodeKey(b.target)
}

function sameChapterFields(a?: ChapterRecord | null, b?: ChapterRecord | null) {
  return !!a?.saved === !!b?.saved && (a?.note ?? "") === (b?.note ?? "")
}

function patchChapter(state: ToolSnapshot, key: ChapterRecord, replacement: ChapterRecord | null) {
  state.chapters = (state.chapters ?? []).filter(item => !chapterMatches(item, key))
  if (replacement && (replacement.note || replacement.saved)) state.chapters.push(replacement)
}

export async function editLocalChapter(pack: OfflineBook, local: ChapterRecord, expected?: ChapterRecord) {
  const state = await readTools(pack)
  const current = state.chapters?.find(item => chapterMatches(item, local))
  if (current?.id !== expected?.id || !sameChapterFields(current, expected)) throw new Error("本机章节记录已变化，请刷新后重试。")
  const pending = state.chapterChanges?.find(item => chapterMatches(item.local, local))
  const original = pending ? pending.original : current ?? null
  state.chapterChanges = (state.chapterChanges ?? []).filter(item => !chapterMatches(item.local, local))
  const changed = !sameChapterFields(original, local)
  if (changed) state.chapterChanges.push({ original, local })
  patchChapter(state, local, changed ? local : original)
  await writeTools(pack, state)

}

export async function addLocalBookmark(pack: OfflineBook, input: CreateReaderBookmarkInput, location: ReaderLocation) {
  const state = await readTools(pack)
  if (state.added.some(item => item.clientMutationId === input.clientMutationId)) return
  const now = new Date().toISOString()
  state.bookmarks.unshift({ ...location, schemaVersion: 1, fileVersion: input.fileVersion, bookId: pack.book.bookId,
    format: input.format, bookmarkId: input.clientMutationId, revision: "local", label: input.label ?? "离线书签",
    createdAt: now, updatedAt: now })
  state.added.push(input)
  await writeTools(pack, state)
}

export async function removeLocalBookmark(pack: OfflineBook, item: ReaderBookmark) {
  const state = await readTools(pack)
  if (!state.bookmarks.some(mark => mark.bookmarkId === item.bookmarkId && mark.revision === item.revision)) {
    throw new Error("书签已更新，请重新打开核对。")
  }
  state.bookmarks = state.bookmarks.filter(mark => mark.bookmarkId !== item.bookmarkId)
  if (item.revision === "local") state.added = state.added.filter(mark => mark.clientMutationId !== item.bookmarkId)
  else state.deleted.push(item)
  await writeTools(pack, state)
}

function sameFields(a: ReaderAnnotation | null, b: ReaderAnnotation | null) {
  return !!a?.highlighted === !!b?.highlighted && (!a?.highlighted || (a.color ?? "yellow") === (b?.color ?? "yellow")) &&
    !!a?.saved === !!b?.saved && (a?.note ?? "") === (b?.note ?? "")
}

export async function editLocalAnnotation(pack: OfflineBook, change: AnnotationChange) {
  const state = await readTools(pack)
  const selection: ReaderSelection = "item" in change ? { ...change.item, left: 0, top: 0 } : change.selection
  const matches = (item: ReaderAnnotation) => sameSelection(selection, item)
  const current = state.annotations.find(matches)
  if ("item" in change && (!current || !sameFields(current, change.item))) throw new Error("标注已变化，请刷新后重试。")
  const pending = state.changed.find(item => matches(item.local))
  const original = pending ? pending.original : current ?? null
  const local: ReaderAnnotation = { ...pending?.local, ...(current ?? {
    ...selection, id: pending?.local.id ?? -(state.revision + 1), bookId: pack.book.bookId,
    bookTitle: pack.book.title, fileVersion: pack.book.fileVersion, available: true, highlighted: false, saved: false,
  }) }
  if ("note" in change) local.note = change.note.trim()
  else {
    local[change.field] = change.value
    if (change.color) local.color = change.color
  }
  if (!local.saved && !local.highlighted && !local.note) local.color = original?.color ?? "yellow"
  state.changed = state.changed.filter(item => !matches(item.local))
  if (!sameFields(original, local)) state.changed.push({ local, original })
  state.annotations = state.annotations.filter(item => !matches(item))
  const saved = local.highlighted || local.saved || local.note ? local : null
  if (saved) state.annotations.unshift(saved)
  await writeTools(pack, state)
  return saved
}

export type ToolConflict = {
  type: "chapter"
  revision: number
  local: ChapterRecord
  remote: ChapterRecord | null
} | {
  type: "bookmark"
  revision: number
  local: ReaderBookmark
  remote: ReaderBookmark
} | {
  type: "annotation"
  revision: number
  local: ReaderAnnotation
  remote: ReaderAnnotation | null
}

function fields(item: ReaderAnnotation | null) {
  return { color: item?.color ?? "yellow", highlighted: !!item?.highlighted, saved: !!item?.saved, note: item?.note ?? "" }
}

async function sendAnnotation(item: ReaderAnnotation, expected: ReaderAnnotation | null) {
  const data = await apiPut<unknown>("/api/v1/books/" + encodeURIComponent(item.bookId) + "/annotations", {
    fileVersion: item.fileVersion, locatorType: item.location.locatorType, locatorPayload: item.location.locatorPayload,
    rects: item.rects, quote: item.quote, sectionPath: item.sectionPath,
    sectionTitles: item.location.locatorType === "pdf-page" ? item.sectionTitles : undefined,
    expected: { id: expected?.id ?? 0, ...fields(expected) }, desired: fields(item),
  })
  return data === null ? null : parseAnnotation(data)
}

export async function syncTools(pack: OfflineBook, choice?: { conflict: ToolConflict; keepLocal: boolean }): Promise<ToolConflict | null> {
  const state = await readTools(pack)
  if (choice && choice.conflict.revision !== state.revision) throw new Error("本机标注已变化，请重新比较。")
  const { bookId, fileVersion } = pack.book
  function checkAccess() {
    if (pack.generation !== offlineGeneration()) throw new Error("本机授权已撤销。")
  }
  while (state.added.length) {
    checkAccess()
    const input = state.added[0]
    const saved = await createReaderBookmark(bookId, input)
    state.bookmarks = state.bookmarks.filter(item => item.bookmarkId !== input.clientMutationId && item.bookmarkId !== saved.bookmarkId)
    state.bookmarks.unshift(saved)
    state.added.shift()
    await writeTools(pack, state)
  }
  while (state.deleted.length) {
    checkAccess()
    const item = state.deleted[0]
    const resolution = choice?.conflict.type === "bookmark" ? choice.conflict : null
    if (resolution && !choice?.keepLocal) {
      state.bookmarks.unshift(resolution.remote)
      state.deleted.shift()
      choice = undefined
      await writeTools(pack, state)
      continue
    }
    try {
      await deleteReaderBookmark(bookId, resolution?.remote ?? item)
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 412)) throw error
      const remote = (await bookmarksFor(bookId, fileVersion)).find(mark => mark.bookmarkId === item.bookmarkId)
      if (remote) return { type: "bookmark", local: item, remote, revision: state.revision }
    }
    choice = undefined
    state.deleted.shift()
    await writeTools(pack, state)
  }
  while (state.changed.length) {
    checkAccess()
    const { local, original } = state.changed[0]
    const matches = (item: ReaderAnnotation) => sameSelection({ ...local, left: 0, top: 0 }, item)
    let saved: ReaderAnnotation | null
    try {
      const resolution = choice?.conflict.type === "annotation" ? choice.conflict : null
      saved = resolution && !choice?.keepLocal ? resolution.remote : await sendAnnotation(local, resolution ? resolution.remote : original)
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "annotation_conflict") throw error
      const remote = (await annotationsFor(bookId, fileVersion, undefined, local.location)).find(matches) ?? null
      if (!sameFields(local, remote)) return { type: "annotation", local, remote, revision: state.revision }
      saved = remote
    }
    state.annotations = state.annotations.filter(item => !matches(item))
    if (saved) state.annotations.unshift(saved)
    choice = undefined
    state.changed.shift()
    await writeTools(pack, state)
  }
  while (state.chapterChanges?.length) {
    checkAccess()
    const { local, original } = state.chapterChanges[0]
    let saved: ChapterRecord | null
    try {
      const resolution = choice?.conflict.type === "chapter" ? choice.conflict : null
      saved = resolution && !choice?.keepLocal ? resolution.remote :
        await saveChapterRecord(bookId, fileVersion, local, resolution ? resolution.remote : original)
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "annotation_conflict") throw error
      const chapters = await getChapterFavorites(bookId)
      if (chapters.fileVersion !== fileVersion) throw new Error("原件版本已变化，请导出未决修改。", { cause: error })
      const remote = chapters.items.find(item => chapterMatches(item, local)) ?? null
      if (!sameChapterFields(local, remote)) return { type: "chapter", local, remote, revision: state.revision }
      saved = remote
    }
    patchChapter(state, local, saved)
    choice = undefined
    state.chapterChanges.shift()
    await writeTools(pack, state)
  }
  return null
}
