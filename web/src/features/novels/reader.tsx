import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Bookmark, ChevronLeft, ChevronRight, ListTree, SlidersHorizontal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useMobileReader, useMobileTools } from "@/features/reader/shell/use-mobile-tools"
import { useReaderFullscreen } from "@/features/reader/shell/use-reader-fullscreen"
import { ReaderPanelFrame } from "@/features/reader/shell/reader-panel"
import { fetchReaderGlobalSettings } from "@/features/reader/shell/reader-api"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { useInstalledPwa } from "@/pwa/install-mode"
import { getMarks, key, loadChapter, message, tocOptions, useNovel } from "./api"
import { applyRules, findAnchor, linkOf, names, originalLink, type Chapter, type Novel, type Preferences } from "./model"
import { converter } from "./convert"
import { useDraftProtection } from "@/features/settings/use-draft-protection"
import { ChapterLines } from "./chapter-lines"
import { Marks } from "./marks"
import { usePreferences } from "./preferences"
import { useNovelProgress } from "./progress"
import { Sources, type Target } from "./sources"
import { layoutValues } from "./layout"
import { NovelSettings } from "./settings"

type Panel = "toc" | "settings" | "marks"
interface View { chapter: Chapter; position: Target }

export default function NovelReader() {
  const { id = "" } = useParams()
  const query = useNovel(id)
  if (query.data && query.isFetchedAfterMount) return <Reader book={query.data} />
  return <main className="iread-novels iread-page">
    <Link to={"/novels/" + id}>返回详情</Link>
    {query.isError ? <p role="alert">{message(query.error)} <Button onClick={() => void query.refetch()}>重试</Button></p>
      : <p role="status">正在打开小说…</p>}
  </main>
}

function Reader({ book }: { book: Novel }) {
  const id = book.id
  const client = useQueryClient()
  const [search] = useSearchParams()
  const { state } = useLocation()
  const navigate = useNavigate()
  const mobile = useMobileReader()
  const installed = useInstalledPwa()
  const [visible, setVisible] = useState(true)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [quote, setQuote] = useState("")
  const [notice, setNotice] = useState<string | null>(null)
  const [draft, setDraft] = useState<Preferences | null>(null)
  const [dirtyNote, setDirtyNote] = useState(false)
  useDraftProtection(!!draft || dirtyNote)
  const [offset, setOffset] = useState(0)
  const restore = useRef<HTMLElement | null>(null)
  const stage = useRef<HTMLElement | null>(null)
  const full = useReaderFullscreen(mobile, setNotice)
  const sync = useNovelProgress(book)
  const prefs = usePreferences(book)
  const global = useQuery({ queryKey: readerQueryKeys.globalSettings(), queryFn: ({ signal }) => fetchReaderGlobalSettings(signal), retry: false })
  const marks = useQuery({ queryKey: [...key(id), "marks"], queryFn: ({ signal }) => getMarks(id, signal), retry: false })
  const toc = useQuery(tocOptions(id, view?.position.sourceId || book.sourceId))
  const entry = view?.chapter
  const page = toc.data?.findIndex(c => c.id === entry?.id) ?? -1
  const settings = draft?.value ?? prefs.query.data?.value ?? {}
  const values = layoutValues(settings, global.data?.value, installed && mobile)
  const text = useQuery({
    queryKey: [...key(id), "text", entry?.id, entry?.hash, settings.replacements, settings.conversion], enabled: !!entry,
    gcTime: 0, staleTime: Infinity, retry: false, networkMode: "always",
    queryFn: async () => {
      const replaced = applyRules(entry?.text ?? "", settings.replacements)
      return settings.conversion === "cn" || settings.conversion === "t" ? (await converter(settings.conversion))(replaced) : replaced
    },
  })
  const loading = useRef<AbortController | null>(null)
  useEffect(() => () => loading.current?.abort(), [])
  const opening = useMutation({
    networkMode: "always",
    mutationFn: async ({ target, action }: { target: Target; action?: "restore" | "remote" | "local" }) => {
      const controller = new AbortController()
      loading.current?.abort()
      loading.current = controller
      if (!navigator.onLine) throw Error("暂时离线，继续保留原位置，请联网后重试。")
      const list = await client.fetchQuery(tocOptions(id, target.sourceId))
      controller.signal.throwIfAborted()
      const index = list.findIndex(item => item.id === target.chapterId)
      if (index < 0) throw Error("章节已不在当前目录，请重新选择。")
      const chapter = await loadChapter(id, target.chapterId, controller.signal)
      controller.signal.throwIfAborted()
      const anchor = findAnchor(chapter.text, target.anchor)
      if (target.automatic && ((target.anchor && anchor === null) || (!target.anchor && target.offset > 0))) {
        throw Error("无法准确定位正文，原进度未改变。请打开阅读导航，手选目标章节。")
      }
      const position = { automatic: target.automatic, sourceId: target.sourceId, chapterId: target.chapterId, offset: target.offset, anchor: target.anchor }
      if (action === "remote") sync.acceptRemote()
      if (action === "local" && !await sync.keepLocal(position)) return
      if (!action && !await sync.commit(position, controller.signal)) return
      controller.signal.throwIfAborted()
      client.setQueryData(tocOptions(id, target.sourceId).queryKey, list.map(item => item.id === chapter.id ? { ...item, cached: true } : item))
      setView({ chapter, position }); setOffset(position.offset)
      setPanel(null); setDirtyNote(false); setQuote("")
      setNotice(search.size && action === "restore" ? "进度有变化，已优先打开原进度。请重新选择章节。" : null)
      if (search.size) navigate(linkOf(id), { replace: true })
      if (action === "restore" && sync.initial && !sync.conflict) void sync.flush()
    },
  })
  const busy = opening.isPending
  const initialized = useRef(false)
  useEffect(() => {
    if ((initialized.current && !loading.current?.signal.aborted) || !toc.data) return
    initialized.current = true
    const old = sync.position()
    const chapterId = search.get("chapter")
    const sourceId = search.get("source")
    if (chapterId && sourceId && !sync.initial && (!state || state.revision === book.progress.revision)) {
      opening.mutate({ target: { sourceId, chapterId, offset: state?.automatic ? old.offset : 0,
        anchor: state?.automatic ? old.anchor : "", automatic: !!state?.automatic } })
    } else if (old.chapterId) {
      opening.mutate({ target: old, action: "restore" })
    } else if (toc.data.length) {
      opening.mutate({ target: { sourceId: book.sourceId, chapterId: toc.data[0].id, offset: 0, anchor: "" } })
    }
  }, [book, toc.data, opening, search, state, sync])

  const next = page >= 0 && toc.data?.[page + 1]
  useEffect(() => {
    if (!next || !entry || next.locked || next.cached || document.hidden || !navigator.onLine ||
      book.sources.find(s => s.id === book.sourceId)?.manual) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void loadChapter(id, next.id, controller.signal).catch(() => undefined)
    }, 2500)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [id, next, entry, book.sources, book.sourceId])

  const shown = !mobile || visible || !!panel || !entry || !!sync.conflict || !!sync.error || opening.isError
  const dispatch = useCallback((action: { type: string }) => setVisible(action.type !== "hide-toolbars"), [])
  const { hide } = useMobileTools(mobile, visible, !!panel || busy || !!quote || !entry, dispatch)
  const openPanel = (type: Panel, button: HTMLElement) => {
    restore.current = button
    setVisible(true); setPanel(type)
  }
  const close = () => {
    if ((draft || dirtyNote) && !confirm("放弃未保存的内容？")) return
    setDirtyNote(false)
    setPanel(null); setDraft(null); setVisible(true)
  }
  const jump = (target: Target) => {
    if (dirtyNote && !confirm("放弃未保存的笔记？")) return
    if (!busy && !sync.conflict) opening.mutate({ target })
  }
  const step = (delta: number) => {
    const target = toc.data?.[page + delta]
    if (target && page >= 0) jump({ sourceId: view?.position.sourceId ?? book.sourceId, chapterId: target.id, offset: 0, anchor: "" })
  }

  const { position: readPosition } = sync
  const restoring = useRef<number | null>(null)
  const raw = useMemo(() => entry?.text.split("\n") ?? [], [entry])
  const layout = JSON.stringify(values)
  useLayoutEffect(() => {
    const el = stage.current
    if (!el || !view || text.isPending) return
    const position = readPosition()
    const saved = position.chapterId === view.chapter.id ? position : view.position
    const index = saved.offset > 0 ? findAnchor(view.chapter.text, saved.anchor) : null
    const line = index === null ? null : view.chapter.text.slice(0, index).split("\n").length - 1
    const paragraph = line === null ? null : el.querySelector<HTMLElement>('[data-line="' + line + '"]')
    el.scrollTop = paragraph && view.position.automatic
      ? paragraph.offsetTop : saved.offset * (el.scrollHeight - el.clientHeight)
    restoring.current = el.scrollTop
  }, [view, text.data, text.isPending, layout, readPosition])
  const scroll = () => {
    const el = stage.current
    if (!el || !view || busy || sync.conflict || sync.attempt) return
    if (restoring.current === el.scrollTop) return
    restoring.current = null
    const ratio = Math.min(1, Math.max(0, el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)))
    const rect = el.getBoundingClientRect()
    const paragraph = [72, 100, 128, 158, 208].map(y =>
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + y)?.closest<HTMLElement>("[data-line]")).find(Boolean)
    const anchor = ratio > 0 && paragraph ? Array.from(raw[Number(paragraph.dataset.line)] ?? "").slice(0, 80).join("").trim() : ""
    sync.record({ ...view.position, offset: ratio, anchor })
    setOffset(ratio); hide()
  }
  const current = view?.position ?? book.progress
  const failure = opening.error ?? toc.error
  const problem = failure ? message(failure) : sync.error || notice
  const failedEntry = opening.variables && client.getQueryData<import("./model").Entry[]>(tocOptions(id, opening.variables.target.sourceId).queryKey)
    ?.find(c => c.id === opening.variables?.target.chapterId)

  const ui = <>
    {!toc.data?.length && toc.isSuccess && <p role="alert">暂无章节，请在原站确认或手动导入。</p>}
    {problem && !sync.conflict && <div className="iread-novel-message" role="alert">{problem}
      {failure && failedEntry && <a href={originalLink(failedEntry.url)} target="_blank" rel="noreferrer">打开原站</a>}
      {opening.isError && !sync.conflict && opening.variables && <Button size="sm" onClick={() => opening.mutate(opening.variables!)}>重试</Button>}
      {sync.error && <Button size="sm" onClick={() => {
        if (sync.attempt) opening.mutate({ target: sync.attempt, action: sync.conflict ? "local" : undefined })
        else if (!entry && opening.variables) opening.mutate(opening.variables)
        else void sync.flush()
      }}>重试同步</Button>}
      {toc.isError && <Button size="sm" onClick={() => void toc.refetch()}>重试目录</Button>}
      {!entry && book.progress.chapterId && !sync.conflict && !busy && <Button size="sm" variant="outline"
        onClick={() => opening.mutate({ target: book.progress, action: "restore" })}>回到原进度</Button>}
      {notice && <Button size="sm" onClick={() => setNotice(null)}>关闭</Button>}
    </div>}
    {sync.conflict && <div className="iread-novel-message" role="alert">
      {problem || "另一台设备更新了阅读位置。"}请选择要保留的进度。
      {sync.attempt && failedEntry && <span>本机目标 · {failedEntry.title}</span>}
      <Button size="sm" disabled={busy} onClick={() => {
        const local = sync.attempt ?? sync.position()
        opening.mutate({ target: local, action: "local" })
      }}>保留本机位置</Button>
      <Button size="sm" disabled={busy} onClick={() => {
        const remote = sync.conflict
        if (remote) opening.mutate({ target: remote, action: "remote" })
      }}>使用服务器位置</Button>
    </div>}
    {busy && <span role="status">加载章节中…</span>}
    {panel === "toc" && prefs.update && <p role="status">{prefs.update}</p>}
  </>
  return <main className="iread-novel-reader" data-toolbars={shown ? "visible" : "hidden"} data-mobile={mobile} data-theme={values.theme}>
    <header data-reader-toolbar="" hidden={!shown}>
      <Button asChild variant="ghost" size="icon" aria-label="返回小说详情"><Link to={"/novels/" + id}><ArrowLeft /></Link></Button>
      <div><strong>{book.title}</strong><small>{names[book.sources.find(s => s.id === current.sourceId)?.site ?? ""]} · {book.sources.length} 个书源</small></div>
      <Button size="icon" variant="ghost" aria-label="阅读导航" onClick={e => openPanel("toc", e.currentTarget)}><ListTree /></Button>
      <Button disabled={!entry} size="icon" variant="ghost" aria-label="书签与标注" onClick={e => openPanel("marks", e.currentTarget)}><Bookmark /></Button>
      <Button size="icon" variant="ghost" aria-label="阅读设置" onClick={e => openPanel("settings", e.currentTarget)}><SlidersHorizontal /></Button>
    </header>
    {!panel && ui}
    {text.isError && <p role="alert">{message(text.error)} 暂时显示原文。</p>}
    <article ref={stage} className="iread-novel-reader__body" tabIndex={0}
      data-size={values.fontSize} data-weight={values.fontWeight} data-line-height={values.lineHeight}
      data-font={values.fontFamily} data-indent={values.textIndent} data-space={values.paragraphSpacing}
      data-x={values.horizontalMargin} data-y={values.verticalMargin} data-align={values.align} data-width={values.maxWidth}
      onScroll={scroll} onKeyDown={e => {
        if (e.key === "ArrowLeft") step(-1)
        if (e.key === "ArrowRight") step(1)
      }}
      onClick={() => { if (mobile && !window.getSelection()?.toString()) setVisible(!visible) }}
      onPointerUp={() => requestAnimationFrame(() => {
        const selection = window.getSelection()?.toString().trim() || ""
        if (selection) setQuote(selection.slice(0, 8192))
        else setQuote("")
      })}>
      <div>
        <h1>{entry?.title || book.title}</h1>
        {entry && <ChapterLines text={text.data ?? entry.text} id={entry.id} items={marks.data} />}
      </div>
    </article>
    {quote && !panel && <Button className="iread-novel-selection" onClick={e => openPanel("marks", e.currentTarget)}>划线与笔记</Button>}
    <footer hidden={!shown} data-reader-toolbar="">
      <Button size="sm" variant="ghost" disabled={page <= 0 || busy || !!sync.conflict} onClick={() => step(-1)}><ChevronLeft />上一章</Button>
      <button onClick={e => openPanel("toc", e.currentTarget)}>{entry?.title || "目录"} · {Math.round(offset * 100)}%</button>
      <Button size="sm" variant="ghost" disabled={!next || busy || !!sync.conflict} onClick={() => step(1)}>下一章<ChevronRight /></Button>
    </footer>
    {panel && <ReaderPanelFrame kind={panel === "settings" ? "settings" : "toc"} mobile={mobile} open
      title={{ toc: "阅读导航", settings: "阅读设置", marks: "书签与标注" }[panel]} restoreFocusRef={restore}
      onOpenChange={open => { if (!open) close() }} description="本书来源、章节与个人阅读偏好">
      <div className="iread-novels iread-novel-drawer" data-vaul-no-drag="">
        {ui}
        {panel === "toc" && <>
          {full.canFullscreen && <Button size="sm" variant="outline" onClick={() => void full.toggleFullscreen()}>
            {full.fullscreen ? "退出全屏" : full.fullscreenHelp ? "全屏说明" : "进入全屏"}</Button>}
          <Sources novel={book} progress={sync.position()} busy={busy || !!sync.conflict} open={jump} />
        </>}
        {panel === "settings" && <>
          {(prefs.query.isError || prefs.save.isError) && <p role="alert">{message(prefs.query.error ?? prefs.save.error)}
            <Button onClick={() => { prefs.save.reset(); setDraft(null); void prefs.query.refetch() }}>重新载入</Button></p>}
          {text.isError && <p role="alert">{message(text.error)} <Button onClick={() => void text.refetch()}>重试</Button></p>}
          {prefs.query.data && <NovelSettings draft={settings} global={global.data?.value} values={values}
            busy={prefs.save.isPending} allowSave={!text.isError && !text.isPending} set={value => setDraft({ revision: draft?.revision ?? prefs.query.data!.revision, value })}
            save={() => {
              if (draft) prefs.save.mutate(draft, { onSuccess: () => { setDraft(null); setPanel(null) } })
              else close()
            }} />}
        </>}
        {panel === "marks" && entry && <>
          {marks.isError && <p role="alert">{message(marks.error)}</p>}
          <Marks setDirty={setDirtyNote} id={id} position={{ ...current, offset }} quote={quote} items={marks.data ?? []} open={jump}
            saved={() => { setQuote(""); window.getSelection()?.removeAllRanges() }} />
        </>}
      </div>
    </ReaderPanelFrame>}
  </main>
}
