import { useQuery } from "@tanstack/react-query"

import { fetchReadingStats } from "./api"
import { readingQueryKeys } from "./query-keys"
import { DEFAULT_READING_TIME_ZONE } from "./types"

export const HOME_STATS_RANGE = "week" as const
export const HOME_STATS_TIME_ZONE = DEFAULT_READING_TIME_ZONE

/** 首页只读统计：独立查询，失败不阻塞继续阅读与最近添加。 */
export function useHomeReadingStats() {
  return useQuery({
    queryKey: readingQueryKeys.stats(
      HOME_STATS_RANGE,
      HOME_STATS_TIME_ZONE,
    ),
    queryFn: ({ signal }) =>
      fetchReadingStats(
        { range: HOME_STATS_RANGE, tz: HOME_STATS_TIME_ZONE },
        signal,
      ),
  })
}

/**
 * 年区间同时供三处使用：
 * 1. 连续阅读的最近 365 天记录由年统计提供；
 * 2. `byBook` 在周区间内只是本周时长，继续阅读卡需要今年累计。
 * 3. 本月阅读卡从 `byDay` 按当前自然月汇总，不新增接口。
 */
export function useHomeYearReadingStats() {
  return useQuery({
    queryKey: readingQueryKeys.stats("year", HOME_STATS_TIME_ZONE),
    queryFn: ({ signal }) =>
      fetchReadingStats(
        { range: "year", tz: HOME_STATS_TIME_ZONE },
        signal,
      ),
  })
}
