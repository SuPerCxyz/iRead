import { useEffect, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Bookmark, Download, FileDown, FilePenLine, NotebookPen, Send, ShieldCheck } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Link, useLocation } from "react-router-dom"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { PageEmpty } from "@/components/app/page-empty"
import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { siyuanPath, type SiyuanConfig } from "@/features/settings/content-privacy"
import { ApiError, apiGet, apiPost } from "@/lib/api"
import { useLoginOnAuthError } from "@/features/library/hooks"

import { chapterFavoritesKey, getReadingEntries, readingLibraryMarkdown, readingNotesMarkdown, setChapterFavorite, updateChapterFavorite, useReadingEntries, type EntryFilter, type ReadingEntry } from "./reading-entries"
import { useEntryFilter } from "./use-entry-filter"
import { ReadingNoteDialog } from "./reading-note-dialog"
import { markColors, colorOptions, type MarkColor, annotationKey, readingEntriesKey, setAnnotationNote, setAnnotationState, setSelectionAnnotation } from "./reading-tools"

function groupEntries(entries: ReadingEntry[], byChapter: boolean) {
  const groups = new Map<string, { label: string; rows: ReadingEntry[] }>()
  for (const entry of entries) {
    const target = entry.kind === "chapter" ? entry.chapter : entry.selection
    const titles = entry.kind === "chapter" ? entry.chapter.titles : entry.selection.sectionTitles
    const date = entry.createdAt ? new Date(entry.createdAt).toLocaleDateString() : "日期未知"
    const locator = entry.kind === "selection" ? entry.selection.location.locatorPayload : null
    const fallback = locator && ("page" in locator ? `第 ${locator.page} 页` : `第 ${locator.spineIndex + 1} 章`)
    const label = byChapter ? target.bookTitle + " · " + (titles?.join(" / ") || fallback || "未分章") : date
    const key = byChapter ? target.bookId + ":" + label : date
    const group = groups.get(key) ?? { label, rows: [] }
    group.rows.push(entry)
    groups.set(key, group)
  }
  return [...groups.values()].flatMap(({ label, rows }) => rows.map((item, index) => ({ item, heading: index ? "" : label })))
}

export function ReadingEntriesList({ query, showBook, group, canRead = true, searching = false }: {
  query: ReturnType<typeof useReadingEntries>
  group: string
  searching?: boolean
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
    mutationFn: async ({ item, restore, color }: { item: ReadingEntry; restore?: boolean; color?: MarkColor }) => {
      if (color && item.kind === "selection") {
        await setAnnotationState(item.selection, "highlighted", true, color)
        return
      }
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
    onSuccess: async (_, { item, restore, color }) => {
      const target = item.kind === "chapter" ? item.chapter : item.selection
      setUndo(!color && !restore && target.saved && target.available ? item : null)
      setNotice(color ? "高亮已改为" + markColors[color] + "。" : restore || !target.saved ? "已收藏。" : "已取消收藏。")
      await refresh(target.bookId)
    },
  })
  useLoginOnAuthError(query.error ?? change.error)
  const [review, setReview] = useState<number | null>(null)
  const all = query.data?.pages.flatMap(page => page.items) ?? []
  const index = Math.max(0, Math.min(review ?? 0, all.length - 1))
  const counts = query.data?.pages[0]?.counts
  const entries = review === null ? groupEntries(all, group === "chapter") : all.slice(index, index + 1).map(item => ({ item, heading: "" }))
  async function advance() {
    if (query.hasNextPage && index + 1 === all.length) {
      const more = await query.fetchNextPage()
      if (more.isError) return
    }
    setReview(index + 1)
  }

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
          {describeApiError(change.error, { fallback: "未能更新书摘，请重试。" })}
          <Button type="button" size="sm" variant="outline" onClick={() => {
            if (change.variables) change.mutate(change.variables)
          }}>重试</Button>
        </AlertDescription></Alert>
      ) : null}
      {query.isSuccess && !entries.length ? (
        searching ? <PageEmpty icon={Bookmark} title="未找到匹配的书摘" description="请更换关键词或切换书籍。" /> : showBook ? <PageEmpty icon={Bookmark} title="暂无书摘"
          description="阅读时可以收藏章节，或者选中文字后添加划线、收藏和笔记。" />
          : <p className="iread-book__muted">暂无划线与收藏。</p>
      ) : null}
      {counts && (!showBook || all.length > 0) && <div className="iread-entry-counts" aria-label="当前范围统计">
        <span>划线 <strong>{counts.highlighted}</strong></span>
        <span>笔记 <strong>{counts.notes}</strong></span>
        <span>收藏 <strong>{counts.saved}</strong></span>
      </div>}
      {showBook && !!all.length && <div className="iread-excerpts__header">
        {review === null ? <Button variant="outline" size="sm" onClick={() => setReview(0)}>逐条回顾</Button> : <>
          <Button variant="outline" size="sm" disabled={!index} onClick={() => setReview(index - 1)}>上一条</Button>
          <span role="status">第 {index + 1} 条</span>
          <Button variant="outline" size="sm" disabled={query.isFetchingNextPage || (!query.hasNextPage && index + 1 === all.length)}
            onClick={() => void advance()}>下一条</Button>
          <Button variant="ghost" size="sm" onClick={() => setReview(null)}>结束回顾</Button>
        </>}
      </div>}
      {entries.length ? (
        <ul className="iread-annotation-list iread-grouped-entries">
          {entries.map(({ item, heading }) => {
            const target = item.kind === "chapter" ? item.chapter : item.selection
            const labels = item.kind === "chapter" ? item.chapter.titles : item.selection.sectionTitles
            const to = `/read/${encodeURIComponent(target.bookId)}?${item.kind === "chapter" ? "chapter" : "annotation"}=${target.id}`
            return (
              <li key={`${item.kind}:${target.id}`}>
                {heading && <h3>{heading}</h3>}
                {showBook ? <p className="iread-excerpts__book">{target.bookTitle}</p> : null}
                {item.createdAt && <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>}
                {labels?.length ? <p className="iread-reading-entry__path">{labels.join(" / ")}</p> : null}
                {item.kind === "selection" && item.selection.highlighted && <small>{markColors[item.selection.color ?? "yellow"]}划线</small>}
                {item.kind === "selection" ? <blockquote data-color={item.selection.highlighted ? item.selection.color ?? "yellow" : undefined}>{item.selection.quote}</blockquote> : null}
                {target.note ? <p className="iread-reading-entry__note">{target.note}</p> : null}
                {!target.available ? <p>原件已更新，无法定位。</p> : !canRead ? <p>当前原件无法打开。</p> : null}
                <div className="iread-annotation-list__actions">
                  {target.available && canRead ? <Button asChild size="sm" variant="outline">
                    <Link to={to} state={{ from: location.pathname + location.search, scrollY: window.scrollY }}>
                      {item.kind === "chapter" ? "前往章节" : "回到原文"}
                    </Link>
                  </Button> : null}
                  {!target.available && (item.kind === "selection" || labels?.length) ? <Button asChild size="sm" variant="outline">
                    <Link to="/library?scope=text" state={{ relocate: item.kind === "selection" ? item.selection.quote : labels?.at(-1) }}>重新查找原文</Link>
                  </Button> : null}
                  {item.kind === "selection" && item.selection.highlighted && target.available &&
                    <div className="iread-mark-palette" role="group" aria-label="修改划线颜色">
                      {colorOptions.map(color => <Button key={color} data-color={color} size="icon-sm" variant="ghost"
                        disabled={change.isPending} aria-pressed={(item.selection.color ?? "yellow") === color}
                        title={markColors[color]} aria-label={"改为" + markColors[color]}
                        onClick={() => change.mutate({ item, color })}><span aria-hidden="true" /></Button>)}
                    </div>}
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
      {review === null && query.hasNextPage ? <Button variant="outline" disabled={query.isFetchingNextPage}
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

function selectNoteFile(title: string) {
  const browser = window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>
  }
  const name = Array.from(title.replace(/[^\p{L}\p{N} _-]/gu, "-")).slice(0, 80).join("").trim()
  return browser.showSaveFilePicker?.({ suggestedName: (name || "阅读笔记") + ".md",
    types: [{ description: "Markdown", accept: { "text/markdown": [".md"] } }] })
}

export function ReadingNotesExport({ bookId, bookTitle, disabled, search = "", tag = "", filter, menu }: { menu?: boolean; filter?: EntryFilter; tag?: string; search?: string; bookId: string; bookTitle: string; disabled?: boolean }) {
  const [concise, setConcise] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const exportTrigger = useRef<HTMLButtonElement>(null)
  const [preview, setPreview] = useState<{ notebook: string; title: string; count: number; markdown: string; bookIds: string[] } | null>(null)
  const active = useRef<AbortController | null>(null)
  const [state, setState] = useState<{ busy?: boolean; error?: unknown; message?: string }>({})
  useEffect(() => () => active.current?.abort(), [])

  const download = async (destination: "markdown" | "obsidian" | "siyuan" = "markdown") => {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    setState({ busy: true })
    try {
      const handle = destination === "obsidian" ? await selectNoteFile(bookTitle) : undefined
      if (destination === "obsidian" && !handle) {
        setState({ message: "当前浏览器不支持直接保存文件，请导出 Markdown 后移入 Obsidian 仓库。" })
        return
      }
      const entries: ReadingEntry[] = []
      let before: string | undefined
      do {
        const page = await getReadingEntries(bookId, true, before, request.signal, search, tag, filter)
        entries.push(...page.items)
        before = page.next ?? undefined
      } while (before)
      if (request.signal.aborted) return
      if (!entries.length) {
        setState({ message: "当前范围内没有可导出的书摘。" })
        return
      }
      const title = !bookId ? bookTitle : entries[0].kind === "chapter" ? entries[0].chapter.bookTitle : entries[0].selection.bookTitle
      const fileName = Array.from((title || bookTitle).replace(/[^\p{L}\p{N} _-]/gu, "-")).slice(0, 80).join("").trim() || "阅读笔记"
      const markdown = bookId ? readingNotesMarkdown(title || bookTitle, entries, concise) : readingLibraryMarkdown(entries, concise)
      if (destination === "siyuan") {
        const config = await apiGet<SiyuanConfig>(siyuanPath, request.signal)
        if (!config.enabled) {
          setState({ message: "思源尚未授权，请在设置的隐私与联网中配置并授权。" })
          return
        }
        const bookIds = [...new Set(entries.map(entry => entry.kind === "chapter" ? entry.chapter.bookId : entry.selection.bookId))]
        if (bookIds.length > 1000 || new Blob([JSON.stringify({ title: fileName, markdown, bookIds })]).size > 2 ** 20) {
          setState({ message: "超出思源单次发送上限，请按书籍或关键词缩小范围。" })
          return
        }
        setPreview({ title: fileName, count: entries.length, notebook: config.notebookId, bookIds, markdown })
        setState({})
        return
      }
      if (handle) {
        if (!handle.name.toLowerCase().endsWith(".md")) {
          setState({ message: "请选择 Markdown 文件（.md）。" })
          return
        }
        const stream = await handle.createWritable()
        try {
          request.signal.throwIfAborted()
          await stream.write(markdown)
          request.signal.throwIfAborted()
          await stream.close()
        } catch (error) {
          await stream.abort().catch(() => undefined)
          throw error
        }
        setState({ message: "已写入选定的 Markdown 文件，本次文件授权已结束。" })
        return
      }
      const href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }))
      const link = document.createElement("a")
      link.href = href
      link.download = `${fileName}.md`
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(href), 1000)
      setState({ message: "已导出 Markdown。" })
    } catch (error) {
      if (!request.signal.aborted) setState(error instanceof DOMException && error.name === "AbortError"
        ? { message: "已取消保存。" } : { error })
    } finally {
      if (active.current === request) active.current = null
    }
  }

  async function send() {
    if (!preview || state.busy) return
    setState({ busy: true })
    try {
      const { title, markdown, bookIds } = preview
      await apiPost(siyuanPath, { title, markdown, bookIds })
      setState({ message: "已发送到思源。" })
    } catch (error) {
      setState({ message: error instanceof ApiError && error.status === 403 ? "发送被阻止，请核对思源授权与书籍隐私设置。"
        : "未确认发送结果。请先核对目标笔记本，再决定是否重试。" })
    } finally {
      setPreview(null)
    }
  }

  return (
    <div className={menu ? "iread-excerpts__export" : "iread-reading-export"}>
      {menu ? <>
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger asChild>
            <Button type="button" ref={exportTrigger} variant="outline" disabled={state.busy || disabled}>
              <Download aria-hidden="true" />{state.busy ? "导出中" : "导出"}
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={6} collisionPadding={12}
              className="iread-book-actions__menu iread-excerpt-menu" aria-label="导出书摘"
              onCloseAutoFocus={event => { if (templateOpen) event.preventDefault() }}>
              <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => void download()}>
                <FileDown />导出 Markdown
              </DropdownMenu.Item>
              <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => void download("obsidian")}>
                <NotebookPen />保存到 Obsidian
              </DropdownMenu.Item>
              <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => void download("siyuan")}>
                <Send />发送到思源
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="iread-account-divider" />
              <DropdownMenu.Item className="iread-book-actions__item" onSelect={() => setTemplateOpen(true)}>
                <FilePenLine />导出模板设置
              </DropdownMenu.Item>
              <DropdownMenu.Item asChild className="iread-book-actions__item">
                <Link to="/settings?group=privacy"><ShieldCheck />管理思源授权</Link>
              </DropdownMenu.Item>
              <DropdownMenu.Label>保存到 Obsidian 会替换所选文件，本次授权不保留。</DropdownMenu.Label>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <Dialog open={templateOpen} onOpenChange={setTemplateOpen}>
          <DialogContent className="iread-excerpt-template" onCloseAutoFocus={event => {
            event.preventDefault()
            exportTrigger.current?.focus()
          }}>
            <DialogHeader>
              <DialogTitle>导出模板设置</DialogTitle>
              <DialogDescription>默认包含原文位置。当前模板用于此范围的所有导出方式。</DialogDescription>
            </DialogHeader>
            <label><input type="checkbox" checked={concise} onChange={event => setConcise(event.target.checked)} />
              精简模板（隐藏原文位置）</label>
            <DialogFooter><Button onClick={() => setTemplateOpen(false)}>完成</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </> : <div className="iread-excerpts__header">
      <Button size="sm" variant="outline" disabled={state.busy || disabled} onClick={() => void download()}>
        <Download aria-hidden="true" />{state.busy ? "正在导出…" : state.error ? "重试导出 Markdown" : "导出 Markdown"}
      </Button>
      <details>
        <summary>导出模板与笔记服务</summary>
        <label><input type="checkbox" disabled={state.busy} checked={concise} onChange={e => setConcise(e.target.checked)} /> 精简模板（隐藏原文位置）</label>
        <p>选择 Obsidian 仓库中的 Markdown 文件，保存会替换所选文件，不保留本次文件句柄。</p>
        <div className="iread-excerpts__header">
          <Button size="sm" variant="outline" disabled={state.busy || disabled} onClick={() => void download("obsidian")}>保存到 Obsidian</Button>
          <Button size="sm" variant="outline" disabled={state.busy || disabled} onClick={() => void download("siyuan")}>发送到思源</Button>
          <Link to="/settings?group=privacy">管理思源授权</Link>
        </div>
      </details>
      </div>}
      <AlertDialogConfirm open={!!preview} title="发送到思源？" busy={state.busy} confirmLabel="确认发送"
        description={preview ? `目标笔记本 ${preview.notebook}。将发送“${preview.title}”中 ${preview.bookIds.length} 本书的 ${preview.count} 条书摘，包含书名、章节、选段和笔记${concise ? "。" : "以及位置。"}` : ""}
        onOpenChange={open => { if (!open && !state.busy) setPreview(null) }} onConfirm={() => void send()} />
      {state.error ? <p role="alert">{describeApiError(state.error, { fallback: "导出失败，请重试。" })}</p> : null}
      {state.message ? <p role="status">{state.message}</p> : null}
    </div>
  )
}

export function BookReadingEntries({ bookId, bookTitle, canRead }: { bookId: string; bookTitle: string; canRead: boolean }) {
  const { filter, controls, group, filtered } = useEntryFilter()
  const key = JSON.stringify([bookId, filter])
  const query = useReadingEntries(bookId, true, "", "", filter)
  return (
    <section className="iread-book__reading-entries" aria-labelledby="book-reading-entries">
      <header className="iread-excerpts__header">
        <h2 id="book-reading-entries">划线与收藏</h2>
        {controls}
        <ReadingNotesExport key={key} filter={filter} bookId={bookId} bookTitle={bookTitle} disabled={!query.data?.pages.some(page => page.items.length)} />
      </header>
      <ReadingEntriesList key={key} group={group} searching={filtered} query={query} showBook={false} canRead={canRead} />
    </section>
  )
}
