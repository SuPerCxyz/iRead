import { useInfiniteQuery } from "@tanstack/react-query"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { readTools, type OfflineBook } from "@/features/offline/pack-store"
import { annotationKey, getAnnotations, markColors } from "../reading-tools"
import { Button } from "@/components/ui/button"
import { describeApiError } from "@/features/library/errors"

import type { AnnotationField, ReaderAnnotation } from "../reading-tools"

export function ReaderAnnotationsPanel({
  bookId, pack, comic,
  writeError,
  notice,
  busy,
  onGoTo,
  onRemove,
  onEditNote,
}: {
  bookId: string
  pack?: OfflineBook
  comic: boolean
  writeError: unknown
  notice: string | null
  busy: boolean
  onGoTo: (item: ReaderAnnotation) => void
  onRemove: (item: ReaderAnnotation, field: AnnotationField) => void
  onEditNote: (item: ReaderAnnotation) => void
}) {
  const query = useInfiniteQuery({
    queryKey: [...annotationKey(bookId), "list", pack?.id ?? "online"],
    queryFn: ({ pageParam, signal }) => pack
      ? readTools(pack).then(state => ({ items: state.annotations, next: null, books: [] }))
      : getAnnotations(bookId, pageParam ?? undefined, signal),
    initialPageParam: null as number | null,
    getNextPageParam: page => page.next,
    networkMode: "always",
    retry: false,
  })
  const { error, isPending: pending } = query
  useLoginOnAuthError(error)
  const items = query.data?.pages.flatMap(page => page.items) ?? []
  return (
    <div className="iread-reader-annotations">
      {pending ? <p role="status">正在加载标注…</p> : null}
      {error ? (
        <div role="alert">
          <p>{describeApiError(error, { fallback: "无法读取标注。" })}</p>
          <Button size="sm" variant="outline" onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>重试</Button>
        </div>
      ) : null}
      {writeError ? (
        <p role="alert">{describeApiError(writeError, { fallback: "未能更新标注，请检查连接后重试。" })}</p>
      ) : notice ? <p role="status">{notice}</p> : null}
      {!pending && !error && !items.length ? <p>{comic ? "在顶部工具栏选择页笔记，为当前页添加笔记。" : "选中文字后可以高亮、收藏或添加笔记。"}</p> : null}
      <ul className="iread-annotation-list">
        {items.map(item => (
          <li key={item.id} data-reader-annotation={item.id}>
            {item.highlighted && <small>{markColors[item.color ?? "yellow"]}高亮</small>}
            <blockquote data-color={item.highlighted ? item.color ?? "yellow" : undefined}>{item.quote}</blockquote>
            {item.note ? <p className="iread-reading-entry__note">{item.note}</p> : null}
            {!item.available ? <p>原件已更新，无法定位。</p> : null}
            <div className="iread-annotation-list__actions">
              <Button size="sm" variant="outline" disabled={!item.available} onClick={() => onGoTo(item)}>回到原文</Button>
              {item.highlighted ? <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => onRemove(item, "highlighted")}>取消高亮</Button> : null}
              {item.saved ? <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => onRemove(item, "saved")}>取消收藏</Button> : null}
              {item.available || item.note ? <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => onEditNote(item)}>{!item.available ? "清空笔记" : item.note ? "编辑笔记" : "添加笔记"}</Button> : null}
            </div>
          </li>
        ))}
      </ul>
      {query.hasNextPage && !error && <Button disabled={query.isFetching} variant="outline"
        onClick={() => void query.fetchNextPage()}>{query.isFetching ? "正在加载…" : "加载更多标注"}</Button>}
    </div>
  )
}
