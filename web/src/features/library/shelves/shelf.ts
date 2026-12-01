import {
  SHELF_SYSTEM_KEYS,
  type LibraryShelf,
  type ShelfSystemKey,
  type ShelvesSnapshot,
} from "./types"

export type { LibraryShelf } from "./types"

const SYSTEM_PREFIX = "system:"
const COLLECTION_PREFIX = "collection:"
const SERIES_PREFIX = "series:"

const COLLECTION_ID_PATTERN = /^[0-9a-fA-F]{32}$/

/** 校验书架名称：服务端 trim 后要求 1–100 个字符且不含 NUL。 */
export function normalizeCollectionName(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.includes("\u0000")) {
    return null
  }
  const length = Array.from(trimmed).length
  if (length < 1 || length > 100) {
    return null
  }
  return trimmed
}

export function collectionNameError(value: string): string | null {
  if (value.trim().length === 0) {
    return "书架名称不能为空。"
  }
  if (Array.from(value.trim()).length > 100) {
    return "书架名称不能超过 100 个字符。"
  }
  if (value.includes("\u0000")) {
    return "书架名称包含无效字符。"
  }
  return null
}

export function isShelfSystemKey(value: string): value is ShelfSystemKey {
  return (SHELF_SYSTEM_KEYS as readonly string[]).includes(value)
}

/**
 * 解析 URL `shelf` 参数。使用前缀后的第一个冒号切分，
 * 因此系列名中的冒号（如「三体: 地球往事」）会完整保留。
 * 传入值应已由 URLSearchParams 解码，这里不再二次解码。
 */
export function parseShelfParam(value: string | null): LibraryShelf | null {
  if (value === null) {
    return null
  }
  const raw = value.trim()
  if (raw.length === 0) {
    return null
  }
  const lower = raw.toLowerCase()
  if (lower === "favorites") {
    return { kind: "favorites" }
  }
  if (lower.startsWith(SYSTEM_PREFIX)) {
    const key = raw.slice(SYSTEM_PREFIX.length).trim().toLowerCase()
    return isShelfSystemKey(key) ? { kind: "system", key } : null
  }
  if (lower.startsWith(COLLECTION_PREFIX)) {
    const collectionId = raw.slice(COLLECTION_PREFIX.length).trim()
    if (!COLLECTION_ID_PATTERN.test(collectionId)) {
      return null
    }
    return { kind: "collection", collectionId: collectionId.toLowerCase() }
  }
  if (lower.startsWith(SERIES_PREFIX)) {
    const name = raw.slice(SERIES_PREFIX.length).trim()
    if (name.length === 0 || Array.from(name).length > 200) {
      return null
    }
    return { kind: "series", name }
  }
  return null
}

/** 序列化为 URL 参数值；内部不含 `&`/`=`/`?`，交给 URLSearchParams 编码。 */
export function shelfParamValue(shelf: LibraryShelf): string {
  switch (shelf.kind) {
    case "system":
      return `${SYSTEM_PREFIX}${shelf.key}`
    case "collection":
      return `${COLLECTION_PREFIX}${shelf.collectionId}`
    case "series":
      return `${SERIES_PREFIX}${shelf.name}`
    case "favorites":
      return "favorites"
  }
}

export function shelfHref(shelf: LibraryShelf | null): string {
  return shelf === null ? "/library" : `/library?shelf=${encodeURIComponent(shelfParamValue(shelf))}`
}

export function sameShelf(
  left: LibraryShelf | null,
  right: LibraryShelf | null,
): boolean {
  if (left === null || right === null) {
    return left === right
  }
  if (left.kind !== right.kind) {
    return false
  }
  if (left.kind === "system" && right.kind === "system") {
    return left.key === right.key
  }
  if (left.kind === "collection" && right.kind === "collection") {
    return left.collectionId === right.collectionId
  }
  if (left.kind === "series" && right.kind === "series") {
    return left.name === right.name
  }
  return left.kind === "favorites" && right.kind === "favorites"
}

/** 书架标题与数量；书架缺失时回退到 URL 标识，避免显示空白。 */
export function shelfTitle(
  shelf: LibraryShelf,
  shelves: ShelvesSnapshot | undefined,
): string {
  switch (shelf.kind) {
    case "system": {
      const match = shelves?.system.find((item) => item.key === shelf.key)
      return match?.label ?? SHELF_LABEL_FALLBACK[shelf.key]
    }
    case "collection": {
      const match = shelves?.collections.find(
        (item) => item.collectionId === shelf.collectionId,
      )
      return match?.name ?? "书架"
    }
    case "series":
      return shelf.name
    case "favorites":
      return "收藏"
  }
}

export function shelfCount(
  shelf: LibraryShelf,
  shelves: ShelvesSnapshot | undefined,
): number | null {
  switch (shelf.kind) {
    case "system": {
      const match = shelves?.system.find((item) => item.key === shelf.key)
      return match?.count ?? null
    }
    case "collection": {
      const match = shelves?.collections.find(
        (item) => item.collectionId === shelf.collectionId,
      )
      return match?.bookCount ?? null
    }
    case "series": {
      const match = shelves?.series.find((item) => item.name === shelf.name)
      return match?.count ?? null
    }
    case "favorites":
      return shelves?.favoritesCount ?? null
  }
}

const SHELF_LABEL_FALLBACK: Record<ShelfSystemKey, string> = {
  reading: "在读",
  unread: "未读",
  finished: "已读完",
  recent: "最近添加",
  quick: "快速读完",
  metadata_missing: "元数据待完善",
}

/** 书架多选差量：返回需要新增与移除的书架编号。 */
export function collectionDiff(
  current: readonly string[],
  next: readonly string[],
): { add: string[]; remove: string[] } {
  const currentSet = new Set(current)
  const nextSet = new Set(next)
  return {
    add: [...nextSet].filter((id) => !currentSet.has(id)).sort(),
    remove: [...currentSet].filter((id) => !nextSet.has(id)).sort(),
  }
}

/**
 * 数量显示规则：未知数量不渲染占位数字，0 是有效值。
 * 侧栏与详情 chip 都通过它输出，避免出现「共 0 本」以外的假数字。
 */
export function shelfDisplayCount(
  count: number | null | undefined,
): string | null {
  if (count === null || count === undefined || !Number.isFinite(count)) {
    return null
  }
  return String(count)
}

/** 系列项过多时只露出前 N 个；「查看全部」再展开。 */
export function visibleSeries(
  series: readonly { name: string; count: number }[],
  limit: number,
  expanded: boolean,
): { items: { name: string; count: number }[]; hidden: number } {
  if (expanded || series.length <= limit) {
    return { items: [...series], hidden: 0 }
  }
  return {
    items: series.slice(0, limit),
    hidden: series.length - limit,
  }
}
