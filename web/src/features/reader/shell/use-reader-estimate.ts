import { useCallback, useState } from "react"

function duration(seconds: number) {
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return minutes + " 分钟"
  const rest = minutes % 60
  return Math.floor(minutes / 60) + " 小时" + (rest ? " " + rest + " 分钟" : "")
}

export function readerEstimate(totalSeconds: number, progress: number, target: number, chapterEnd: number | null) {
  if (![totalSeconds, progress, target].every(Number.isFinite) || totalSeconds < 60 ||
    progress <= 0 || progress >= 100 || target < 0 || target >= 100) return null
  const remaining = (end: number) => duration(totalSeconds * (end - target) / progress)
  const chapter = chapterEnd !== null && chapterEnd > target && chapterEnd <= 100 ? "本章余约 " + remaining(chapterEnd) + " · " : ""
  return chapter + "全书余约 " + remaining(100)
}

// 速度取自书籍详情快照，不把预览目标或拖动距离算作阅读样本。
export function useReaderEstimate(bookId: string, totalSeconds: number | undefined, currentPercent: number | null, enabled: boolean) {
  // 位置入库后会刷新同一本书的详情。用本次打开时的快照，避免跳转本身改变速度。
  const [sample, setSample] = useState({ bookId, totalSeconds, progress: currentPercent })
  if (sample.bookId !== bookId || (sample.totalSeconds === undefined && totalSeconds !== undefined)) {
    setSample({ bookId, totalSeconds, progress: currentPercent })
  }
  return useCallback((target: number, chapterEnd: number | null) =>
    enabled ? readerEstimate(sample.totalSeconds ?? 0, sample.progress ?? 0, target, chapterEnd) : null,
  [enabled, sample])
}
