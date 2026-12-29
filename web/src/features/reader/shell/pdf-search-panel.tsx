import { useEffect, useRef, useState } from "react"
import { ArrowDown, ArrowUp } from "lucide-react"
import { SearchControl } from "@/components/app/search-control"
import { Button } from "@/components/ui/button"
import { PDF_SEARCH_LIMIT } from "../pdf/search-model"
import type { PdfReaderEngine, PdfSearchMatch } from "../pdf"
import type { ReaderLocation } from "../types"

type SearchState =
  | { kind: "idle" | "searching" }
  | { kind: "done"; query: string; matches: PdfSearchMatch[] }
  | { kind: "error"; message: string }

/** Shell 只管理搜索交互，匹配身份及文字层高亮由当前 PDF 引擎持有。 */
export function ReaderPdfSearchPanel({ engine, onJump }: {
  engine: PdfReaderEngine
  onJump: (origin: ReaderLocation) => void
}) {
  const [query, setQuery] = useState("")
  const [state, setState] = useState<SearchState>({ kind: "idle" })
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [progress, setProgress] = useState({ page: 0, total: 0, found: 0 })
  const [active, setActive] = useState(-1)
  const activeRef = useRef(-1)
  const controllerRef = useRef<AbortController | null>(null)
  const sequence = useRef(0)
  const navigation = useRef(0)
  useEffect(() => () => { sequence.current++; navigation.current++; controllerRef.current?.abort(); engine.clearSearch() }, [engine])
  const cancel = () => {
    sequence.current++; navigation.current++; controllerRef.current?.abort(); controllerRef.current = null
    engine.clearSearch(); activeRef.current = -1; setActive(-1)
  }
  const activate = async (index: number, searchSequence = sequence.current) => {
    const nav = ++navigation.current
    const total = engine.getSearchMatches().length
    if (!total) return
    const target = ((index % total) + total) % total
    activeRef.current = target; setActive(target)
    try {
      const origin = engine.getLocation()
      const selected = await engine.activateSearchMatch(target)
      if (nav === navigation.current && searchSequence === sequence.current && selected >= 0) {
        setActive(selected)
        if (origin) onJump(origin)
      }
    } catch {
      if (nav === navigation.current && searchSequence === sequence.current) setState({ kind: "error", message: "无法定位搜索结果，请重试搜索。" })
    }
  }
  const run = async (backwards = false) => {
    const value = query.trim()
    if (state.kind === "done" && state.query === value && state.matches.length) { await activate(activeRef.current < 0 ? backwards ? state.matches.length - 1 : 0 : activeRef.current + (backwards ? -1 : 1)); return }
    cancel()
    if (!value) { setState({ kind: "idle" }); return }
    const id = sequence.current, controller = new AbortController()
    setProgress({ page: 0, total: engine.getPageCount(), found: 0 })
    controllerRef.current = controller; setState({ kind: "searching" })
    try {
      let lastUpdate = 0
      const matches = await engine.search(value, controller.signal, {
        caseSensitive, wholeWord,
        onProgress: (page, total, found) => {
          if (id !== sequence.current || controller.signal.aborted) return
          if (page !== 1 && page !== total && performance.now() - lastUpdate < 150) return
          setProgress({ page, total, found })
          lastUpdate = performance.now()
        },
      })
      if (id !== sequence.current || controller.signal.aborted) return
      setState({ kind: "done", query: value, matches })
      if (matches.length) await activate(backwards ? matches.length - 1 : 0, id)
    } catch {
      if (id === sequence.current && !controller.signal.aborted) setState({ kind: "error", message: "无法读取 PDF 文字，请检查连接后重试。" })
    } finally { if (controllerRef.current === controller) controllerRef.current = null }
  }
  const count = state.kind === "done" ? state.matches.length : 0
  const status = state.kind === "searching" ? `正在搜索 PDF 正文… ${progress.page} / ${progress.total} 页，已找到 ${progress.found} 处` : state.kind === "error" ? state.message : state.kind === "done"
    ? count ? `${active < 0 ? "…" : active + 1} / ${count} 处${count >= PDF_SEARCH_LIMIT ? `（已达 ${PDF_SEARCH_LIMIT} 条上限）` : ""}` : `没有找到“${state.query}”。`
    : "输入关键词后开始搜索。"
  return <div className="iread-reader-pdf-search" data-reader-pdf-search>
    <SearchControl value={query} onValueChange={(value) => { cancel(); setQuery(value); setState({ kind: "idle" }) }}
      clearLabel="清空搜索" onSubmit={() => { void run() }} inputProps={{
        "aria-label": "搜索 PDF 正文", placeholder: "输入关键词搜索 PDF 正文", maxLength: 512, "data-reader-pdf-search-input": true,
        "data-reader-panel-focus": true, onKeyDown: (event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void run(event.shiftKey) }
        },
      }} />
    <div className="iread-search-options">
      <label><input type="checkbox" checked={caseSensitive} onChange={event => {
        cancel()
        setState({ kind: "idle" })
        setCaseSensitive(event.target.checked)
      }} />区分大小写</label>
      <label><input type="checkbox" checked={wholeWord} onChange={event => {
        cancel()
        setState({ kind: "idle" })
        setWholeWord(event.target.checked)
      }} />全词匹配</label>
      {state.kind === "searching" && <Button variant="ghost" size="sm" onClick={() => {
        cancel()
        setState({ kind: "idle" })
      }}>停止搜索</Button>}
      {state.kind === "error" && <Button variant="outline" size="sm" onClick={() => void run()}>重试搜索</Button>}
    </div>
    {state.kind === "searching" && progress.total > 0 && <progress aria-label="PDF 搜索进度" value={progress.page} max={progress.total} />}
    <div className="iread-reader-pdf-search__navigation">
      <Button type="button" size="icon" variant="outline" aria-label="上一个搜索结果" disabled={!count} onClick={() => { void activate(activeRef.current < 0 ? count - 1 : activeRef.current - 1) }}><ArrowUp aria-hidden="true" /></Button>
      <Button type="button" size="icon" variant="outline" aria-label="下一个搜索结果" disabled={!count} onClick={() => { void activate(activeRef.current + 1) }}><ArrowDown aria-hidden="true" /></Button>
      <p className="iread-reader-panel__status" role="status" aria-live="polite" data-reader-pdf-search-status>{status}</p>
    </div>
    <small>Enter 下一处，Shift + Enter 上一处。扫描图片中的文字无法搜索。</small>
    {state.kind === "done" && count > 0 ? <ul className="iread-reader-toc__list" data-reader-pdf-search-results>
      {state.matches.map((match, index) => <li key={`${match.page}:${match.itemIndex}:${match.start}:${index}`}>
        <Button type="button" variant="ghost" className="iread-reader-toc__item iread-reader-pdf-search__result" data-reader-pdf-search-result={match.page} data-search-hit={index} data-active={index === active ? "true" : undefined} aria-current={index === active ? "true" : undefined} aria-label={`搜索结果 ${index + 1}：第 ${match.page} 页`} onClick={() => { void activate(index) }}>
          <span className="iread-reader-pdf-search__page">第 {match.page} 页</span><span className="iread-reader-pdf-search__snippet">{match.snippet}</span>
        </Button>
      </li>)}
    </ul> : null}
  </div>
}
