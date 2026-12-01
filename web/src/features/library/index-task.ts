import type { BackgroundTask, TaskProgress, TaskState } from "./types"

const indexTaskLabels: Record<TaskState, string> = {
  queued: "等待整理",
  running: "正在整理",
  succeeded: "整理完成",
  failed: "整理失败",
  cancelled: "整理已取消",
}

export function indexTaskStatus(task: Pick<BackgroundTask, "state" | "cancellationRequested">) {
  const active = task.state === "queued" || task.state === "running"
  const cancelling = active && task.cancellationRequested
  return { active, cancelling, label: cancelling ? "正在取消整理" : indexTaskLabels[task.state] }
}

export function indexTaskProgressPercent(progress: Pick<TaskProgress, "completedUnits" | "totalUnits">): number | null {
  const { completedUnits, totalUnits } = progress
  if (totalUnits === null || totalUnits <= 0) return null
  return Math.min(100, Math.max(0, completedUnits / totalUnits * 100))
}
