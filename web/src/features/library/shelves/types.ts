import { ApiError, isRecord } from "@/lib/api"

export const SHELF_SYSTEM_KEYS = [
  "reading",
  "unread",
  "finished",
  "recent",
  "quick",
  "metadata_missing",
] as const
export type ShelfSystemKey = (typeof SHELF_SYSTEM_KEYS)[number]

/** 书库当前书架：内置智能范围、手动收藏或系列。 */
export type LibraryShelf =
  | { kind: "system"; key: ShelfSystemKey }
  | { kind: "collection"; collectionId: string }
  | { kind: "series"; name: string }

export interface ShelfScope {
  key: ShelfSystemKey
  label: string
  count: number
}

export interface Collection {
  collectionId: string
  name: string
  description: string | null
  icon: string | null
  color: string | null
  sortOrder: number
  bookCount: number
  createdAt: string
  updatedAt: string
}

export interface SeriesSummary {
  name: string
  count: number
}

export interface ShelvesSnapshot {
  system: ShelfScope[]
  collections: Collection[]
  series: SeriesSummary[]
}

function protocolError(message: string): never {
  throw new ApiError(0, "protocol_error", message, "", {})
}

function readString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string {
  const value = record[key]
  if (typeof value !== "string") {
    protocolError(`服务器返回的${label}无效。`)
  }
  return value
}

function readCount(
  record: Record<string, unknown>,
  key: string,
  label: string,
): number {
  const value = record[key]
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    protocolError(`服务器返回的${label}无效。`)
  }
  return value
}

function readNullableString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string | null {
  const value = record[key]
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== "string") {
    protocolError(`服务器返回的${label}无效。`)
  }
  return value
}

function parseShelfSystemKey(value: string): ShelfSystemKey {
  if (!(SHELF_SYSTEM_KEYS as readonly string[]).includes(value)) {
    protocolError("服务器返回的智能范围无效。")
  }
  return value as ShelfSystemKey
}

export function parseShelfScope(value: unknown): ShelfScope {
  if (!isRecord(value)) {
    protocolError("服务器返回的智能范围无效。")
  }
  return {
    key: parseShelfSystemKey(readString(value, "key", "智能范围")),
    label: readString(value, "label", "智能范围名称"),
    count: readCount(value, "count", "智能范围数量"),
  }
}

export function parseCollection(value: unknown): Collection {
  if (!isRecord(value)) {
    protocolError("服务器返回的收藏无效。")
  }
  return {
    collectionId: readString(value, "collectionId", "收藏编号"),
    name: readString(value, "name", "收藏名称"),
    description: readNullableString(value, "description", "收藏描述"),
    icon: readNullableString(value, "icon", "收藏图标"),
    color: readNullableString(value, "color", "收藏颜色"),
    sortOrder: readCount(value, "sortOrder", "收藏排序"),
    bookCount: readCount(value, "bookCount", "收藏书籍数量"),
    createdAt: readString(value, "createdAt", "收藏创建时间"),
    updatedAt: readString(value, "updatedAt", "收藏更新时间"),
  }
}

function parseSeries(value: unknown): SeriesSummary {
  if (!isRecord(value)) {
    protocolError("服务器返回的系列无效。")
  }
  return {
    name: readString(value, "name", "系列名称"),
    count: readCount(value, "count", "系列数量"),
  }
}

export function parseShelves(value: unknown): ShelvesSnapshot {
  if (!isRecord(value)) {
    protocolError("服务器返回的书架信息无效。")
  }
  if (!Array.isArray(value.system)) {
    protocolError("服务器返回的智能范围列表无效。")
  }
  if (!Array.isArray(value.collections)) {
    protocolError("服务器返回的收藏列表无效。")
  }
  if (!Array.isArray(value.series)) {
    protocolError("服务器返回的系列列表无效。")
  }
  return {
    system: value.system.map(parseShelfScope),
    collections: value.collections.map(parseCollection),
    series: value.series.map(parseSeries),
  }
}

export function parseBookCollections(value: unknown): Collection[] {
  if (!isRecord(value) || !Array.isArray(value.collections)) {
    protocolError("服务器返回的书籍收藏无效。")
  }
  return value.collections.map(parseCollection)
}

export function parseCollectionBooks(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.bookIds)) {
    protocolError("服务器返回的收藏书籍无效。")
  }
  return value.bookIds.map((item) => {
    if (typeof item !== "string") {
      protocolError("服务器返回的收藏书籍编号无效。")
    }
    return item
  })
}
