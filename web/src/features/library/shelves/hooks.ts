import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useState } from "react"

import { useAuth } from "@/features/auth/context"

import { fetchShelves } from "./api"
import { libraryQueryKeys } from "../query-keys"

/** localStorage 键：分组折叠状态只保存在本机。 */
export const SHELF_GROUP_STATE_KEY = "iread.library.shelfGroups.v2"
export const SHELF_GROUP_STATE_VERSION = 2
const LEGACY_SHELF_GROUP_STATE_KEY = "iread.library.shelfGroups.v1"

export interface ShelfGroupState {
  system: boolean
  collections: boolean
  series: boolean
}

const DEFAULT_GROUP_STATE: ShelfGroupState = {
  system: false,
  collections: true,
  series: false,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseShelfGroupState(raw: string | null): ShelfGroupState {
  if (raw === null || raw.length === 0) {
    return DEFAULT_GROUP_STATE
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return DEFAULT_GROUP_STATE
  }
  if (!isRecord(parsed) || (parsed.version !== SHELF_GROUP_STATE_VERSION && parsed.version !== 1)) {
    return DEFAULT_GROUP_STATE
  }
  const groups = parsed.groups
  if (!isRecord(groups)) {
    return DEFAULT_GROUP_STATE
  }
  const read = (key: keyof ShelfGroupState): boolean =>
    typeof groups[key] === "boolean"
      ? (groups[key] as boolean)
      : DEFAULT_GROUP_STATE[key]
  if (parsed.version === 1) {
    // 旧版会自动写入默认展开状态，升级时只沿用手动书架的状态。
    return { ...DEFAULT_GROUP_STATE, collections: read("collections") }
  }
  return {
    system: read("system"),
    collections: read("collections"),
    series: read("series"),
  }
}

export function serializeShelfGroupState(state: ShelfGroupState): string {
  return JSON.stringify({ version: SHELF_GROUP_STATE_VERSION, groups: state })
}

function readGroupState(): ShelfGroupState {
  if (typeof window === "undefined") {
    return DEFAULT_GROUP_STATE
  }
  try {
    return parseShelfGroupState(
      window.localStorage.getItem(SHELF_GROUP_STATE_KEY) ??
        window.localStorage.getItem(LEGACY_SHELF_GROUP_STATE_KEY),
    )
  } catch {
    return DEFAULT_GROUP_STATE
  }
}

export function useShelfGroupState(): {
  state: ShelfGroupState
  toggle: (group: keyof ShelfGroupState) => void
} {
  const [state, setState] = useState<ShelfGroupState>(readGroupState)

  useEffect(() => {
    try {
      window.localStorage.setItem(
        SHELF_GROUP_STATE_KEY,
        serializeShelfGroupState(state),
      )
    } catch {
      // 隐私模式或配额不足时忽略：折叠状态只影响本机显示。
    }
  }, [state])

  const toggle = useCallback((group: keyof ShelfGroupState) => {
    setState((current) => ({ ...current, [group]: !current[group] }))
  }, [])

  return { state, toggle }
}

export function useShelves() {
  const { phase } = useAuth()
  return useQuery({
    queryKey: libraryQueryKeys.shelves(),
    queryFn: ({ signal }) => fetchShelves(signal),
    enabled: phase === "authenticated",
    staleTime: 15_000,
  })
}

/** 收藏/系列写操作后刷新书架快照、书籍列表与书籍归属缓存。 */
export function useRefreshShelves(): () => Promise<void> {
  const queryClient = useQueryClient()
  return useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: libraryQueryKeys.shelvesRoot }),
      queryClient.invalidateQueries({ queryKey: libraryQueryKeys.booksRoot }),
      queryClient.invalidateQueries({
        queryKey: libraryQueryKeys.bookCollectionsRoot,
      }),
    ])
  }, [queryClient])
}
