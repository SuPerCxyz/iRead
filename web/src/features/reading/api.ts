import { apiGet, apiPut } from "@/lib/api"

import {
  parseReadingGoal,
  parseReadingStats,
  type ReadingGoal,
  type ReadingRange,
  type ReadingStats,
} from "./types"

export const READING_STATS_ENDPOINT = "/api/v1/reading/stats"
export const READING_GOALS_ENDPOINT = "/api/v1/reading/goals"

export interface ReadingStatsParams {
  range?: ReadingRange
  tz?: string
}

export async function fetchReadingStats(
  params: ReadingStatsParams = {},
  signal?: AbortSignal,
): Promise<ReadingStats> {
  const search = new URLSearchParams()
  if (params.range !== undefined) {
    search.set("range", params.range)
  }
  if (params.tz !== undefined && params.tz.length > 0) {
    search.set("tz", params.tz)
  }
  const suffix = search.toString()
  const data = await apiGet<unknown>(
    suffix.length > 0
      ? `${READING_STATS_ENDPOINT}?${suffix}`
      : READING_STATS_ENDPOINT,
    signal,
  )
  return parseReadingStats(data)
}

export async function fetchReadingGoal(
  year: number,
  signal?: AbortSignal,
): Promise<ReadingGoal | null> {
  const data = await apiGet<unknown>(
    `${READING_GOALS_ENDPOINT}?year=${encodeURIComponent(String(year))}`,
    signal,
  )
  return parseReadingGoal(data)
}

export async function putReadingGoal(
  year: number,
  targetBooks: number,
): Promise<ReadingGoal | null> {
  const data = await apiPut<unknown>(READING_GOALS_ENDPOINT, {
    year,
    targetBooks,
  })
  return parseReadingGoal(data)
}
