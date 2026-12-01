import { useEffect, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Bookmark, Download } from "lucide-react"
import { Link, useLocation } from "react-router-dom"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { PageEmpty } from "@/components/app/page-empty"
import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import { useLoginOnAuthError } from "@/features/library/hooks"

import { chapterFavoritesKey, getReadingEntries, readingNotesMarkdown, setChapterFavorite, updateChapterFavorite, useReadingEntries, type ReadingEntry } from "./reading-entries"
import { ReadingNoteDialog } from "./reading-note-dialog"
import { annotationKey, readingEntriesKey, setAnnotationNote, setAnnotationState, setSelectionAnnotation } from "./reading-tools"

export function ReadingEntriesList({ query, showBook, canRead = true }: {
  query: ReturnType<typeof useReadingEntries>
  showBook: boolean
  canRead?: boolean
}) {
  const location = useLocation()
  const client = useQueryClient()
  const [editor, setEditor] = useState<{ item: ReadingEntry; clearOnly: boolean } | null>(null)
  const [undo, setUndo] = useState<ReadingEntry | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const refresh = async (bookId: string) => {
    await Promise.all([
      client.invalidateQueries({ queryKey: readingEntriesKey }),
      client.invalidateQueries({ queryKey: annotationKey(bookId) }),
      client.invalidateQueries({ queryKey: chapterFavoritesKey(bookId) }),
    ])
  }
  const change = useMutation({
    mutationFn: async ({ item, restore }: { item: ReadingEntry; restore?: boolean }) => {
      if (item.kind === "chapter") {
        if (restore && !item.chapter.note) await setChapterFavorite(item.chapter.bookId, item.chapter.fileVersion, item.chapter, true)
        else await updateChapterFavorite(item.chapter, { saved: restore || !item.chapter.saved })
      } else if (restore && !item.selection.highlighted && !item.selection.note) {
        await setSelectionAnnotation(item.selection.bookId, item.selection.fileVersion, item.selection, "saved", true)
      } else {
        await setAnnotationState(item.selection, "saved", restore || !item.selection.saved)
      }
    },
    networkMode: "always",
    onMutate: () => setNotice(null),
    onSuccess: async (_, { item, restore }) => {
      const target = item.kind === "chapter" ? item.chapter : item.selection
      setUndo(!restore && target.saved && target.available ? item : null)
      setNotice(restore || !target.saved ? "已收藏。" : "已取消收藏。")
      await refresh(target.bookId)
    },
  })
  useLoginOnAuthError(query.error ?? change.error)
  const entries = query.data?.pages.flatMap(page => page.items) ?? []

  return (
    <>
      {query.isPending ? <p className="iread-excerpts__status" role="status">正在加载阅读记录…</p> : null}
      {query.isError ? <QueryError title="无法加载阅读记录" error={query.error} onRetry={() => {
        if (query.isFetchNextPageError) void query.fetchNextPage()
        else void query.refetch()
      }} /> : null}
      {notice ? <p role="status" className="iread-excerpts__status">{notice}</p> : null}
      {undo ? <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate({ item: undo, restore: true })}>
        撤销取消收藏
      </Button> : null}
      {change.isError ? (
        <Alert variant="destructive"><AlertDescription>
          {describeApiError(change.error, { fallback: "未能更新收藏，请重试。" })}
          <Button type="button" size="sm" variant="outline" onClick={() => {
            if (change.variables) change.mutate(change.variables)
          }}>重试</Button>
        </AlertDescription></Alert>
      ) : null}
      {query.isSuccess && !entries.length ? (
        showBook ? <PageEmpty icon={Bookmark} title="暂无书摘"
          description="阅读时可以收藏章节，或者选中文字后添加划线、收藏和笔记。" />
          : <p className="iread-book__muted">暂无划线与收藏。</p>
      ) : null}
      {entries.length ? (
        <ul className="iread-annotation-list">
          {entries.map(item => {
            const target = item.kind === "chapter" ? item.chapter : item.selection
            const labels = item.kind === "chapter" ? item.chapter.titles : item.selection.sectionTitles
            const to = `/read/${encodeURIComponent(target.bookId)}?${item.kind === "chapter" ? "chapter" : "annotation"}=${target.id}`
            return (
              <li key={`${item.kind}:${target.id}`}>
                {showBook ? <p className="iread-excerpts__book">{target.bookTitle}</p> : null}
                {labels?.length ? <p className="iread-reading-entry__path">{labels.join(" / ")}</p> : null}
                {item.kind === "selection" ? <blockquote>{item.selection.quote}</blockquote> : null}
                {target.note ? <p className="iread-reading-entry__note">{target.note}</p> : null}
                {!target.available ? <p>原件已更新，无法定位。</p> : !canRead ? <p>当前原件无法打开。</p> : null}
                <div className="iread-annotation-list__actions">
                  {target.available && canRead ? <Button asChild size="sm" variant="outline">
                    <Link to={to} state={{ from: location.pathname + location.search, scrollY: window.scrollY }}>
                      {item.kind === "chapter" ? "前往章节" : "回到原文"}
                    </Link>
                  </Button> : null}
                  {target.saved || target.available ? <Button size="sm" variant="ghost" disabled={change.isPending}
                    onClick={() => change.mutate({ item })}>{target.saved ? "取消收藏" : "收藏"}</Button> : null}
                  {target.available || target.note ? <Button size="sm" variant="ghost" onClick={() => {
                    setEditor({ item, clearOnly: !target.available })
                  }}>{!target.available ? "清空笔记" : target.note ? "编辑笔记" : "添加笔记"}</Button> : null}
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}
      {query.hasNextPage ? <Button variant="outline" disabled={query.isFetchingNextPage}
        onClick={() => { void query.fetchNextPage() }}>{query.isFetchingNextPage ? "正在加载…" : "加载更多"}</Button> : null}
      {editor ? <ReadingNoteDialog
        note={(editor.item.kind === "chapter" ? editor.item.chapter.note : editor.item.selection.note) ?? ""}
        excerpt={editor.item.kind === "chapter" ? editor.item.chapter.titles.join(" / ") : editor.item.selection.quote}
        clearOnly={editor.clearOnly} onClose={() => setEditor(null)} onSave={async note => {
          if (editor.item.kind === "chapter") {
            await updateChapterFavorite(editor.item.chapter, { note })
            await refresh(editor.item.chapter.bookId)
          } else {
            await setAnnotationNote(editor.item.selection, note)
            await refresh(editor.item.selection.bookId)
          }
          setNotice(note.trim() ? "笔记已保存。" : "笔记已清空。")
        }} /> : null}
    </>
  )
}

export function ReadingNotesExport({ bookId, bookTitle, disabled }: { bookId: string; bookTitle: string; disabled?: boolean }) {
  const active = useRef<AbortController | null>(null)
  const [state, setState] = useState<{ busy?: boolean; error?: unknown; message?: string }>({})
  useEffect(() => () => active.current?.abort(), [])

  const download = async () => {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    setState({ busy: true })
    try {
      const entries: ReadingEntry[] = []
      let before: string | undefined
      do {
        const page = await getReadingEntries(bookId, false, before, request.signal)
        entries.push(...page.items)
        before = page.next ?? undefined
      } while (before)
      if (request.signal.aborted) return
      if (!entries.length) {
        setState({ message: "本书没有可导出的收藏和笔记。" })
        return
      }
      const title = entries[0].kind === "chapter" ? entries[0].chapter.bookTitle : entries[0].selection.bookTitle
      const fileName = Array.from((title || bookTitle).replace(/[^\p{L}\p{N} _-]/gu, "-")).slice(0, 80).join("").trim() || "阅读笔记"
      const href = URL.createObjectURL(new Blob([readingNotesMarkdown(title || bookTitle, entries)], { type: "text/markdown;charset=utf-8" }))
      const link = document.createElement("a")
      link.href = href
      link.download = `${fileName}.md`
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(href), 1000)
      setState({ message: "已导出 Markdown。" })
    } catch (error) {
      if (!request.signal.aborted) setState({ error })
    } finally {
      if (active.current === request) active.current = null
    }
  }

  return (
    <div className="iread-reading-export">
      <Button size="sm" variant="outline" disabled={state.busy || disabled} onClick={() => void download()}>
        <Download aria-hidden="true" />{state.busy ? "正在导出…" : state.error ? "重试导出 Markdown" : "导出 Markdown"}
      </Button>
      {state.error ? <p role="alert">{describeApiError(state.error, { fallback: "导出失败，请重试。" })}</p> : null}
      {state.message ? <p role="status">{state.message}</p> : null}
    </div>
  )
}

export function BookReadingEntries({ bookId, bookTitle, canRead }: { bookId: string; bookTitle: string; canRead: boolean }) {
  const query = useReadingEntries(bookId, true)
  return (
    <section className="iread-book__reading-entries" aria-labelledby="book-reading-entries">
      <header className="iread-excerpts__header">
        <h2 id="book-reading-entries">划线与收藏</h2>
        <ReadingNotesExport key={bookId} bookId={bookId} bookTitle={bookTitle} disabled={!query.data?.pages.some(page => page.items.length)} />
      </header>
      <ReadingEntriesList query={query} showBook={false} canRead={canRead} />
    </section>
  )
}
