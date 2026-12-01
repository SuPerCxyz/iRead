import type { ReadingRange } from "./types"

export const readingQueryKeys = {
  root: ["reading"] as const,
  recent: ["reading", "recent"] as const,
  statsRoot: ["reading", "stats"] as const,
  stats: (range: ReadingRange, tz: string) =>
    ["reading", "stats", range, tz] as const,
  goalRoot: ["reading", "goal"] as const,
  goal: (year: number) => ["reading", "goal", year] as const,
}
