import { useEffect, useRef, useState } from "react"

import { SearchControl } from "@/components/app/search-control"
import { Button } from "@/components/ui/button"

import type { EpubReaderEngine } from "../epub"
import type { EpubSearchMatch } from "../reading-tools"

export function ReaderEpubSearchPanel({
  engine, format = "EPUB",
  onJump,
}: {
  format?: string
  engine: EpubReaderEngine
  onJump: (match: EpubSearchMatch) => void
}) {
  const [query, setQuery] = useState("")
  const [matches, setMatches] = useState<EpubSearchMatch[]>([])
  const [status, setStatus] = useState("输入关键词搜索全书。")
  const [action, setAction] = useState<"stop" | "retry" | null>(null)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [engine])

  const cancel = () => {
    controller.current?.abort()
    controller.current = null
    setMatches([])
    setAction(null)
    setStatus("输入关键词搜索全书。")
  }

  const search = async () => {
    cancel()
    if (!query.trim()) return
    const request = new AbortController()
    controller.current = request
    setAction("stop")
    setStatus("正在搜索全书…")
    let count = 0
    let failed = 0
    try {
      let completed = 0
      let total = 0
      for await (const chapter of engine.searchText(query, request.signal)) {
        if (request.signal.aborted) return
        count += chapter.found
        failed += Number(chapter.failed)
        completed = chapter.completed
        total = chapter.total
        if (chapter.matches.length) setMatches(previous => [...previous, ...chapter.matches])
        setStatus(`已搜索 ${completed} / ${total} 章，找到 ${count} 处。`)
      }
      if (request.signal.aborted) return
      const result = count ? `找到 ${count} 处${count > 1000 ? "，显示前 1000 处" : ""}。` : "没有找到匹配内容。"
      setAction(failed ? "retry" : null)
      setStatus(failed ? `${result} ${failed} 章读取失败，可以重新搜索。` : result)
    } catch {
      if (!request.signal.aborted) { setAction("retry"); setStatus("无法完成搜索，请重试。") }
    } finally {
      if (controller.current === request) controller.current = null
    }
  }

  return (
    <div className="iread-reader-pdf-search" data-reader-epub-search>
      <SearchControl value={query} onValueChange={(value) => {
        cancel()
        setQuery(value)
      }} clearLabel="清空搜索" onSubmit={() => { void search() }}
        inputProps={{ "aria-label": `搜索 ${format} 正文`, placeholder: "输入关键词搜索全书", maxLength: 512,
          "data-reader-panel-focus": true }} />
      <p className="iread-reader-panel__status" role="status">{status}</p>
      {action && <Button variant="outline" size="sm" onClick={action === "stop" ? cancel : () => void search()}>
        {action === "stop" ? "停止搜索" : "重试搜索"}
      </Button>}
      <ul className="iread-reader-toc__list">
        {matches.map((match, index) => (
          <li key={index}>
            <Button type="button" variant="ghost" className="iread-reader-toc__item iread-reader-pdf-search__result"
              onClick={() => onJump(match)}>
              <span className="iread-reader-pdf-search__page">{match.chapter}</span>
              <span className="iread-reader-pdf-search__snippet">{match.snippet}</span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}
