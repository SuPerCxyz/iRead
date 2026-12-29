import { beforeEach, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/api"
import { getChapterFavorites, saveChapterRecord, type ChapterRecord } from "@/features/reader/reading-entries"

import { readTools, writeTools, type OfflineBook } from "./pack-store"
import { editLocalChapter, syncTools, type ToolSnapshot } from "./tool-edits"

vi.mock("./access", () => ({ offlineGeneration: () => "active" }))
vi.mock("./pack-store", () => ({ readTools: vi.fn(), writeTools: vi.fn() }))
vi.mock("@/features/reader/reading-entries", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/reader/reading-entries")>(),
  getChapterFavorites: vi.fn(), saveChapterRecord: vi.fn(),
}))

const pack = { book: { bookId: "sample", fileVersion: "edition" }, generation: "active" } as OfflineBook
const chapter: ChapterRecord = { target: { source: "epub-toc", path: [0] }, title: "序章", id: 12, saved: true, note: "" }
const empty = { ...chapter, id: 0, saved: false }
const conflict = new ApiError(409, "annotation_conflict", "位置已更新", "", {})
let snapshot: ToolSnapshot
beforeEach(() => {
  vi.resetAllMocks()
  // 旧版已下载副本没有 chapters 和 chapterChanges 两项。
  snapshot = { revision: 0, annotations: [], bookmarks: [], added: [], deleted: [], changed: [] }
  vi.mocked(readTools).mockImplementation(async () => structuredClone(snapshot))
  vi.mocked(writeTools).mockImplementation(async (_, next) => {
    next.revision++
    snapshot = structuredClone(next)
  })
})

it("旧版副本新建纯笔记，离线多次编辑仍以不存在为原值，清空后无待提交记录", async () => {
  const first = { ...empty, note: "甲" }
  const next = { ...empty, note: "乙" }
  await editLocalChapter(pack, first)
  await editLocalChapter(pack, next, first)
  expect(snapshot.chapterChanges).toEqual([{ local: next, original: null }])
  await expect(editLocalChapter(pack, first, first)).rejects.toThrow("已变化")
  await editLocalChapter(pack, empty, next)
  expect(snapshot.chapters).toEqual([])
  expect(snapshot.chapterChanges).toEqual([])
})

it("取消收藏再复原，保留原有服务端编号", async () => {
  snapshot.chapters = [chapter]
  await editLocalChapter(pack, empty, chapter)
  await editLocalChapter(pack, { ...chapter, id: 0 })
  expect(snapshot.chapterChanges).toEqual([])
  expect(snapshot.chapters).toEqual([chapter])
})

it("响应丢失后服务器已有相同笔记时接纳新编号", async () => {
  const local = { ...empty, note: "丢失响应" }
  await editLocalChapter(pack, local)
  vi.mocked(saveChapterRecord).mockRejectedValue(conflict)
  vi.mocked(getChapterFavorites).mockResolvedValue({ fileVersion:"edition", items:[{ ...local, id: 28 }] })
  expect(await syncTools(pack)).toBeNull()
  expect(snapshot.chapters?.[0].id).toBe(28)
  expect(snapshot.chapterChanges).toEqual([])
})

it("冲突选择失效时不写入，原件换版时保留本机副本", async () => {
  const local = { ...empty, note:"未同步" }
  await editLocalChapter(pack, local)
  vi.mocked(saveChapterRecord).mockRejectedValue(conflict)
  vi.mocked(getChapterFavorites).mockResolvedValue({fileVersion:"edition",items:[chapter]})
  const comparison = await syncTools(pack)
  expect(comparison?.type).toBe("chapter")
  await editLocalChapter(pack, { ...local, note:"再次编辑" }, local)
  await expect(syncTools(pack, {conflict:comparison!, keepLocal:true})).rejects.toThrow("已变化")
  expect(saveChapterRecord).toHaveBeenCalledTimes(1)
  vi.mocked(getChapterFavorites).mockResolvedValue({fileVersion:"new", items:[]})
  await expect(syncTools(pack)).rejects.toThrow("原件版本已变化")
  expect(snapshot.chapterChanges?.[0].local.note).toBe("再次编辑")
})
