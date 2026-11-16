import { Skeleton } from "@/components/ui/skeleton"

interface BookGridSkeletonProps {
  count?: number
  label?: string
  /** 自定义网格类名；首页最近添加与卡片使用同一套断点。 */
  className?: string
  /** compact：只保留封面与标题，匹配首页 compact 小卡。 */
  compact?: boolean
}

export function BookGridSkeleton({
  count = 6,
  label = "正在加载图书",
  className = "iread-book-grid",
  compact = false,
}: BookGridSkeletonProps) {
  return (
    <div className={className} aria-busy="true" aria-label={label}>
      {Array.from({ length: count }, (_, index) => (
        <div
          className={
            compact
              ? "iread-book-skeleton iread-book-skeleton--compact"
              : "iread-book-skeleton"
          }
          key={index}
        >
          <Skeleton className="iread-book-skeleton__cover" />
          <Skeleton className="iread-book-skeleton__title" />
          {compact ? null : (
            <>
              <Skeleton className="iread-book-skeleton__line" />
              <Skeleton className="iread-book-skeleton__badges" />
            </>
          )}
        </div>
      ))}
    </div>
  )
}
